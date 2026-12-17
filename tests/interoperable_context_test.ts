// Interoperable Context (lib/agent/interoperable-context.ts) & Hub MCP Shared Workspace
// Context Bridge (lib/hub/tools.ts): store CRUD, filtering, pinning, eviction, portable
// interoperable-context.org v1 bundle export/parse/merge/replace, AGENTS.md rendering,
// localStorage & encrypted backup persistence, and live cross-harness MCP tool calls
// (context_list, context_read, context_write, context_delete, context_export).

import {
  assert,
  assertEquals,
  assertStringIncludes,
  assertThrows,
} from "@std/assert";
import {
  CONTEXT_ENTRY_KINDS,
  createDemoSharedContextEntries,
  exportContextBundle,
  formatContextForPrompt,
  INTEROPERABLE_CONTEXT_EXCLUSIONS,
  INTEROPERABLE_CONTEXT_FORMAT,
  INTEROPERABLE_CONTEXT_SCHEMA,
  INTEROPERABLE_CONTEXT_VERSION,
  MAX_CONTEXT_ENTRIES,
  parseContextBundle,
  readStoredSharedContext,
  renderAgentsMdSection,
  SHARED_CONTEXT_STORAGE_KEY,
  type SharedContextEntry,
  SharedContextStore,
  slugifyContextId,
  writeStoredSharedContext,
} from "../lib/agent/interoperable-context.ts";
import { buildToolRegistry, createHubHandler } from "../lib/hub/tools.ts";
import { ctxFor, hubWithTiles, resultText, tile } from "./hub_helpers.ts";
import {
  applyWorkspaceBackupPayload,
  type BackupStorage,
  collectWorkspaceBackupPayload,
  decryptWorkspaceBundle,
  encryptWorkspaceBundle,
} from "../lib/workspace/backup.ts";

function memoryStorage(): BackupStorage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    key: (i) => [...map.keys()][i] ?? null,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

Deno.test("interoperable context: store CRUD, pinning sort, filtering, and unpinned eviction", () => {
  const events: SharedContextEntry[][] = [];
  const store = new SharedContextStore([], (snap) => events.push(snap));

  const a = store.upsert({
    title: "API Auth Architecture",
    kind: "adr",
    content: "Use PKCE OAuth 2.1 for desktop browser clients.",
    tags: ["Auth", "Security", "auth", "  "],
    pinned: true,
    author: "claude",
    workspace: "/repo/app",
    now: 1000,
  });
  assertEquals(a.id, "api-auth-architecture");
  assertEquals(a.tags, ["auth", "security"]);
  assertEquals(a.version, 1);

  const b = store.upsert({
    title: "Release Checklist",
    kind: "spec",
    content: "Run deno fmt, lint, check, fallow before tagging.",
    tags: ["ci"],
    pinned: false,
    author: "codex",
    workspace: "/repo/app",
    now: 2000,
  });
  assertEquals(b.id, "release-checklist");

  // Pinned entry sorts first even when older
  assertEquals(store.list().map((e) => e.id), [
    "api-auth-architecture",
    "release-checklist",
  ]);
  assertEquals(store.list({ kind: "spec" }).map((e) => e.id), [
    "release-checklist",
  ]);
  assertEquals(store.list({ tag: "security" }).map((e) => e.id), [
    "api-auth-architecture",
  ]);
  assertEquals(store.list({ query: "pkce" }).map((e) => e.id), [
    "api-auth-architecture",
  ]);
  assertEquals(store.list({ pinnedOnly: true }).map((e) => e.id), [
    "api-auth-architecture",
  ]);

  // Updating bumps version while preserving createdAt
  const updated = store.upsert({
    id: a.id,
    title: "API Auth Architecture v2",
    content: "Use PKCE OAuth 2.1 + hardware passkeys.",
    now: 3000,
  });
  assertEquals(updated.version, 2);
  assertEquals(updated.createdAt, 1000);
  assertEquals(updated.updatedAt, 3000);
  assertEquals(updated.kind, "adr");
  assertEquals(updated.pinned, true);

  assertEquals(store.remove(b.id), true);
  assertEquals(store.remove("missing"), false);
  assertEquals(store.size, 1);
  assert(events.length >= 4);

  // Fill to capacity and ensure oldest unpinned entry is evicted cleanly
  for (let i = 0; i < MAX_CONTEXT_ENTRIES; i++) {
    store.upsert({
      id: `note-${i}`,
      title: `Note ${i}`,
      content: `Body ${i}`,
      pinned: false,
      now: 10_000 + i,
    });
  }
  assertEquals(store.size, MAX_CONTEXT_ENTRIES);
  assert(store.get("api-auth-architecture") !== undefined);
  assertEquals(store.get("note-0"), undefined);
});

