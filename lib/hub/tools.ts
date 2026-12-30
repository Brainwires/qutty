/**
 * The hub's MCP tools, on `@rullama/mcp-server`'s `McpToolRegistry`, and the `McpHandler` every
 * connection is served with. Who is calling comes from the connection (`ctx.connection.identity`,
 * set by the socket the client came through), never from the arguments. Every tool is listed for
 * the tiles; a tile calling a companion-only tool gets an error result (see `canCall`). The
 * companion is listed only the tools Settings → Companion → Tools leaves on, and a call to one
 * that is off is refused and audited (`HubHandlerOptions.companionTools`).
 *
 * @module
 */

import {
  type McpHandler,
  McpToolRegistry,
  RequestContext,
} from "@rullama/mcp-server";
import type { CallToolResult } from "@rullama/mcp-client";
import {
  canCall,
  COMPANION_TOOLS,
  type HubIdentity,
  type PrivilegedCall,
  TILE_STATUSES,
  type TileStatus,
} from "./protocol.ts";
import { type HubCore, HubError } from "./core.ts";
import {
  HUB_EVENT_TYPES,
  MAX_EVENTS_LIMIT,
  parseEventTypes,
  waitForScreenOutput,
} from "./events.ts";
import { MAX_WAIT_MS } from "./mailbox.ts";
import { tileInput } from "./tile-input.ts";
import { MAX_READ_LINES } from "./mirror.ts";
import type { CompanionTools } from "../companion/inference-brain.ts";
import type {
  PermissionAnswer,
  PermissionDecision,
  PermissionRequest,
} from "../agent/adapter.ts";
import { approveToolArgs, approveToolReply } from "../agent/permissions.ts";
import { APPROVE_TOOL } from "../agent/claude-stream.ts";
import { optBool, optInt, optStr, str } from "./tool-args.ts";
import {
  contentText,
  readWebTile,
  type ToolBlock,
  ToolContent,
  WEB_TOOLS,
  webToolHost,
} from "./web-tools.ts";
import { AGENT_TOOLS, type AgentToolHost } from "./agent-tools.ts";
import { FETCH_TOOLS, type FetchToolHost } from "./fetch-tools.ts";
import {
  type CompanionToolSettings,
  toolOn,
} from "../companion/tool-policy.ts";
import { AGENT_KINDS } from "../agent/adapter.ts";
import { isModelName } from "../agent/claude-stream.ts";
import {
  CONTEXT_ENTRY_KINDS,
  type ContextEntryKind,
  exportContextBundle,
  MAX_CONTEXT_CONTENT_CHARS,
  MAX_CONTEXT_TITLE_CHARS,
} from "../agent/interoperable-context.ts";
import {
  addDocumentToRagIndex,
  EMPTY_RAG_INDEX,
  type PrivateRagIndex,
  type RagDocument,
  ragIndexStats,
  type RagSearchHit,
  type RagSearchOptions,
  searchRagIndex,
} from "../rag/private-rag.ts";
import {
  generatePlotSvg,
  type PlotSeries,
  runComputeEval,
} from "../mcp/compute-tools.ts";
import { BRAIN_ENGINES, type BrainEngine } from "../companion/settings.ts";
import { type HireSwarmMemberInput, swarmPeerId } from "../companion/swarm.ts";
import {
  isSwarmCapability,
  sanitizeResponsibilityPolicy,
  SWARM_CAPABILITIES,
  type SwarmCapability,
} from "../companion/swarm-governance.ts";

/** The server name agents see (`mcp__qutty__…` in Claude Code). */
const SERVER_NAME = "qutty";
/** Sent as `serverInfo.version`. */
const SERVER_VERSION = "0.1.0";

const ok = (value: unknown): CallToolResult => ({
  content: [{
    type: "text",
    text: typeof value === "string" ? value : JSON.stringify(value, null, 2),
  }],
});

const fail = (message: string): CallToolResult => ({
  content: [{ type: "text", text: message }],
  isError: true,
});

// --- argument readers (a bad argument is the caller's mistake: a HubError; lib/hub/tool-args.ts) --

function actionsOf(args: Record<string, unknown>): string[] {
  const v = args.actions;
  if (v === undefined || v === null) return [];
  if (
    !Array.isArray(v) || v.length > 6 ||
    v.some((a) => typeof a !== "string" || a.length === 0 || a.length > 40)
  ) {
    throw new HubError('"actions" is a list of up to 6 short button labels');
  }
  return v as string[];
}

/** The caller, from the connection it came on. */
function identityOf(ctx: RequestContext): HubIdentity {
  const id = ctx.connection?.identity as HubIdentity | undefined;
  if (!id || (id.role !== "tile" && id.role !== "companion")) {
    throw new HubError("unidentified connection");
  }
  return id;
}

const TILE_ARG = {
  type: "string",
  description: "A tile id (pty-3) or name (list_peers shows both)",
};
const obj = (
  properties: Record<string, unknown>,
  required: string[] = [],
): Record<string, unknown> => ({
  type: "object",
  properties,
  ...(required.length > 0 ? { required } : {}),
  additionalProperties: false,
});

/** MCP behaviour hints for a tool (`tools/list`'s `annotations`). */
interface ToolHints {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  openWorldHint?: boolean;
}

const READS: ToolHints = { readOnlyHint: true, openWorldHint: false };
const LOCAL: ToolHints = { destructiveHint: false, openWorldHint: false };
const TYPES: ToolHints = { destructiveHint: true, openWorldHint: false };
/** Acting on a web page: what it does reaches the web. */
const BROWSES: ToolHints = { destructiveHint: true, openWorldHint: true };

/**
 * Each tool's hints. Codex runs an MCP tool without asking when its hints say it only reads, or
 * changes nothing destructive and stays within a closed world (here: the window's tiles and
 * mailboxes); otherwise it asks first, and in `codex exec` it refuses. Typing into a terminal,
 * starting a command in a new tile and closing one are marked destructive; so is acting on a web
 * page, which reaches the web. Reading a page is a read, like reading a screen.
 */
export const TOOL_HINTS: Readonly<Record<string, ToolHints>> = {
  whoami: READS,
  list_peers: READS,
  read_screen: READS,
  read_scrollback: READS,
  wait_for_output: READS,
  wait_for_events: READS,
  set_name: LOCAL,
  set_status: LOCAL,
  send_message: LOCAL,
  read_messages: LOCAL,
  wait_for_message: LOCAL,
  ask_user: LOCAL,
  ping_human: LOCAL,
  focus_tile: LOCAL,
  deliver: LOCAL,
  write_tile: TYPES,
  spawn_tile: TYPES,
  close_tile: TYPES,
  read_page: READS,
  open_web: BROWSES,
  web_navigate: BROWSES,
  web_go: BROWSES,
  web_click: BROWSES,
  web_type: BROWSES,
  web_scroll: LOCAL,
  web_eval: BROWSES,
  web_screenshot: READS,
  // Background fetches read the web (no tile changes), but reach it.
  web_fetch: { readOnlyHint: true, openWorldHint: true },
  web_crawl: { readOnlyHint: true, openWorldHint: true },
  read_chat: READS,
  prompt_agent: TYPES,
  interrupt_agent: TYPES,
  answer_permission: TYPES,
  set_agent: TYPES,
  context_list: READS,
  context_read: READS,
  context_write: LOCAL,
  context_delete: LOCAL,
  context_export: READS,
  rag_search: READS,
  rag_list_docs: READS,
  rag_add_doc: LOCAL,
  compute_eval: READS,
  plot_svg: READS,
  shared_doc_list: READS,
  shared_doc_read: READS,
  shared_doc_write: LOCAL,
  workflow_save_routine: LOCAL,
  swarm_list: READS,
  swarm_message: LOCAL,
  swarm_broadcast: LOCAL,
  swarm_read_inbox: LOCAL,
  swarm_delegate: LOCAL,
  swarm_hire: LOCAL,
  swarm_dismiss: LOCAL,
  swarm_request_headcount: LOCAL,
  swarm_review_headcount: LOCAL,
  swarm_check_action: READS,
  swarm_resource_acquire: LOCAL,
  swarm_resource_release: LOCAL,
  swarm_request_service: LOCAL,
};

/** Optional external Private RAG host (e.g. disk-backed store shared with the UI). */
export interface RagToolHost {
  listDocs(workspace?: string): {
    documents: RagDocument[];
    stats: ReturnType<typeof ragIndexStats>;
  };
  addDoc(input: {
    id?: string;
    title: string;
    content: string;
    source?: string;
    workspace?: string;
    mimeType?: string;
  }): { doc: RagDocument; stats: ReturnType<typeof ragIndexStats> };
  search(
    query: string,
    opts?: RagSearchOptions,
  ): {
    query: string;
    hits: RagSearchHit[];
    stats: ReturnType<typeof ragIndexStats>;
  };
}

