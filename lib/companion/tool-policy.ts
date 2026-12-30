/**
 * Settings → Companion → Tools: which hub tools the companion may use. Every tool the companion
 * can call has a switch here, grouped (Terminals, Web, Coding tiles, Hub and messaging), with a
 * line saying what it allows; `answer_permission` also has its mode ("Ask me first" or "Decide on
 * its own") and `web_crawl` its robots.txt switch.
 *
 * The hub enforces it (lib/hub/tools.ts `createHubHandler`): a tool that is off is not in the
 * companion's `tools/list`, and a call to it is refused and written to the audit log. The switches
 * are the companion's only: the tools every tile's agent gets (`whoami`, `send_message`, …) are
 * listed here too, but turning one off only stops the companion using it; tile agents keep them.
 *
 * Defaults: a new install starts with the most invasive tools off ({@linkcode DEFAULT_OFF}).
 * Settings saved before this release had no `tools`: they keep every tool that existed then on
 * (what those users had), and only the tools added with this release start at their defaults
 * ({@linkcode legacyToolSettings}, applied by `migrateStoredCompanion` in settings.ts).
 *
 * Client-safe and pure.
 *
 * @module
 */

/** The groups the switches are listed under. */
export type ToolGroup = "terminals" | "web" | "coding" | "hub";

/** The groups in the order Settings shows them, with their headings. */
export const TOOL_GROUPS: readonly { id: ToolGroup; label: string }[] = [
  { id: "terminals", label: "Terminals" },
  { id: "web", label: "Web" },
  { id: "coding", label: "Coding tiles" },
  { id: "hub", label: "Hub and messaging" },
];

/** One tool's entry: its group and what turning it on allows, in plain words. */
export interface ToolEntry {
  name: string;
  group: ToolGroup;
  /** One line: what the companion may do with it. */
  allows: string;
  /** One of the tile tools every agent gets (its switch is the companion's only). */
  shared?: boolean;
  /** Added with the companion tools release (settings saved before it start it at its default). */
  added?: boolean;
}