Deno.test("interoperable context: portable bundle export, validation, merge/replace, and AGENTS.md", () => {
  const entries = createDemoSharedContextEntries(5000);
  const bundle = exportContextBundle({
    entries,
    workspace: "/repo/qutty",
    appVersion: "0.11.0",
    exportedAt: "2026-12-17T12:00:00.000Z",
    catalog: {
      rules: [{
        id: "rule:AGENTS.md",
        kind: "rule",
        name: "AGENTS.md",
        relPath: "AGENTS.md",
        path: "/repo/qutty/AGENTS.md",
        description: "Repo rules",
        body: "# Rules\nAlways write tests.",
      }],
      skills: [{
        id: "skill:ship",
        kind: "skill",
        name: "ship",
        relPath: ".claude/skills/ship/SKILL.md",
        path: "/repo/qutty/.claude/skills/ship/SKILL.md",
        description: "Cut a release",
        body: "Run verification gates first.",
      }],
      commands: [{
        id: "command:review",
        kind: "command",
        name: "review",
        relPath: ".claude/commands/review.md",
        path: "/repo/qutty/.claude/commands/review.md",
        description: "Diff audit",
        body: "Audit staged changes.",
      }],
    },
  });

  assertEquals(bundle.format, INTEROPERABLE_CONTEXT_FORMAT);
  assertEquals(bundle.version, INTEROPERABLE_CONTEXT_VERSION);
  assertEquals(bundle.schema, INTEROPERABLE_CONTEXT_SCHEMA);
  assertEquals(bundle.exclusions, [...INTEROPERABLE_CONTEXT_EXCLUSIONS]);
  assertEquals(bundle.instructions.length, 1);
  assertEquals(bundle.skills.length, 1);
  assertEquals(bundle.commands.length, 1);
  assertEquals(bundle.entries.length, entries.length);

  // Round-trip through JSON & strip forbidden fields
  const rawObj = {
    ...bundle,
    chatHistory: [{ role: "user", text: "secret" }],
    credentials: { apiKey: "sk-secret" },
  };
  const parsed = parseContextBundle(JSON.stringify(rawObj));
  assertEquals("chatHistory" in parsed, false);
  assertEquals("credentials" in parsed, false);
  assertEquals(parsed.entries.length, 2);

  // Merge and replace
  const store = new SharedContextStore();
  const r1 = store.importBundle(parsed, "merge");
  assertEquals(r1.added, 2);
  assertEquals(r1.updated, 0);
  const r2 = store.importBundle(parsed, "merge");
  assertEquals(r2.added, 0);
  assertEquals(r2.skipped, 2);

  // Prompt & AGENTS.md formatting
  const prompt = formatContextForPrompt(entries[0]);
  assertStringIncludes(prompt, "Shared Context (ADR)");
  assertStringIncludes(prompt, entries[0].title);

  const agentsMd = renderAgentsMdSection(entries, { pinnedOnly: true });
  assertStringIncludes(agentsMd, "## Shared Workspace Context");
  assertStringIncludes(agentsMd, "interoperable-context.org");
  assertStringIncludes(agentsMd, "[ADR]");

  // Reject invalid bundles
  assertThrows(() => parseContextBundle("not json"));
  assertThrows(() => parseContextBundle({ format: "wrong", version: 1 }));
  assertThrows(() =>
    parseContextBundle({ format: INTEROPERABLE_CONTEXT_FORMAT, version: 99 })
  );
  assertEquals(slugifyContextId("  Hello World! "), "hello-world");
  assert(CONTEXT_ENTRY_KINDS.includes("adr"));
});