/** What the companion's newer tools act through (absent: they answer that they are unavailable). */
export interface ToolRegistryExtras {
  /** The Coding tiles' sessions (lib/hub/agent-tools.ts). */
  agents?: AgentToolHost;
  /** The network, for `web_fetch` / `web_crawl` (lib/hub/fetch-tools.ts). */
  fetch?: FetchToolHost;
  /** Persistent Private RAG store shared between Hub MCP and the UI (desktop/rag.ts). */
  rag?: RagToolHost;
}

/** Build the tool registry for `core`; each tool is listed with its {@linkcode TOOL_HINTS}. */
export function buildToolRegistry(
  core: HubCore,
  extras: ToolRegistryExtras = {},
): McpToolRegistry {
  const reg = new McpToolRegistry();
  let ragIndex: PrivateRagIndex = EMPTY_RAG_INDEX;
  const web = webToolHost({
    tiles: core.webTiles,
    tile: (target) => core.tile(target),
    control: (command) => core.webControl(command),
  });
  const add = (
    name: string,
    description: string,
    schema: Record<string, unknown>,
    run: (
      args: Record<string, unknown>,
      who: HubIdentity,
      ctx: RequestContext,
    ) => unknown,
  ) =>
    reg.register(
      name,
      description,
      schema,
      async (args, ctx) => {
        try {
          const value = await run(args, identityOf(ctx), ctx);
          return value instanceof ToolContent
            ? { content: value.content }
            : ok(value);
        } catch (e) {
          if (e instanceof HubError) return fail(e.message);
          throw e;
        }
      },
      TOOL_HINTS[name] ? { annotations: { ...TOOL_HINTS[name] } } : {},
    );

  add(
    "whoami",
    "Which Qutty tile you are in: its id, name, harness, working directory and status.",
    obj({}),
    (_a, who) => {
      if (who.role === "companion") {
        if (who.companionId) {
          const member = core.swarmList(who).members.find((m) =>
            m.id === who.companionId
          );
          return {
            role: "companion",
            companionId: who.companionId,
            peerId: core.peerIdOf(who),
            ...(member
              ? {
                name: member.name,
                roleTitle: member.roleTitle,
                department: member.department,
                engine: member.engine,
                isLeader: member.isLeader,
              }
              : {}),
          };
        }
        return { role: "companion" };
      }
      return core.self(who);
    },
  );
  add(
    "list_peers",
    "Every tile in this Qutty window (id, name, harness, title, cwd, git worktree and branch, busy/idle/waiting, unread " +
      'messages), plus the companion and any active Companion Swarm members. Address them by name or id; "companion" is the window\'s assistant. ' +
      'A web tile (kind: "web", id web-1) shows a page: its url, and its title as the label.',
    obj({}),
    (_a, who) => core.listPeers(who),
  );
  add(
    "set_name",
    "Rename your tile, so other agents can address you by a meaningful name.",
    obj({ name: { type: "string", description: "Letters, digits, . _ -" } }, [
      "name",
    ]),
    (a, who) => {
      try {
        return core.registry.rename(core.self(who).id, str(a, "name", 64));
      } catch (e) {
        throw e instanceof HubError ? e : new HubError((e as Error).message);
      }
    },
  );
  add(
    "set_status",
    "Tell the window what you are doing: busy, idle, or waiting (for the user). An optional " +
      'short note says how it went ("build failed", "tests pass"); the user may hear it.',
    obj({
      status: { type: "string", enum: [...TILE_STATUSES] },
      note: {
        type: "string",
        description: "A few words, at most 120 characters",
      },
    }, ["status"]),
    (a, who) => {
      const status = str(a, "status") as TileStatus;
      if (!TILE_STATUSES.includes(status)) {
        throw new HubError(`status is one of ${TILE_STATUSES.join(", ")}`);
      }
      const note = optStr(a, "note");
      if (note !== undefined && note.length > 120) {
        throw new HubError('"note" is too long (120 characters at most)');
      }
      const self = core.self(who);
      core.registry.setStatus(self.id, status, note?.replace(/\s+/g, " "));
      return core.registry.get(self.id);
    },
  );
  add(
    "send_message",
    'Send a message to another tile\'s agent (by name or id), to "companion", or to "all" other ' +
      "tiles. It reaches the recipient at its next opportunity (between tool calls or when it " +
      "would stop). You cannot type into another tile; ask its agent instead.",
    obj({
      to: {
        type: "string",
        description: 'A tile name or id, "companion" or "all"',
      },
      text: { type: "string" },
      replyTo: {
        type: "string",
        description: "The id of the message you answer",
      },
    }, ["to", "text"]),
    (a, who) => {
      const sent = core.send(
        who,
        str(a, "to", 256),
        str(a, "text"),
        optStr(a, "replyTo"),
      );
      return { sent: sent.map((m) => ({ id: m.id, to: m.to })) };
    },
  );
  add(
    "read_messages",
    "Messages sent to you that you have not seen yet (they are marked read). all: true returns " +
      "the recent history instead.",
    obj({ all: { type: "boolean" } }),
    (a, who) => ({ messages: core.read(who, optBool(a, "all") ?? false) }),
  );
  add(
    "wait_for_message",
    "Wait until a message arrives for you (or timeoutMs passes), then return it.",
    obj({ timeoutMs: { type: "integer", minimum: 0, maximum: MAX_WAIT_MS } }),
    async (a, who, ctx) => ({
      messages: await core.wait(
        who,
        optInt(a, "timeoutMs", 0, MAX_WAIT_MS) ?? 60_000,
        ctx.signal,
      ),
    }),
  );
  add(
    "read_screen",
    "The visible screen of a tile, as text (one line per row). For a web tile, its page as " +
      "read_page reads it.",
    obj({ tile: TILE_ARG }, ["tile"]),
    async (a) => {
      const tile = core.tile(str(a, "tile", 256));
      if (tile.kind === "web") {
        let read: Awaited<ReturnType<typeof readWebTile>>;
        try {
          read = await readWebTile(web, tile.id);
        } catch (e) {
          // A page the window cannot look inside (the iframe engine, a closed window): what
          // the hub knows of it, the title and the URL, and why there is no text.
          if (!(e instanceof HubError)) throw e;
          return {
            tile: tile.id,
            name: tile.name,
            kind: "web",
            url: tile.url ?? "",
            title: tile.label ?? "",
            screen: "",
            note: e.message,
          };
        }
        return {
          tile: tile.id,
          name: tile.name,
          kind: "web",
          url: read.tile.url ?? tile.url ?? "",
          title: read.tile.label ?? "",
          screen: read.text,
        };
      }
      const mirror = core.envMirror(tile.id);
      return {
        tile: tile.id,
        name: tile.name,
        screen: (await mirror.screen()).join("\n"),
      };
    },
  );
  add(
    "read_scrollback",
    "Lines of a tile's scrollback. Without offset, the last `lines` lines (default 200); offset " +
      "counts from the oldest line kept. grep (a case-insensitive regular expression) returns " +
      "only matching lines, with their line numbers.",
    obj({
      tile: TILE_ARG,
      offset: { type: "integer", minimum: 0 },
      lines: { type: "integer", minimum: 1, maximum: MAX_READ_LINES },
      grep: { type: "string" },
    }, ["tile"]),
    async (a) => {
      const tile = core.tile(str(a, "tile", 256));
      const offset = optInt(a, "offset", 0, Number.MAX_SAFE_INTEGER);
      const lines = optInt(a, "lines", 1, MAX_READ_LINES);
      const grep = optStr(a, "grep");
      const page = await core.envMirror(tile.id).scrollback({
        ...(offset !== undefined ? { offset } : {}),
        ...(lines !== undefined ? { lines } : {}),
        ...(grep !== undefined ? { grep } : {}),
      });
      return {
        tile: tile.id,
        total: page.total,
        start: page.start,
        text: page.lines.map((l) => `${l.n}: ${l.text}`).join("\n"),
      };
    },
  );
  add(
    "wait_for_output",
    "Wait until a pattern appears on a tile's visible screen (or timeoutMs passes). Set regex: " +
      "true to match a regular expression (case-insensitive by default; caseSensitive: true for " +
      "exact case).",
    obj({
      tile: TILE_ARG,
      pattern: {
        type: "string",
        description: "Text or regular expression to wait for",
      },
      regex: { type: "boolean", description: "Treat pattern as a RegExp" },
      caseSensitive: { type: "boolean" },
      timeoutMs: { type: "integer", minimum: 0, maximum: MAX_WAIT_MS },
    }, ["tile", "pattern"]),
    async (a, _who, ctx) => {
      const tile = core.tile(str(a, "tile", 256));
      const mirror = core.envMirror(tile.id);
      const pattern = str(a, "pattern", 500);
      const regex = optBool(a, "regex") ?? false;
      const caseSensitive = optBool(a, "caseSensitive") ?? false;
      const timeoutMs = optInt(a, "timeoutMs", 0, MAX_WAIT_MS) ?? 30_000;
      try {
        const res = await waitForScreenOutput({
          tileId: tile.id,
          readScreen: () => mirror.screen(),
          events: core.events,
          pattern,
          regex,
          caseSensitive,
          timeoutMs,
          signal: ctx.signal,
        });
        return { tile: tile.id, name: tile.name, ...res };
      } catch (e) {
        throw e instanceof HubError ? e : new HubError((e as Error).message);
      }
    },
  );
  add(
    "wait_for_events",
    "Read or wait for hub events (tile-open, tile-close, status, output, message). Pass " +
      "afterSeq from the previous response's nextSeq to stream events without gaps.",
    obj({
      afterSeq: { type: "integer", minimum: 0 },
      types: {
        type: "array",
        items: { type: "string", enum: [...HUB_EVENT_TYPES] },
      },
      tile: TILE_ARG,
      limit: { type: "integer", minimum: 1, maximum: MAX_EVENTS_LIMIT },
      timeoutMs: { type: "integer", minimum: 0, maximum: MAX_WAIT_MS },
    }),
    async (a, _who, ctx) => {
      let types;
      try {
        types = parseEventTypes(a.types);
      } catch (e) {
        throw new HubError((e as Error).message);
      }
      const tileTarget = optStr(a, "tile", 256);
      const tileId = tileTarget ? core.tile(tileTarget).id : undefined;
      const afterSeq = optInt(a, "afterSeq", 0, Number.MAX_SAFE_INTEGER) ?? 0;
      const limit = optInt(a, "limit", 1, MAX_EVENTS_LIMIT) ?? MAX_EVENTS_LIMIT;
      const timeoutMs = optInt(a, "timeoutMs", 0, MAX_WAIT_MS) ?? 30_000;
      return await core.events.waitForEvents({
        afterSeq,
        filter: {
          ...(types ? { types } : {}),
          ...(tileId ? { tileId } : {}),
        },
        limit,
        timeoutMs,
        signal: ctx.signal,
      });
    },
  );
  add(
    "context_list",
    "List shared workspace context entries (specs, ADRs, notes, artifacts, snippets) shared across all Coding tiles in this Qutty workspace via the Interoperable Context bridge.",
    obj({
      kind: { type: "string", enum: [...CONTEXT_ENTRY_KINDS] },
      tag: { type: "string", description: "Filter by lowercase tag" },
      query: {
        type: "string",
        description: "Substring search in title, tags, or content",
      },
      pinnedOnly: {
        type: "boolean",
        description: "Only return pinned entries",
      },
    }),
    (a) => {
      const kind = optStr(a, "kind", 32) as ContextEntryKind | undefined;
      const tag = optStr(a, "tag", 64);
      const query = optStr(a, "query", 256);
      const pinnedOnly = optBool(a, "pinnedOnly") ?? false;
      const items = core.context.list({
        ...(kind ? { kind } : {}),
        ...(tag ? { tag } : {}),
        ...(query ? { query } : {}),
        ...(pinnedOnly ? { pinnedOnly: true } : {}),
      });
      return {
        count: items.length,
        entries: items.map((e) => ({
          id: e.id,
          title: e.title,
          kind: e.kind,
          tags: e.tags,
          pinned: e.pinned,
          ...(e.author ? { author: e.author } : {}),
          updatedAt: e.updatedAt,
          version: e.version,
          preview: e.content.slice(0, 200),
        })),
      };
    },
  );
  add(
    "context_read",
    "Read the full markdown content and metadata of a shared workspace context entry by id.",
    obj({
      id: { type: "string", description: "Entry id from context_list" },
    }, ["id"]),
    (a) => {
      const id = str(a, "id", 128);
      const entry = core.context.get(id);
      if (!entry) throw new HubError(`no shared context entry: ${id}`);
      return entry;
    },
  );
  add(
    "context_write",
    "Create or update a shared workspace context entry (spec, adr, note, artifact, or snippet) so peer Coding tiles (Claude Code, Codex, Antigravity, Gemini CLI, OpenCode, Goose, Aider) can read it live.",
    obj({
      id: {
        type: "string",
        description: "Optional slug id; defaults to slugified title",
      },
      title: {
        type: "string",
        description: "Short entry title (max 140 chars)",
      },
      kind: { type: "string", enum: [...CONTEXT_ENTRY_KINDS] },
      content: {
        type: "string",
        description: "Markdown or plain text content (max 64 KiB)",
      },
      tags: { type: "array", items: { type: "string" } },
      pinned: { type: "boolean" },
    }, ["title", "content"]),
    (a, who) => {
      const id = optStr(a, "id", 128);
      const title = str(a, "title", MAX_CONTEXT_TITLE_CHARS);
      const content = str(a, "content", MAX_CONTEXT_CONTENT_CHARS);
      const kind = optStr(a, "kind", 32) as ContextEntryKind | undefined;
      const pinned = optBool(a, "pinned");
      const rawTags = Array.isArray(a.tags)
        ? a.tags.filter((t): t is string => typeof t === "string")
        : undefined;
      let author = "companion";
      let workspace: string | undefined;
      if (who.role === "tile") {
        const self = core.registry.get(who.tileId);
        author = self?.harness || self?.name || who.tileId;
        workspace = self?.cwd;
      }
      try {
        return core.context.upsert({
          ...(id ? { id } : {}),
          title,
          content,
          ...(kind ? { kind } : {}),
          ...(rawTags !== undefined ? { tags: rawTags } : {}),
          ...(pinned !== undefined ? { pinned } : {}),
          author,
          ...(workspace ? { workspace } : {}),
        });
      } catch (e) {
        throw new HubError(e instanceof Error ? e.message : String(e));
      }
    },
  );
  add(
    "context_delete",
    "Delete a shared workspace context entry by id.",
    obj({
      id: { type: "string", description: "Entry id to remove" },
    }, ["id"]),
    (a) => {
      const id = str(a, "id", 128);
      const removed = core.context.remove(id);
      if (!removed) throw new HubError(`no shared context entry: ${id}`);
      return { removed: true, id };
    },
  );
  add(
    "context_export",
    "Export the workspace's shared context as a portable interoperable-context.org v1 bundle (excluding private chat histories and credentials).",
    obj({
      pinnedOnly: {
        type: "boolean",
        description: "Only export pinned entries",
      },
    }),
    (a, who) => {
      const pinnedOnly = optBool(a, "pinnedOnly") ?? false;
      const entries = core.context.list(
        pinnedOnly ? { pinnedOnly: true } : {},
      );
      const workspace = who.role === "tile"
        ? core.registry.get(who.tileId)?.cwd
        : undefined;
      return exportContextBundle({
        entries,
        ...(workspace ? { workspace } : {}),
      });
    },
  );
  add(
    "ask_user",
    "Ask the user something, with optional buttons (actions). wait: true (the default) waits for " +
      "the answer; wait: false returns at once and the answer arrives as a message.",
    obj({
      text: { type: "string" },
      actions: { type: "array", items: { type: "string" }, maxItems: 6 },
      wait: { type: "boolean" },
    }, ["text"]),
    async (a, who, ctx) => {
      const wait = optBool(a, "wait") ?? true;
      const { id, answer } = core.ask(who, str(a, "text"), actionsOf(a), {
        wait,
        signal: ctx.signal,
      });
      if (!answer) {
        return { id, status: "asked; the answer will arrive as a message" };
      }
      const action = await answer;
      return action === null
        ? { id, answered: false, note: "dismissed or timed out" }
        : { id, answered: true, action };
    },
  );
  add(
    "ping_human",
    "Escalate a concise decision or blocker straight to Qutty's focused 'Needs You' Escalation " +
      "Inbox without cluttering the transcript. Use when you genuinely need human judgment.",
    obj({
      summary: {
        type: "string",
        description:
          "Short 1-2 sentence summary of what needs the human's attention",
      },
      urgency: {
        type: "string",
        enum: ["normal", "high"],
        description: "Escalation priority (default normal)",
      },
      actions: {
        type: "array",
        items: { type: "string" },
        maxItems: 6,
        description: "Optional quick-reply buttons (e.g. ['Approve', 'Skip'])",
      },
      wait: {
        type: "boolean",
        description:
          "Wait for the user's answer (default false so agents don't block)",
      },
    }, ["summary"]),
    async (a, who, ctx) => {
      const summary = str(a, "summary", 1000);
      const urgency = optStr(a, "urgency", 16) === "high" ? "high" : "normal";
      const wait = optBool(a, "wait") ?? false;
      const prefix = urgency === "high" ? "[URGENT] " : "";
      const { id, answer } = core.ask(
        who,
        `${prefix}${summary}`,
        actionsOf(a),
        {
          wait,
          signal: ctx.signal,
        },
      );
      if (!answer) {
        return {
          id,
          urgency,
          status: "escalated to Needs You inbox",
        };
      }
      const action = await answer;
      return action === null
        ? { id, urgency, answered: false, note: "dismissed or timed out" }
        : { id, urgency, answered: true, action };
    },
  );

  // --- offline Private RAG & STEM Compute / SVG Plotter (available to all tiles) ----------------
  add(
    "rag_add_doc",
    "Index a local document, design spec, or note into Qutty's offline Private RAG knowledge base " +
      "so every Coding harness in this workspace can query it with rag_search.",
    obj({
      title: { type: "string", description: "Document title or filename" },
      content: {
        type: "string",
        description: "Document text or markdown content",
      },
      source: { type: "string", description: "Optional source path or URI" },
      workspace: {
        type: "string",
        description: "Optional workspace / Space scope",
      },
      id: {
        type: "string",
        description: "Optional stable document id to update in place",
      },
    }, ["title", "content"]),
    (a) => {
      const title = str(a, "title", 160);
      const content = str(a, "content", 200_000);
      const source = optStr(a, "source", 1024);
      const workspace = optStr(a, "workspace", 256);
      const id = optStr(a, "id", 128);
      if (extras.rag) {
        return extras.rag.addDoc({
          title,
          content,
          ...(source ? { source } : {}),
          ...(workspace ? { workspace } : {}),
          ...(id ? { id } : {}),
        });
      }
      const res = addDocumentToRagIndex(ragIndex, {
        title,
        content,
        ...(source ? { source } : {}),
        ...(workspace ? { workspace } : {}),
        ...(id ? { id } : {}),
      });
      ragIndex = res.index;
      return { doc: res.doc, stats: ragIndexStats(ragIndex) };
    },
  );
  add(
    "rag_list_docs",
    "List documents currently indexed in Qutty's offline Private RAG knowledge base.",
    obj({
      workspace: { type: "string", description: "Optional workspace filter" },
    }),
    (a) => {
      const ws = optStr(a, "workspace", 256);
      if (extras.rag) return extras.rag.listDocs(ws);
      const docs = ws
        ? ragIndex.documents.filter((d) => !d.workspace || d.workspace === ws)
        : ragIndex.documents;
      return { documents: docs, stats: ragIndexStats(ragIndex) };
    },
  );
  add(
    "rag_search",
    "Search Qutty's local offline Private RAG knowledge base using hybrid BM25 + phrase ranking. " +
      "Returns top matching chunks with source titles and relevance scores.",
    obj({
      query: { type: "string", description: "Search query or question" },
      top_k: {
        type: "integer",
        description: "Max chunks to return (1..20, default 5)",
      },
      workspace: { type: "string", description: "Optional workspace filter" },
    }, ["query"]),
    (a) => {
      const query = str(a, "query", 1000);
      const topK = optInt(a, "top_k", 1, 20) ?? 5;
      const ws = optStr(a, "workspace", 256);
      if (extras.rag) {
        return extras.rag.search(query, {
          topK,
          ...(ws ? { workspace: ws } : {}),
        });
      }
      const hits = searchRagIndex(ragIndex, query, {
        topK,
        ...(ws ? { workspace: ws } : {}),
      });
      return { query, hits, stats: ragIndexStats(ragIndex) };
    },
  );
  add(
    "compute_eval",
    "100% offline scientific compute engine: evaluate mathematical expressions (eval), " +
      "numerical derivatives (diff), Simpson definite integrals (integrate), descriptive statistics " +
      "(stats), or square matrix determinants (det).",
    obj({
      operation: {
        type: "string",
        enum: ["eval", "diff", "integrate", "stats", "det"],
        description: "Operation kind (default eval)",
      },
      expression: {
        type: "string",
        description:
          "Math expression (e.g. 'sin(pi/4)^2 + cos(pi/4)^2' or 'x^3 - 2*x')",
      },
      variables: {
        type: "object",
        description: "Optional numeric variable bindings (e.g. { x: 2.5 })",
      },
      at: { type: "number", description: "Evaluation point x0 for diff" },
      from: { type: "number", description: "Lower bound a for integrate" },
      to: { type: "number", description: "Upper bound b for integrate" },
      data: {
        type: "array",
        items: { type: "number" },
        description: "Numeric array for stats",
      },
      matrix: {
        type: "array",
        items: { type: "array", items: { type: "number" } },
        description: "Square numeric matrix for det",
      },
    }),
    (a) => {
      const operation = optStr(a, "operation", 16) as
        | "eval"
        | "diff"
        | "integrate"
        | "stats"
        | "det"
        | undefined;
      try {
        return runComputeEval({
          operation,
          expression: optStr(a, "expression", 1024),
          variables: a.variables && typeof a.variables === "object" &&
              !Array.isArray(a.variables)
            ? a.variables as Record<string, number>
            : undefined,
          at: typeof a.at === "number" ? a.at : undefined,
          from: typeof a.from === "number" ? a.from : undefined,
          to: typeof a.to === "number" ? a.to : undefined,
          data: Array.isArray(a.data)
            ? a.data.filter((v): v is number => typeof v === "number")
            : undefined,
          matrix: Array.isArray(a.matrix) ? a.matrix as number[][] : undefined,
        });
      } catch (err) {
        throw new HubError(err instanceof Error ? err.message : String(err));
      }
    },
  );
  add(
    "plot_svg",
    "Generate a crisp 100% offline 2D SVG plot (line, scatter, bar, or mathematical function f(x)) " +
      "that renders live inline inside Qutty Coding tiles.",
    obj({
      kind: { type: "string", enum: ["line", "scatter", "bar", "function"] },
      title: { type: "string" },
      x_label: { type: "string" },
      y_label: { type: "string" },
      expression: {
        type: "string",
        description:
          "For kind='function': math expression in x (e.g. 'sin(x)/x')",
      },
      x_min: { type: "number" },
      x_max: { type: "number" },
      samples: { type: "integer" },
      series: {
        type: "array",
        description: "Array of { label?, color?, x?, y: number[] } series",
      },
      categories: { type: "array", items: { type: "string" } },
    }, ["kind"]),
    (a) => {
      const kind = str(a, "kind", 16) as
        | "line"
        | "scatter"
        | "bar"
        | "function";
      try {
        const svg = generatePlotSvg({
          kind,
          title: optStr(a, "title", 120),
          xLabel: optStr(a, "x_label", 80),
          yLabel: optStr(a, "y_label", 80),
          expression: optStr(a, "expression", 512),
          xMin: typeof a.x_min === "number" ? a.x_min : undefined,
          xMax: typeof a.x_max === "number" ? a.x_max : undefined,
          samples: optInt(a, "samples", 20, 400),
          series: Array.isArray(a.series)
            ? a.series as PlotSeries[]
            : undefined,
          categories: Array.isArray(a.categories)
            ? a.categories.map(String)
            : undefined,
        });
        return { title: optStr(a, "title", 120) ?? "Plot", svg };
      } catch (err) {
        throw new HubError(err instanceof Error ? err.message : String(err));
      }
    },
  );

  // --- Branch-independent Shared Project Docs & Scheduled Workflow Routines ---------------------
  add(
    "shared_doc_list",
    "List branch-independent shared project docs for a workspace folder (stored outside Git " +
      "branches so plans, specs, and notes survive branch and worktree switches).",
    obj({
      project_path: {
        type: "string",
        description: "Workspace or repository folder path",
      },
      include_archived: {
        type: "boolean",
        description: "Include archived docs (default false)",
      },
      tag: {
        type: "string",
        description: "Optional lowercase tag filter",
      },
    }, ["project_path"]),
    (a) => {
      const projectPath = str(a, "project_path", 4096);
      const includeArchived = optBool(a, "include_archived");
      const tag = optStr(a, "tag", 48);
      return core.sharedDocList(projectPath, {
        ...(includeArchived !== undefined ? { includeArchived } : {}),
        ...(tag ? { tag } : {}),
      });
    },
  );
  add(
    "shared_doc_read",
    "Read the full markdown content and revision metadata of a branch-independent shared project " +
      "doc by slug.",
    obj({
      project_path: {
        type: "string",
        description: "Workspace or repository folder path",
      },
      slug: {
        type: "string",
        description: "Document slug from shared_doc_list",
      },
    }, ["project_path", "slug"]),
    (a) =>
      core.sharedDocRead(
        str(a, "project_path", 4096),
        str(a, "slug", 128),
      ),
  );
  add(
    "shared_doc_write",
    "Create or update a branch-independent shared project doc. Pass base_revision from " +
      "shared_doc_read when updating an existing doc to detect concurrent edits without clobbering.",
    obj({
      project_path: {
        type: "string",
        description: "Workspace or repository folder path",
      },
      title: {
        type: "string",
        description: "Human-readable document title (max 200 chars)",
      },
      content: {
        type: "string",
        description: "Markdown content of the document",
      },
      slug: {
        type: "string",
        description: "Optional safe slug (defaults to slugified title)",
      },
      base_revision: {
        type: "integer",
        minimum: 0,
        description:
          "Optional expected current revision for optimistic concurrency conflict detection",
      },
      tags: {
        type: "array",
        items: { type: "string" },
        description: "Optional list of tags",
      },
    }, ["project_path", "title", "content"]),
    (a, who) => {
      const projectPath = str(a, "project_path", 4096);
      const title = str(a, "title", 200);
      if (typeof a.content !== "string") {
        throw new HubError('"content" must be a string');
      }
      if (a.content.length > 1_000_000) {
        throw new HubError('"content" is too long');
      }
      const slug = optStr(a, "slug", 128);
      const baseRevision = optInt(
        a,
        "base_revision",
        0,
        Number.MAX_SAFE_INTEGER,
      );
      const tags = Array.isArray(a.tags)
        ? a.tags.filter((t): t is string => typeof t === "string")
        : undefined;
      return core.sharedDocWrite(who, projectPath, {
        title,
        content: a.content,
        ...(slug !== undefined ? { slug } : {}),
        ...(baseRevision !== undefined ? { baseRevision } : {}),
        ...(tags !== undefined ? { tags } : {}),
      });
    },
  );
  add(
    "workflow_save_routine",
    "Save a reusable or scheduled agent workflow routine into Qutty's scheduler with optional " +
      "cron schedule, working directory, agent harness, model, and effort level.",
    obj({
      title: {
        type: "string",
        description: "Short workflow routine title (max 80 chars)",
      },
      prompt: {
        type: "string",
        description: "Prompt instructions executed when the routine runs",
      },
      cron: {
        type: "string",
        description:
          "Optional 5-field cron expression or @hourly/@daily/@weekdays/@weekly",
      },
      cwd: {
        type: "string",
        description: "Optional workspace directory path",
      },
      agent_kind: {
        type: "string",
        description:
          "Optional harness/agent kind preset (e.g. claude, codex, gemini)",
      },
      model: {
        type: "string",
        description: "Optional model identifier",
      },
      effort: {
        type: "string",
        enum: ["low", "medium", "high"],
        description: "Optional reasoning effort level",
      },
    }, ["title", "prompt"]),
    (a, who) => {
      const title = str(a, "title", 80);
      const prompt = str(a, "prompt", 16_000);
      const cron = optStr(a, "cron", 128);
      const cwd = optStr(a, "cwd", 4096);
      const agentKind = optStr(a, "agent_kind", 64);
      const model = optStr(a, "model", 128);
      const effort = optStr(a, "effort", 16);
      return core.saveWorkflowRoutine(who, {
        title,
        prompt,
        ...(cron ? { cron } : {}),
        ...(cwd ? { cwd } : {}),
        ...(agentKind ? { agentKind } : {}),
        ...(model ? { model } : {}),
        ...(effort ? { effort } : {}),
      });
    },
  );

  // --- companion only ---------------------------------------------------------------------------
  add(
    "write_tile",
    "(Companion only.) Type text into a tile, as if the user typed it. Set enter: true to press " +
      "Enter after it (to run a command); never spell Enter as a backslash escape in text.",
    obj({
      tile: TILE_ARG,
      text: {
        type: "string",
        description: "What to type (may be empty with enter: true)",
      },
      enter: {
        type: "boolean",
        description: "Press Enter after the text (default false)",
      },
    }, ["tile"]),
    async (a) => {
      const tileId = str(a, "tile", 256);
      const enter = optBool(a, "enter") ?? false;
      const raw = a.text === undefined || a.text === null || a.text === ""
        ? (enter ? "" : str(a, "text"))
        : str(a, "text");
      await core.writeTile(tileId, tileInput(raw, enter));
      return "written";
    },
  );
  add(
    "spawn_tile",
    "(Companion only.) Open a new tile. kind terminal (the default): the login shell, or a `+` " +
      'picker entry (profile: "shell:/bin/bash", "agent:claude", "ssh:myhost"); with command, ' +
      'that line is typed into the new tile and run. kind coding: a Coding tile (agent: "claude" ' +
      '(default), "codex", "antigravity", "gemini", "opencode", "goose", "aider", "ollama" or ' +
      '"anthropic"; folder: where it works, "~" ' +
      "for home; " +
      "preset: a Settings → Agents preset's name; model), as + ▾ → Coding opens one: talk to it " +
      "with prompt_agent. kind web: a web tile on url (as open_web). Returns the new tile's id " +
      "and name.",
    obj({
      kind: { type: "string", enum: ["terminal", "coding", "web"] },
      command: {
        type: "string",
        description: "terminal: a shell command line to run in it",
      },
      profile: {
        type: "string",
        description: "terminal: a + picker entry id (default: the login shell)",
      },
      agent: { type: "string", enum: [...AGENT_KINDS] },
      folder: {
        type: "string",
        description: "coding: the folder it works in (absolute, or ~/…)",
      },
      preset: {
        type: "string",
        description: "coding: a Settings → Agents preset (its name)",
      },
      model: { type: "string", description: "coding: a model alias or name" },
      url: { type: "string", description: "web: an address or a search" },
    }),
    async (a) => {
      const kind = optStr(a, "kind", 16) ?? "terminal";
      if (kind === "web") {
        const open = WEB_TOOLS.find((t) => t.name === "open_web")!;
        const url = optStr(a, "url", 8192);
        return {
          kind: "web",
          ...(await open.run(url !== undefined ? { url } : {}, web) as Record<
            string,
            unknown
          >),
        };
      }
      if (kind === "coding") {
        const agent = optStr(a, "agent", 16);
        if (
          agent !== undefined &&
          !(AGENT_KINDS as readonly string[]).includes(agent)
        ) {
          throw new HubError(`"agent" is one of ${AGENT_KINDS.join(", ")}`);
        }
        const model = optStr(a, "model", 80);
        if (model !== undefined && !isModelName(model)) {
          throw new HubError(`"${model}" is not a model name`);
        }
        const folder = str(a, "folder", 4096);
        const preset = optStr(a, "preset", 64);
        const { tileId } = await core.control({
          kind: "coding",
          folder,
          ...(agent ? { agent: agent as (typeof AGENT_KINDS)[number] } : {}),
          ...(preset ? { preset } : {}),
          ...(model ? { model } : {}),
        });
        const tile = tileId ? core.registry.get(tileId) : undefined;
        return tile
          ? { kind: "coding", tile: tile.id, name: tile.name }
          : { kind: "coding", tile: tileId ?? null };
      }
      if (kind !== "terminal") {
        throw new HubError('"kind" is terminal, coding or web');
      }
      const command = optStr(a, "command");
      const profile = optStr(a, "profile");
      const { tileId } = await core.control({
        kind: "spawn",
        ...(command ? { command } : {}),
        ...(profile ? { profile } : {}),
      });
      const tile = tileId ? core.registry.get(tileId) : undefined;
      return tile
        ? { tile: tile.id, name: tile.name }
        : { tile: tileId ?? null };
    },
  );
  add(
    "close_tile",
    "(Companion only.) Close a tile (its program is hung up).",
    obj({ tile: TILE_ARG }, ["tile"]),
    async (a) => {
      await core.control({
        kind: "close",
        tileId: core.tile(str(a, "tile", 256)).id,
      });
      return "closed";
    },
  );
  add(
    "focus_tile",
    "(Companion only.) Bring a tile to the front and give it the keyboard.",
    obj({ tile: TILE_ARG }, ["tile"]),
    async (a) => {
      await core.control({
        kind: "focus",
        tileId: core.tile(str(a, "tile", 256)).id,
      });
      return "focused";
    },
  );
  add(
    "deliver",
    "(Companion only.) Nudge an idle agent tile whose agent has no hooks: type a one-line " +
      "notice of its pending messages into its prompt and press Enter.",
    obj({ tile: TILE_ARG }, ["tile"]),
    async (a) => ({ pending: await core.deliver(str(a, "tile", 256)) }),
  );

  // --- Companion Swarm cross-harness collaboration & roster governance --------------------------
  add(
    "swarm_list",
    "(Companion only.) Inspect the live Companion Swarm org chart, member engines/status, " +
      "designated Leader, user consent status, and your own swarm identity.",
    obj({}),
    (_a, who) => core.swarmList(who),
  );
  add(
    "swarm_message",
    "(Companion only.) Send a direct cross-harness message to another swarm companion by id, " +
      "companion:<id>, name, wake alias, or unambiguous roleTitle. Wakes their CLI harness immediately.",
    obj({
      to: {
        type: "string",
        description:
          "Target companion id, companion:<id>, name (e.g. 'Marcus'), or roleTitle (e.g. 'CTO')",
      },
      text: { type: "string", description: "Message text" },
      replyTo: {
        type: "string",
        description: "Optional message id being replied to",
      },
      priority: {
        type: "string",
        enum: ["normal", "high"],
        description: "Message priority (default normal)",
      },
    }, ["to", "text"]),
    (a, who) => {
      const priorityRaw = optStr(a, "priority", 16);
      const priority = priorityRaw === "high" ? "high" : "normal";
      return core.swarmMessage(who, {
        to: str(a, "to", 256),
        text: str(a, "text"),
        ...(optStr(a, "replyTo", 128)
          ? { replyTo: optStr(a, "replyTo", 128) }
          : {}),
        priority,
      });
    },
  );
  add(
    "swarm_broadcast",
    "(Companion only.) Broadcast a message to all active companions in the swarm (or to one " +
      "department), excluding yourself. Wakes each recipient's CLI harness.",
    obj({
      text: { type: "string", description: "Announcement or update text" },
      department: {
        type: "string",
        description: "Optional department filter (e.g. 'Engineering')",
      },
    }, ["text"]),
    (a, who) =>
      core.swarmBroadcast(who, {
        text: str(a, "text"),
        ...(optStr(a, "department", 64)
          ? { department: optStr(a, "department", 64) }
          : {}),
      }),
  );
  add(
    "swarm_read_inbox",
    "(Companion only.) Read incoming direct messages, broadcasts, and task delegations waiting " +
      "in your companion mailbox.",
    obj({
      markRead: {
        type: "boolean",
        description: "Mark unread messages as read (default true)",
      },
    }),
    (a, who) =>
      core.swarmReadInbox(who, {
        ...(optBool(a, "markRead") !== undefined
          ? { markRead: optBool(a, "markRead") }
          : {}),
      }),
  );
  add(
    "swarm_delegate",
    "(Companion only.) Delegate a scoped task with optional context to another swarm companion " +
      "across any AI harness, generating a unique taskId and waking the target companion.",
    obj({
      to: {
        type: "string",
        description: "Target companion id, name, or roleTitle",
      },
      task: {
        type: "string",
        description: "Clear task description and expected deliverable",
      },
      context: {
        type: "string",
        description: "Optional background context, constraints, or links",
      },
    }, ["to", "task"]),
    (a, who) =>
      core.swarmDelegate(who, {
        to: str(a, "to", 256),
        task: str(a, "task"),
        ...(optStr(a, "context") ? { context: optStr(a, "context") } : {}),
      }),
  );
  add(
    "swarm_hire",
    "(Consented Swarm Leader only.) Hire a new companion with a planned fixed company role, " +
      "charter, reporting line, and AI engine. Strictly requires designated Leader status AND " +
      "explicit user roster-management consent.",
    obj({
      name: {
        type: "string",
        description: "Unique companion display and wake-word name",
      },
      roleTitle: {
        type: "string",
        description:
          "Fixed company title (e.g. 'Security Lead', 'QA Director')",
      },
      department: {
        type: "string",
        description: "Functional department (e.g. 'Engineering', 'Security')",
      },
      reportsTo: {
        type: ["string", "null"],
        description:
          "Manager's member id, name, or roleTitle (defaults to Leader; null for top-level)",
      },
      charter: {
        type: "string",
        description: "Fixed role identity and behavioral charter",
      },
      engine: {
        type: "string",
        enum: [...BRAIN_ENGINES],
        description: "Backing AI engine (default claude)",
      },
      model: {
        type: "string",
        description: "Optional model override for the chosen engine",
      },
      lookId: {
        type: "string",
        description: "Optional face/look id (e.g. 'human-05')",
      },
      voiceId: {
        type: "string",
        description: "Optional TTS voice id",
      },
      wakeAliases: {
        type: "array",
        items: { type: "string" },
        description: "Optional phonetic wake-word aliases",
      },
    }, ["name", "roleTitle", "charter"]),
    (a, who) => {
      const engineRaw = optStr(a, "engine", 32);
      if (
        engineRaw !== undefined &&
        !(BRAIN_ENGINES as readonly string[]).includes(engineRaw)
      ) {
        throw new HubError(`"engine" is one of ${BRAIN_ENGINES.join(", ")}`);
      }
      const reportsTo = a.reportsTo === null
        ? null
        : optStr(a, "reportsTo", 128);
      const wakeAliases = Array.isArray(a.wakeAliases)
        ? a.wakeAliases.filter((x): x is string => typeof x === "string")
        : undefined;
      const input: HireSwarmMemberInput = {
        name: str(a, "name", 64),
        roleTitle: str(a, "roleTitle", 64),
        charter: str(a, "charter", 2000),
        ...(optStr(a, "department", 64)
          ? { department: optStr(a, "department", 64) }
          : {}),
        ...(reportsTo !== undefined ? { reportsTo } : {}),
        ...(engineRaw ? { engine: engineRaw as BrainEngine } : {}),
        ...(optStr(a, "model", 128) ? { model: optStr(a, "model", 128) } : {}),
        ...(optStr(a, "lookId", 64) ? { lookId: optStr(a, "lookId", 64) } : {}),
        ...(optStr(a, "voiceId", 128)
          ? { voiceId: optStr(a, "voiceId", 128) }
          : {}),
        ...(wakeAliases ? { wakeAliases } : {}),
      };
      return core.swarmHire(who, input);
    },
  );
  add(
    "swarm_dismiss",
    "(Consented Swarm Leader only.) Dismiss a companion from the swarm by id, name, or " +
      "roleTitle (direct reports are re-parented). Strictly requires designated Leader status AND " +
      "explicit user consent; a Leader can never dismiss themselves.",
    obj({
      target: {
        type: "string",
        description: "Companion id, companion:<id>, name, or roleTitle",
      },
      reason: {
        type: "string",
        description: "Clear reason for the dismissal (recorded in audit log)",
      },
    }, ["target"]),
    (a, who) =>
      core.swarmDismiss(who, {
        target: str(a, "target", 256),
        ...(optStr(a, "reason", 240)
          ? { reason: optStr(a, "reason", 240) }
          : {}),
      }),
  );
  add(
    "swarm_request_headcount",
    "(Companion only.) Submit a chain-of-command staffing proposal up your reportsTo hierarchy " +
      "for manager endorsement and consented Leader (or User) approval.",
    obj({
      name: {
        type: "string",
        description: "Proposed unique companion display and wake-word name",
      },
      role_title: {
        type: "string",
        description: "Proposed fixed company title (e.g. 'WebView Lead')",
      },
      department: {
        type: "string",
        description: "Functional department (e.g. 'Engineering', 'Runtime')",
      },
      reports_to: {
        type: ["string", "null"],
        description:
          "Reporting manager id, name, or roleTitle (defaults to requester)",
      },
      engine: {
        type: "string",
        enum: [...BRAIN_ENGINES],
        description: "Backing AI engine (default claude)",
      },
      charter: {
        type: "string",
        description: "Proposed role identity and behavioral charter",
      },
      capabilities: {
        type: "array",
        items: { type: "string", enum: [...SWARM_CAPABILITIES] },
        description:
          "Proposed capabilities (attenuated on approval; roster:manage and manager retained duties are stripped)",
      },
      repo_scopes: {
        type: "array",
        items: { type: "string" },
        description: "Proposed repository scopes (e.g. ['Brainwires/denext'])",
      },
      justification: {
        type: "string",
        description: "Clear business/engineering justification for the hire",
      },
    }, ["name", "role_title", "justification"]),
    (a, who) => {
      const engineRaw = optStr(a, "engine", 32);
      if (
        engineRaw !== undefined &&
        !(BRAIN_ENGINES as readonly string[]).includes(engineRaw)
      ) {
        throw new HubError(`"engine" is one of ${BRAIN_ENGINES.join(", ")}`);
      }
      const reportsTo = a.reports_to === null
        ? null
        : optStr(a, "reports_to", 128);
      const capabilities = Array.isArray(a.capabilities)
        ? a.capabilities.filter((x): x is SwarmCapability =>
          isSwarmCapability(x)
        )
        : undefined;
      const repoScopes = Array.isArray(a.repo_scopes)
        ? a.repo_scopes.filter((x): x is string => typeof x === "string")
        : undefined;
      const responsibility =
        capabilities !== undefined || repoScopes !== undefined
          ? sanitizeResponsibilityPolicy({
            ...(capabilities !== undefined ? { capabilities } : {}),
            ...(repoScopes !== undefined ? { repoScopes } : {}),
          })
          : undefined;
      const proposal: HireSwarmMemberInput = {
        name: str(a, "name", 64),
        roleTitle: str(a, "role_title", 64),
        charter: optStr(a, "charter", 2000) ?? "",
        ...(optStr(a, "department", 64)
          ? { department: optStr(a, "department", 64) }
          : {}),
        ...(reportsTo !== undefined ? { reportsTo } : {}),
        ...(engineRaw ? { engine: engineRaw as BrainEngine } : {}),
        ...(responsibility ? { responsibility } : {}),
      };
      return core.swarmRequestHeadcount(
        who,
        proposal,
        str(a, "justification", 500),
      );
    },
  );
  add(
    "swarm_review_headcount",
    "(Companion only.) Review a pending headcount request: managers on the approval chain use " +
      "action='endorse'; the single designated consented Leader uses action='approve' or 'deny'.",
    obj({
      request_id: {
        type: "string",
        description: "Headcount request id to review",
      },
      action: {
        type: "string",
        enum: ["endorse", "approve", "deny"],
        description:
          "Review action: endorse up chain, approve (hires), or deny",
      },
      reason: {
        type: "string",
        description: "Optional endorsement note or approval/denial reason",
      },
    }, ["request_id", "action"]),
    (a, who) => {
      const action = str(a, "action", 16);
      if (action !== "endorse" && action !== "approve" && action !== "deny") {
        throw new HubError('"action" must be endorse, approve, or deny');
      }
      return core.swarmReviewHeadcount(who, {
        requestId: str(a, "request_id", 128),
        action,
        ...(optStr(a, "reason", 300)
          ? { reason: optStr(a, "reason", 300) }
          : {}),
      });
    },
  );
  add(
    "swarm_check_action",
    "(Companion only.) Mandatory 3-layer org-chart governance check: evaluates deterministic " +
      "capability/repo boundaries, finite resource pool semaphores, and optional Jev semantic " +
      "judgment. Returns decision plus rightful owner to redirect to when denied/redirected.",
    obj({
      tool: {
        type: "string",
        description: "Optional tool name about to be invoked",
      },
      command: {
        type: "string",
        description: "Optional shell command about to be executed",
      },
      repo_path: {
        type: "string",
        description: "Optional repository or file path targeted by the action",
      },
      capability: {
        type: "string",
        enum: [...SWARM_CAPABILITIES],
        description: "Optional explicit capability being checked",
      },
      summary: {
        type: "string",
        description: "Short natural-language summary of the intended action",
      },
      user_request: {
        type: "string",
        description: "Optional original user request providing context",
      },
      is_sub_agent: {
        type: "boolean",
        description: "True when checking on behalf of a spawned sub-agent",
      },
      sub_agent_count: {
        type: "integer",
        minimum: 0,
        description: "Current active sub-agent count when spawning sub-agents",
      },
    }),
    (a, who) => {
      const capRaw = optStr(a, "capability", 64);
      if (capRaw !== undefined && !isSwarmCapability(capRaw)) {
        throw new HubError(
          `"capability" must be one of ${SWARM_CAPABILITIES.join(", ")}`,
        );
      }
      return core.swarmCheckAction(who, {
        ...(optStr(a, "tool", 128) ? { tool: optStr(a, "tool", 128) } : {}),
        ...(optStr(a, "command", 2000)
          ? { command: optStr(a, "command", 2000) }
          : {}),
        ...(optStr(a, "repo_path", 512)
          ? { repoPath: optStr(a, "repo_path", 512) }
          : {}),
        ...(capRaw ? { capability: capRaw as SwarmCapability } : {}),
        ...(optStr(a, "summary", 500)
          ? { summary: optStr(a, "summary", 500) }
          : {}),
        ...(optStr(a, "user_request", 1000)
          ? { userRequest: optStr(a, "user_request", 1000) }
          : {}),
        ...(optBool(a, "is_sub_agent") !== undefined
          ? { isSubAgent: optBool(a, "is_sub_agent") }
          : {}),
        ...(optInt(a, "sub_agent_count", 0, 100) !== undefined
          ? { subAgentCount: optInt(a, "sub_agent_count", 0, 100) }
          : {}),
      });
    },
  );
  add(
    "swarm_resource_acquire",
    "(Companion only.) Acquire a finite company resource pool semaphore lease (e.g. " +
      "'full-test-suite', 'heavy-build', 'ci-dispatch', 'subagent-slots') with TTL and concurrency cap.",
    obj({
      pool_id: {
        type: "string",
        description:
          "Resource pool id (e.g. 'full-test-suite', 'heavy-build', 'ci-dispatch', 'subagent-slots')",
      },
      purpose: {
        type: "string",
        description: "Short description of why the resource lease is needed",
      },
    }, ["pool_id", "purpose"]),
    (a, who) =>
      core.swarmAcquireResource(who, {
        poolId: str(a, "pool_id", 64),
        purpose: str(a, "purpose", 200),
      }),
  );
  add(
    "swarm_resource_release",
    "(Companion only.) Release a held finite resource pool semaphore lease so waiting colleagues " +
      "can proceed.",
    obj({
      lease_id: {
        type: "string",
        description: "Lease id returned by swarm_resource_acquire",
      },
    }, ["lease_id"]),
    (a, who) =>
      core.swarmReleaseResource(who, {
        leaseId: str(a, "lease_id", 128),
      }),
  );
  add(
    "swarm_request_service",
    "(Companion only.) Send a structured capability-service request to the rightful owner " +
      "companion (e.g. asking the Denext PM to run the full test suite or dispatch CI). Delivers " +
      "to their Hub inbox, records on the Swarm Feed, and wakes their harness.",
    obj({
      to: {
        type: "string",
        description: "Target owner companion id, name, or roleTitle",
      },
      capability: {
        type: "string",
        description:
          "Capability being requested (e.g. 'test:full-suite', 'ci:dispatch', 'build:heavy')",
      },
      summary: {
        type: "string",
        description:
          "Concise request summary (e.g. 'Please run full test suite on branch X')",
      },
      details: {
        type: "string",
        description:
          "Optional extra details, branch name, commit SHA, or constraints",
      },
    }, ["to", "capability", "summary"]),
    (a, who) =>
      core.swarmRequestService(who, {
        to: str(a, "to", 256),
        capability: str(a, "capability", 64),
        summary: str(a, "summary", 1000),
        ...(optStr(a, "details", 4000)
          ? { details: optStr(a, "details", 4000) }
          : {}),
      }),
  );

  // --- web tiles (lib/hub/web-tools.ts; read_page is a tile tool too) ---------------------------
  for (const tool of WEB_TOOLS) {
    add(tool.name, tool.description, tool.schema, (a) => tool.run(a, web));
  }

  // --- background fetches (lib/hub/fetch-tools.ts) and Coding tiles (lib/hub/agent-tools.ts) ---
  for (const tool of FETCH_TOOLS) {
    add(tool.name, tool.description, tool.schema, (a, _who, ctx) => {
      if (!extras.fetch) {
        throw new HubError(`${tool.name} is not available here`);
      }
      return tool.run(a, extras.fetch, ctx.signal);
    });
  }
  for (const tool of AGENT_TOOLS) {
    add(tool.name, tool.description, tool.schema, (a, _who, ctx) => {
      if (!extras.agents) {
        throw new HubError(`${tool.name} is not available here`);
      }
      return tool.run(a, extras.agents, ctx.signal);
    });
  }
  return reg;
}