/** Every tool the companion can call, in the order Settings lists them. */
export const COMPANION_TOOL_CATALOG: readonly ToolEntry[] = [
  // --- Terminals ---
  {
    name: "read_screen",
    group: "terminals",
    shared: true,
    allows: "Read what any tile shows on screen.",
  },
  {
    name: "read_scrollback",
    group: "terminals",
    shared: true,
    allows: "Read and search a tile's scrollback history.",
  },
  {
    name: "wait_for_output",
    group: "terminals",
    shared: true,
    allows: "Wait until a text or regex pattern appears on a tile's screen.",
  },
  {
    name: "wait_for_events",
    group: "terminals",
    shared: true,
    allows:
      "Stream hub events (tile opens/closes, status changes, output, messages).",
  },
  {
    name: "write_tile",
    group: "terminals",
    allows:
      "Type into any terminal as if you did, and press Enter (runs commands).",
  },
  {
    name: "spawn_tile",
    group: "terminals",
    allows:
      "Open new tiles: a shell (optionally running a command), a Coding tile, or a web tile.",
  },
  {
    name: "close_tile",
    group: "terminals",
    allows: "Close any tile, ending whatever runs in it.",
  },
  {
    name: "focus_tile",
    group: "terminals",
    allows: "Bring a tile to the front and give it the keyboard.",
  },
  {
    name: "deliver",
    group: "terminals",
    allows:
      "Nudge an idle agent to read its messages (types a one-line notice and Enter).",
  },
  // --- Web ---
  {
    name: "open_web",
    group: "web",
    allows: "Open web tiles on any address or search.",
  },
  {
    name: "web_navigate",
    group: "web",
    allows: "Send a web tile to another address.",
  },
  {
    name: "web_go",
    group: "web",
    allows: "Go back, forward or reload in a web tile.",
  },
  {
    name: "read_page",
    group: "web",
    shared: true,
    allows: "Read a web tile's page: its text, links, buttons and fields.",
  },
  {
    name: "web_click",
    group: "web",
    allows: "Click links and buttons on a web tile's page.",
  },
  {
    name: "web_type",
    group: "web",
    allows:
      "Type into fields on a web page and submit forms (searches, logins, messages).",
  },
  {
    name: "web_scroll",
    group: "web",
    allows: "Scroll a web tile's page.",
  },
  {
    name: "web_eval",
    group: "web",
    allows:
      "Run its own JavaScript in a web page (can read or change anything on that page).",
  },
  {
    name: "web_screenshot",
    group: "web",
    allows: "Take a picture of a web tile's page.",
  },
  {
    name: "web_fetch",
    group: "web",
    added: true,
    allows:
      "Download a page in the background (no tile, no cookies) and read its text.",
  },
  {
    name: "web_crawl",
    group: "web",
    added: true,
    allows:
      "Follow links from a page and download up to 200 pages in the background.",
  },
  // --- Coding tiles ---
  {
    name: "read_chat",
    group: "coding",
    added: true,
    allows:
      "Read a Coding tile's conversation: prompts, replies, tool calls and permission questions.",
  },
  {
    name: "prompt_agent",
    group: "coding",
    added: true,
    allows: "Send a Coding tile's agent a message as if you typed it.",
  },
  {
    name: "interrupt_agent",
    group: "coding",
    added: true,
    allows: "Stop a Coding tile's agent mid-turn (like its Stop button).",
  },
  {
    name: "answer_permission",
    group: "coding",
    added: true,
    allows:
      "Answer a Coding tile's permission questions (Allow, Allow always, Deny).",
  },
  {
    name: "set_agent",
    group: "coding",
    added: true,
    allows:
      "Change a Coding tile's model or permission mode, including Bypass permissions.",
  },
  // --- Hub and messaging ---
  {
    name: "whoami",
    group: "hub",
    shared: true,
    allows: "Ask the hub who it is.",
  },
  {
    name: "list_peers",
    group: "hub",
    shared: true,
    allows:
      "List every tile: names, folders, branches, what each agent is doing.",
  },
  {
    name: "set_name",
    group: "hub",
    shared: true,
    allows:
      "Rename itself in the hub (tiles' tool; the companion has no tile).",
  },
  {
    name: "set_status",
    group: "hub",
    shared: true,
    allows: "Set its status (tiles' tool; the companion has no tile).",
  },
  {
    name: "send_message",
    group: "hub",
    shared: true,
    allows: "Message the agents in your tiles.",
  },
  {
    name: "read_messages",
    group: "hub",
    shared: true,
    allows: "Read the messages agents sent it.",
  },
  {
    name: "wait_for_message",
    group: "hub",
    shared: true,
    allows: "Wait for an agent's message.",
  },
  {
    name: "ask_user",
    group: "hub",
    shared: true,
    allows: "Ask you a question with buttons in its bubble.",
  },
  {
    name: "ping_human",
    group: "hub",
    shared: true,
    allows: "Escalate a focused decision to your Needs You inbox.",
  },
  {
    name: "context_list",
    group: "hub",
    shared: true,
    allows: "List shared workspace context notes, specs, ADRs, and artifacts.",
  },
  {
    name: "context_read",
    group: "hub",
    shared: true,
    allows: "Read a shared workspace context entry by id.",
  },
  {
    name: "context_write",
    group: "hub",
    shared: true,
    allows: "Create or update shared workspace context notes, specs, or ADRs.",
  },
  {
    name: "context_delete",
    group: "hub",
    shared: true,
    allows: "Remove a shared workspace context entry by id.",
  },
  {
    name: "context_export",
    group: "hub",
    shared: true,
    allows: "Export shared workspace context as a portable bundle.",
  },
  {
    name: "rag_search",
    group: "hub",
    shared: true,
    allows:
      "Search the local offline Private RAG knowledge base for relevant document chunks.",
  },
  {
    name: "rag_list_docs",
    group: "hub",
    shared: true,
    allows:
      "List documents indexed in the local offline Private RAG knowledge base.",
  },
  {
    name: "rag_add_doc",
    group: "hub",
    shared: true,
    allows:
      "Index a local document or note into the offline Private RAG knowledge base.",
  },
  {
    name: "compute_eval",
    group: "hub",
    shared: true,
    allows:
      "Evaluate math expressions, derivatives, integrals, statistics, or matrix determinants offline.",
  },
  {
    name: "plot_svg",
    group: "hub",
    shared: true,
    allows: "Generate 2D SVG line, scatter, bar, or function plots offline.",
  },
  {
    name: "shared_doc_list",
    group: "hub",
    shared: true,
    allows:
      "List branch-independent shared project docs for a workspace folder.",
  },
  {
    name: "shared_doc_read",
    group: "hub",
    shared: true,
    allows:
      "Read a branch-independent shared project doc by slug and project path.",
  },
  {
    name: "shared_doc_write",
    group: "hub",
    shared: true,
    allows:
      "Create or update a branch-independent shared project doc with revision checks.",
  },
  {
    name: "workflow_save_routine",
    group: "hub",
    shared: true,
    allows:
      "Save a reusable or scheduled agent workflow routine for Qutty's scheduler.",
  },
  // --- Companion Swarm ---
  {
    name: "swarm_list",
    group: "hub",
    allows: "Inspect the live company org chart, member status, and harnesses.",
  },
  {
    name: "swarm_message",
    group: "hub",
    allows: "Send a direct cross-harness message to another swarm companion.",
  },
  {
    name: "swarm_broadcast",
    group: "hub",
    allows:
      "Broadcast an announcement to all active companions or a department.",
  },
  {
    name: "swarm_read_inbox",
    group: "hub",
    allows: "Read incoming messages and task handoffs from fellow companions.",
  },
  {
    name: "swarm_delegate",
    group: "hub",
    allows: "Delegate a scoped task with context to a colleague in the swarm.",
  },
  {
    name: "swarm_hire",
    group: "hub",
    allows: "Hire a new companion into the swarm (consented Leader only).",
  },
  {
    name: "swarm_dismiss",
    group: "hub",
    allows: "Dismiss a companion from the swarm (consented Leader only).",
  },
  {
    name: "swarm_request_headcount",
    group: "hub",
    allows:
      "Submit a staffing proposal up your chain of command for Leader approval.",
  },
  {
    name: "swarm_review_headcount",
    group: "hub",
    allows:
      "Endorse a headcount request on your chain, or approve/deny it as consented Leader.",
  },
  {
    name: "swarm_check_action",
    group: "hub",
    allows:
      "Pre-check an action or command against org policy, resource pools, and Jev.",
  },
  {
    name: "swarm_resource_acquire",
    group: "hub",
    allows:
      "Acquire a finite company resource pool semaphore lease before heavy work.",
  },
  {
    name: "swarm_resource_release",
    group: "hub",
    allows:
      "Release a held company resource pool semaphore lease when work finishes.",
  },
  {
    name: "swarm_request_service",
    group: "hub",
    allows:
      "Send a structured capability-service request to the rightful owner companion.",
  },
];