Deno.test("interoperable context: Hub MCP tools share live context across peer Coding tiles", async () => {
  const { core } = hubWithTiles();
  const handler = createHubHandler(core, buildToolRegistry(core));

  // Claude writes a shared ADR
  const wrote = await handler.callTool(
    "context_write",
    {
      title: "Shared State Contract",
      kind: "adr",
      content: "All harnesses use Hub MCP context tools.",
      tags: ["mcp", "contract"],
      pinned: true,
    },
    ctxFor(tile("pty-1")),
  );
  assertEquals(wrote.isError, undefined);
  const created = JSON.parse(resultText(wrote)) as SharedContextEntry;
  assertEquals(created.id, "shared-state-contract");
  assertEquals(created.author, "claude");
  assertEquals(created.workspace, "/work/a");

  // Codex lists and reads what Claude wrote
  const listed = await handler.callTool(
    "context_list",
    { tag: "mcp" },
    ctxFor(tile("pty-2")),
  );
  assertEquals(listed.isError, undefined);
  const listJson = JSON.parse(resultText(listed));
  assertEquals(listJson.count, 1);
  assertEquals(listJson.entries[0].id, "shared-state-contract");

  const read = await handler.callTool(
    "context_read",
    { id: "shared-state-contract" },
    ctxFor(tile("pty-2")),
  );
  assertEquals(read.isError, undefined);
  assertStringIncludes(resultText(read), "All harnesses use Hub MCP");

  // Codex exports a portable interoperable-context.org bundle
  const exported = await handler.callTool(
    "context_export",
    { pinnedOnly: true },
    ctxFor(tile("pty-2")),
  );
  assertEquals(exported.isError, undefined);
  const bundle = parseContextBundle(resultText(exported));
  assertEquals(bundle.entries.length, 1);
  assertEquals(bundle.entries[0].id, "shared-state-contract");

  // Delete removes it
  const deleted = await handler.callTool(
    "context_delete",
    { id: "shared-state-contract" },
    ctxFor(tile("pty-1")),
  );
  assertEquals(deleted.isError, undefined);
  const missing = await handler.callTool(
    "context_read",
    { id: "shared-state-contract" },
    ctxFor(tile("pty-2")),
  );
  assertEquals(missing.isError, true);
});

Deno.test("interoperable context: localStorage persistence and encrypted workspace backup round-trip", async () => {
  const storage = memoryStorage();
  const entries = createDemoSharedContextEntries(10_000_000);
  writeStoredSharedContext(storage, entries);
  const loaded = readStoredSharedContext(storage);
  assertEquals(loaded.length, entries.length);
  // Newest pinned entry sorts first.
  assertEquals(loaded.map((e) => e.id), [
    "spec-verification-gate",
    "adr-interoperable-context",
  ]);

  // Encrypted Workspace Backup picks up SHARED_CONTEXT_STORAGE_KEY under "prompts"
  const payload = collectWorkspaceBackupPayload(storage, {
    categories: ["prompts"],
  });
  assert(payload.entries.prompts?.[SHARED_CONTEXT_STORAGE_KEY] !== undefined);
  const bundle = await encryptWorkspaceBundle(payload, "correct horse battery");
  const decrypted = await decryptWorkspaceBundle(
    bundle,
    "correct horse battery",
  );

  const fresh = memoryStorage();
  const res = applyWorkspaceBackupPayload(fresh, decrypted, {
    mode: "replace",
  });
  assert(res.restoredKeys.includes(SHARED_CONTEXT_STORAGE_KEY));
  const restored = readStoredSharedContext(fresh);
  assertEquals(restored.length, entries.length);
});