/** The agent tiles' side of the hub (lib/agent/sessions.ts): their permission questions. */
export interface HubAgentTiles {
  /** Whether tile `tileId` is an agent tile. */
  has(tileId: string): boolean;
  /**
   * Ask the user, in the tile, whether its agent may run a tool: the decision, or the whole
   * answer (an AskUserQuestion's answers, the mode a plan was approved into).
   */
  approve(
    tileId: string,
    req: PermissionRequest,
  ): Promise<PermissionDecision | PermissionAnswer>;
}

/** Options of {@linkcode createHubHandler}. */
export interface HubHandlerOptions {
  /** Every companion-only tool call, allowed or refused (the audit log). */
  audit?(call: PrivilegedCall): void;
  /** The agent tiles: `approve_tool` is theirs alone (their `--permission-prompt-tool`). */
  agents?: HubAgentTiles;
  /**
   * Settings → Companion → Tools (lib/companion/tool-policy.ts): the tools the companion may use.
   * A tool that is off is left out of the companion's `tools/list` and refused (and audited) when
   * it calls it anyway. Tiles are never affected. Absent: every tool is the companion's.
   */
  companionTools?: () => CompanionToolSettings;
  /** Opt-in: allow Coding tiles to drive Qutty Web Tiles via `qutty` MCP web tools. */
  agentWebControl?: () => boolean;
  /** Optional live MCP security policy check (read-only, path globs, rate-limit, audit log). */
  checkMcpPolicy?: (
    toolName: string,
    args: Record<string, unknown>,
    mutating: boolean,
  ) => { allowed: boolean; requiresConfirmation?: boolean; reason?: string };
}