/** The names of every tool in the catalog. */
export const COMPANION_TOOL_NAMES: readonly string[] = COMPANION_TOOL_CATALOG
  .map((t) => t.name);

/**
 * The tools a new install starts with off: the most invasive. `write_tile` is not among them,
 * although it is invasive: "restart the dev server" and voice commands routed to the companion
 * ("run the tests in tile 2") type into a terminal with it, and those are core companion features
 * today.
 */
export const DEFAULT_OFF: readonly string[] = [
  "answer_permission",
  "web_eval",
  "web_crawl",
  "close_tile",
  "set_agent",
  "interrupt_agent",
  "web_type",
];

/** How `answer_permission` decides: ask the user in the bubble first, or apply it directly. */
export type PermissionAnswerMode = "ask" | "auto";
/** Every mode, as Settings lists them. */
export const PERMISSION_ANSWER_MODES: readonly PermissionAnswerMode[] = [
  "ask",
  "auto",
];
/** Settings' labels for the modes. */
export const PERMISSION_ANSWER_LABELS: Readonly<
  Record<PermissionAnswerMode, string>
> = {
  ask: "Ask me first",
  auto: "Decide on its own",
};

/** Settings → Companion → Tools. */
export interface CompanionToolSettings {
  /** Per tool (every name in {@linkcode COMPANION_TOOL_CATALOG}): whether the companion may use it. */
  on: Record<string, boolean>;
  /** `answer_permission`: ask the user first (default), or decide on its own. */
  permissionMode: PermissionAnswerMode;
  /** `web_crawl`: honour robots.txt (default); off ignores it. */
  crawlRobots: boolean;
}