/** Why a call the companion's settings refuse was refused (the model reads it). */
function disabledToolMessage(name: string): string {
  return `${name} is turned off: the user disabled it in Settings → Companion → Tools. Do not ` +
    "retry it; tell the user it is off if you need it.";
}

/**
 * `approve_tool`, listed only on an agent tile's own connections: Claude Code's permission prompt
 * tool (lib/agent/claude-stream.ts). The question is shown in the tile; the answer is the JSON
 * Claude Code expects (`{"behavior":"allow","updatedInput":…}` or `{"behavior":"deny",…}`).
 */
const APPROVE_TOOL_DEF = {
  name: APPROVE_TOOL,
  description:
    "(Agent tiles only; Claude Code's permission prompt tool.) Ask the user in the tile whether " +
    "a tool may run.",
  inputSchema: {
    type: "object" as const,
    properties: {
      tool_name: { type: "string" },
      input: { type: "object" },
      tool_use_id: { type: "string" },
    },
    required: ["tool_name"],
  },
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    openWorldHint: false,
  },
};

/** A result's text, for the audit log and the in-process brains (an image is only named). */
const textOf = (r: CallToolResult) =>
  contentText(
    r.content.flatMap((c): ToolBlock[] =>
      c.type === "text"
        ? [{ type: "text" as const, text: String(c.text) }]
        : c.type === "image"
        ? [{ type: "image" as const, data: c.data, mimeType: c.mimeType }]
        : []
    ),
  );

/**
 * The `McpHandler` for every hub connection: the registry's tools, the permission check, the
 * audit of companion-only calls, and the harness learnt from the client's `initialize`
 * (`claude-code` → `claude`).
 */
export function createHubHandler(
  core: HubCore,
  tools: McpToolRegistry,
  opts: HubHandlerOptions = {},
): McpHandler {
  const privileged = (name: string) =>
    (COMPANION_TOOLS as readonly string[]).includes(name);
  const audit = (
    name: string,
    who: HubIdentity,
    args: Record<string, unknown>,
    ok: boolean,
    error?: string,
    always = false,
  ) => {
    if ((!always && !privileged(name)) || !opts.audit) return;
    try {
      opts.audit({
        tool: name,
        by: who.role === "companion"
          ? (who.companionId ? swarmPeerId(who.companionId) : "companion")
          : who.tileId,
        args,
        ok,
        ...(error ? { error } : {}),
      });
    } catch { /* the log must never fail a call */ }
  };
  return {
    serverInfo: () => ({ name: SERVER_NAME, version: SERVER_VERSION }),
    capabilities: () => ({ tools: { listChanged: false } }),
    listTools: (ctx) => {
      const listed = tools.listTools();
      const who = ctx?.connection?.identity as HubIdentity | undefined;
      if (who?.role === "companion" && opts.companionTools) {
        const policy = opts.companionTools();
        return listed.filter((t) => toolOn(policy, t.name));
      }
      return who?.role === "tile" && opts.agents?.has(who.tileId)
        ? [...listed, APPROVE_TOOL_DEF]
        : listed;
    },
    async callTool(name, args, ctx) {
      let who: HubIdentity;
      try {
        who = identityOf(ctx);
      } catch (e) {
        return fail((e as Error).message);
      }
      if (name === APPROVE_TOOL && opts.agents) {
        if (who.role !== "tile" || !opts.agents.has(who.tileId)) {
          return fail(`${APPROVE_TOOL} is for agent tiles only`);
        }
        const req = approveToolArgs(args);
        if (!req) return fail('"tool_name" must be the name of a tool');
        const answer = await opts.agents.approve(who.tileId, req);
        return ok(
          JSON.stringify(approveToolReply(answer, req.input, req.toolName)),
        );
      }
      if (!tools.hasTool(name)) return fail(`unknown tool: ${name}`);
      const webAllowed = opts.agentWebControl?.() === true;
      if (!canCall(who, name, { agentWebControl: webAllowed })) {
        audit(name, who, args, false, "refused: companion only");
        return fail(
          `${name} is for the companion only. Ask the tile's agent (send_message) or the ` +
            "companion to do it.",
        );
      }
      // The user's switches for the companion (Settings → Companion → Tools): every companion
      // call goes through here (its socket and the in-process brains alike).
      if (
        who.role === "companion" && opts.companionTools &&
        !toolOn(opts.companionTools(), name)
      ) {
        audit(name, who, args, false, "refused: turned off in Settings", true);
        return fail(disabledToolMessage(name));
      }
      // `spawn_tile(kind: "web")` delegates to `open_web`: enforce the `open_web` toggle too.
      if (
        who.role === "companion" && opts.companionTools &&
        name === "spawn_tile" && args.kind === "web" &&
        !toolOn(opts.companionTools(), "open_web")
      ) {
        audit(
          name,
          who,
          args,
          false,
          "refused: open_web turned off in Settings",
          true,
        );
        return fail(disabledToolMessage("open_web"));
      }
      if (who.role === "tile" && opts.checkMcpPolicy) {
        const mutating = TOOL_HINTS[name]?.readOnlyHint !== true;
        const decision = opts.checkMcpPolicy(name, args, mutating);
        if (!decision.allowed) {
          audit(
            name,
            who,
            args,
            false,
            decision.reason ?? "blocked by MCP security policy",
            true,
          );
          return fail(decision.reason ?? `Tool "${name}" blocked by policy.`);
        }
        if (decision.requiresConfirmation) {
          const { answer } = core.ask(
            who,
            `Allow MCP tool "${name}"?`,
            ["Allow", "Deny"],
            { wait: true, signal: ctx.signal },
          );
          const choice = answer ? await answer : null;
          if (choice !== "Allow") {
            audit(
              name,
              who,
              args,
              false,
              "denied: MCP security policy confirmation required",
              true,
            );
            return fail(
              `Tool "${name}" requires user confirmation and was denied.`,
            );
          }
        }
      }
      try {
        const result = await tools.dispatch(name, args, ctx);
        audit(
          name,
          who,
          args,
          !result.isError,
          result.isError ? textOf(result) : undefined,
        );
        return result;
      } catch (e) {
        audit(
          name,
          who,
          args,
          false,
          e instanceof Error ? e.message : String(e),
        );
        throw e;
      }
    },
    // deno-lint-ignore require-await
    async onInitialize(params, ctx) {
      const who = ctx?.connection?.identity as HubIdentity | undefined;
      const harness = harnessOfClient(params.clientInfo.name);
      if (who?.role === "tile" && harness) {
        core.registry.setHarness(who.tileId, harness);
      }
    },
  };
}