/** A switch map with every tool on except `off`. */
function switches(off: (t: ToolEntry) => boolean): Record<string, boolean> {
  return Object.fromEntries(
    COMPANION_TOOL_CATALOG.map((t) => [t.name, !off(t)]),
  );
}

/** The shipped defaults (a new install, and Settings' Defaults button). */
export function defaultToolSettings(): CompanionToolSettings {
  return {
    on: switches((t) => DEFAULT_OFF.includes(t.name)),
    permissionMode: "ask",
    crawlRobots: true,
  };
}

/** The shipped defaults (a frozen copy for comparisons; use {@linkcode defaultToolSettings}). */
export const DEFAULT_TOOL_SETTINGS: CompanionToolSettings = Object.freeze(
  defaultToolSettings(),
);

/**
 * Settings saved before this release: every tool that existed then stays on (what the user had);
 * the tools added with it start at their defaults.
 */
export function legacyToolSettings(): CompanionToolSettings {
  return {
    ...defaultToolSettings(),
    on: switches((t) => t.added === true && DEFAULT_OFF.includes(t.name)),
  };
}

/** Every switch on (Settings' "Turn all on"); the mode and robots switch are kept. */
export function allToolsOn(
  base: CompanionToolSettings = DEFAULT_TOOL_SETTINGS,
): CompanionToolSettings {
  return { ...base, on: switches(() => false) };
}

/**
 * `raw` (storage, a patch, the page's message to the hub) onto `base`, each field checked: the
 * switch map always names every tool (one missing keeps `base`'s; unknown names are dropped).
 */
export function sanitizeToolSettings(
  raw: unknown,
  base: CompanionToolSettings = DEFAULT_TOOL_SETTINGS,
): CompanionToolSettings {
  const out: CompanionToolSettings = {
    on: { ...DEFAULT_TOOL_SETTINGS.on, ...base.on },
    permissionMode: base.permissionMode,
    crawlRobots: base.crawlRobots,
  };
  for (const k of Object.keys(out.on)) {
    if (!COMPANION_TOOL_NAMES.includes(k)) delete out.on[k];
  }
  if (!raw || typeof raw !== "object") return out;
  const r = raw as Partial<Record<keyof CompanionToolSettings, unknown>>;
  if (r.on && typeof r.on === "object") {
    for (const [k, v] of Object.entries(r.on as Record<string, unknown>)) {
      if (COMPANION_TOOL_NAMES.includes(k) && typeof v === "boolean") {
        out.on[k] = v;
      }
    }
  }
  if (
    PERMISSION_ANSWER_MODES.includes(r.permissionMode as PermissionAnswerMode)
  ) {
    out.permissionMode = r.permissionMode as PermissionAnswerMode;
  }
  if (typeof r.crawlRobots === "boolean") out.crawlRobots = r.crawlRobots;
  return out;
}

/** Whether two tool settings are the same. */
export function sameToolSettings(
  a: CompanionToolSettings,
  b: CompanionToolSettings,
): boolean {
  return a.permissionMode === b.permissionMode &&
    a.crawlRobots === b.crawlRobots &&
    COMPANION_TOOL_NAMES.every((n) => a.on[n] === b.on[n]);
}

/** Whether `settings` lets the companion use `tool` (a tool outside the catalog: no). */
export function toolOn(settings: CompanionToolSettings, tool: string): boolean {
  return settings.on[tool] === true;
}

/** The names of the tools that are on (the hub restarts the brain when this set changes). */
export function toolsOnKey(settings: CompanionToolSettings): string {
  return COMPANION_TOOL_NAMES.filter((n) => settings.on[n] === true).join(",");
}