/**
 * The hub's tools for an in-process brain (lib/companion/inference-brain.ts), called as the
 * companion through `handler`: the same permission check and audit log as a call over the
 * companion socket.
 */
export function companionToolbox(
  handler: McpHandler,
  companionId?: string,
): CompanionTools {
  const identity: HubIdentity = companionId
    ? { role: "companion", companionId }
    : { role: "companion" };
  const context = () => {
    const ctx = new RequestContext(null);
    ctx.connection = {
      id: companionId
        ? `companion-${companionId}-in-process`
        : "companion-in-process",
      transport: "in-process",
      identity,
    };
    return ctx;
  };
  return {
    // As the companion: the tools its settings turned off are not listed.
    list: () => handler.listTools(context()),
    async call(name, args, signal) {
      const ctx = context();
      ctx.signal = signal;
      try {
        const r = await handler.callTool(name, args, ctx);
        return { text: textOf(r), isError: r.isError === true };
      } catch (e) {
        return {
          text: e instanceof Error ? e.message : String(e),
          isError: true,
        };
      }
    },
  };
}

/**
 * The harness an MCP client name stands for (`claude-code` → `claude`), if it is a known one.
 * Checked against the installed clients (2026-11): Hermes Agent 0.23 says `hermes-agent`
 * (`hermes mcp test`), OpenClaw 2026.11 `openclaw-bundle-mcp` (its agent session's MCP runtime,
 * which `openclaw mcp probe` uses too).
 */
export function harnessOfClient(name: string): string | undefined {
  const n = name.toLowerCase();
  if (n.startsWith("claude")) return "claude";
  if (n.includes("codex")) return "codex";
  if (n.startsWith("hermes")) return "hermes";
  if (n.startsWith("openclaw")) return "openclaw";
  if (n.includes("gemini")) return "gemini";
  if (n.includes("opencode")) return "opencode";
  return undefined;
}
