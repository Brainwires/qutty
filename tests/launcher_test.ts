// The `+` picker's pure rules (lib/launcher.ts): /etc/shells parsing, shell dedupe and order,
// agent detection results, the menu sections and submenus, where a submenu flies out, keyboard
// movement and what plain `+` opens.

import { assert, assertEquals, assertStrictEquals } from "@std/assert";
import {
  activeTileKind,
  AGENT_TOOLS,
  buildAgents,
  buildShells,
  findEntry,
  flatEntries,
  flyoutPosition,
  isEntryId,
  type Launchables,
  type LaunchGroup,
  launchSections,
  launchTree,
  moveIndex,
  parseEtcShells,
  plusEntry,
  plusLabel,
  redetected,
  sanitizePlusOpens,
  userBinDirs,
} from "../lib/launcher.ts";

Deno.test("parseEtcShells: absolute paths in order, comments and repeats dropped", () => {
  const text = [
    "# List of acceptable shells for chpass(1).",
    "",
    "/bin/bash",
    "/bin/csh  # the C shell",
    "  /bin/zsh  ",
    "bin/relative",
    "/bin/bash",
    "/opt/my shell/x",
    "/usr/local/bin/fish\r",
  ].join("\n");
  assertEquals(parseEtcShells(text), [
    "/bin/bash",
    "/bin/csh",
    "/bin/zsh",
    "/usr/local/bin/fish",
  ]);
  assertEquals(parseEtcShells(""), []);
});

Deno.test("buildShells: unusable paths are dropped, the default comes first", () => {
  const shells = buildShells(
    [
      { path: "/bin/sh", real: "/bin/sh" },
      { path: "/bin/zsh", real: "/bin/zsh" },
      { path: "/bin/tcsh" }, // missing or not executable
      { path: "/bin/bash", real: "/bin/bash" },
    ],
    { path: "/bin/zsh", real: "/bin/zsh" },
  );
  assertEquals(shells, [
    { path: "/bin/zsh", label: "zsh", isDefault: true },
    { path: "/bin/bash", label: "bash", isDefault: false },
    { path: "/bin/sh", label: "sh", isDefault: false },
  ]);
});

Deno.test("buildShells: merged-/usr duplicates collapse to one per real file", () => {
  // Debian-style: /bin -> usr/bin, /usr/bin/sh -> dash.
  const shells = buildShells(
    [
      { path: "/bin/sh", real: "/usr/bin/dash" },
      { path: "/usr/bin/sh", real: "/usr/bin/dash" },
      { path: "/bin/bash", real: "/usr/bin/bash" },
      { path: "/usr/bin/bash", real: "/usr/bin/bash" },
      { path: "/bin/dash", real: "/usr/bin/dash" },
    ],
    { path: "/usr/bin/bash", real: "/usr/bin/bash" },
  );
  // The default's own path is kept for its group; the first listed for the others.
  assertEquals(shells, [
    { path: "/usr/bin/bash", label: "bash", isDefault: true },
    { path: "/bin/sh", label: "sh", isDefault: false },
  ]);
});

Deno.test("buildShells: a default missing from /etc/shells is still offered", () => {
  const shells = buildShells(
    [{ path: "/bin/zsh", real: "/bin/zsh" }],
    {
      path: "/opt/homebrew/bin/fish",
      real: "/opt/homebrew/Cellar/fish/4/bin/fish",
    },
  );
  assertEquals(shells.map((s) => [s.path, s.isDefault]), [
    ["/opt/homebrew/bin/fish", true],
    ["/bin/zsh", false],
  ]);
  // No usable default: nothing is marked.
  assertEquals(
    buildShells([{ path: "/bin/zsh", real: "/bin/zsh" }], { path: "/nope" })
      .map((s) => s.isDefault),
    [false],
  );
  assertEquals(buildShells([], undefined), []);
});

Deno.test("buildShells: same name, different programs are both kept (sorted by path)", () => {
  const shells = buildShells(
    [
      {
        path: "/opt/homebrew/bin/bash",
        real: "/opt/homebrew/Cellar/bash/5/bin/bash",
      },
      { path: "/bin/bash", real: "/bin/bash" },
    ],
    undefined,
  );
  assertEquals(shells.map((s) => s.path), [
    "/bin/bash",
    "/opt/homebrew/bin/bash",
  ]);
});

Deno.test("buildAgents: found tools in table order, with their resolved path", () => {
  const found = new Map([
    ["codex", "/opt/homebrew/bin/codex"],
    ["claude", "/Users/me/.local/bin/claude"],
    ["unknown-tool", "/x"],
  ]);
  assertEquals(buildAgents(found), [
    {
      name: "claude",
      label: "Claude Code",
      path: "/Users/me/.local/bin/claude",
    },
    { name: "codex", label: "Codex", path: "/opt/homebrew/bin/codex" },
  ]);
  assertEquals(buildAgents(new Map()), []);
  // The table is data: claude and codex first, more can follow; Antigravity's agy is one.
  assertEquals(AGENT_TOOLS.slice(0, 2).map((t) => t.name), ["claude", "codex"]);
  assertEquals(AGENT_TOOLS.find((t) => t.name === "agy")?.label, "Antigravity");
});

Deno.test("userBinDirs: under the home folder, none without one", () => {
  const dirs = userBinDirs("/Users/me/");
  assertEquals(dirs[0], "/Users/me/.local/bin");
  assertEquals(dirs.includes("/Users/me/.claude/local"), true);
  assertEquals(userBinDirs(undefined), []);
  assertEquals(userBinDirs("relative"), []);
});

const FOUND: Launchables = {
  shells: [
    { path: "/bin/zsh", label: "zsh", isDefault: true },
    { path: "/bin/bash", label: "bash", isDefault: false },
  ],
  agents: [{
    name: "claude",
    label: "Claude Code",
    path: "/u/.local/bin/claude",
  }],
};

Deno.test("launchSections: shells, agents, ssh; empty sections left out", () => {
  const sections = launchSections(FOUND, [{ alias: "web-1" }, {
    alias: "db",
    tint: "red",
  }]);
  assertEquals(sections.map((s) => s.id), ["shells", "agents", "ssh"]);
  assertEquals(flatEntries(sections).map((e) => e.id), [
    "shell:/bin/zsh",
    "shell:/bin/bash",
    "agent:claude",
    "ssh:web-1",
    "ssh:db",
  ]);
  assertEquals(flatEntries(sections)[0].detail, "/bin/zsh · default");
  assertEquals(
    launchSections({ shells: FOUND.shells, agents: [] }, []).map((s) => s.id),
    ["shells"],
  );
});

Deno.test("moveIndex: wraps, enters from either end, empty list", () => {
  assertEquals(moveIndex(3, 0, 1), 1);
  assertEquals(moveIndex(3, 2, 1), 0);
  assertEquals(moveIndex(3, 0, -1), 2);
  assertEquals(moveIndex(3, -1, 1), 0);
  assertEquals(moveIndex(3, -1, -1), 2);
  assertEquals(moveIndex(3, 7, 1), 0);
  assertEquals(moveIndex(0, 0, 1), -1);
});

Deno.test("plusEntry: default, last used, a specific entry, and fallbacks", () => {
  const entries = flatEntries(launchSections(FOUND, [{ alias: "web-1" }]));
  assertStrictEquals(plusEntry("default", "agent:claude", entries), undefined);
  assertEquals(plusEntry("last", "agent:claude", entries)?.id, "agent:claude");
  assertStrictEquals(plusEntry("last", null, entries), undefined);
  assertEquals(plusEntry("ssh:web-1", null, entries)?.id, "ssh:web-1");
  assertEquals(
    plusEntry("shell:/bin/bash", null, entries)?.id,
    "shell:/bin/bash",
  );
  // Gone (uninstalled, deleted, not loaded yet): the default shell.
  assertStrictEquals(plusEntry("agent:codex", null, entries), undefined);
  assertStrictEquals(plusEntry("last", "ssh:gone", entries), undefined);
  assertStrictEquals(plusEntry("agent:claude", null, []), undefined);
  // The default shell's own entry is plain `+`.
  assertStrictEquals(plusEntry("shell:/bin/zsh", null, entries), undefined);
});

Deno.test("plusLabel: the + tooltip", () => {
  const entries = flatEntries(launchSections(FOUND, [{ alias: "web-1" }]));
  assertEquals(plusLabel(undefined), "New terminal");
  assertEquals(plusLabel(entries[2]), "New: Claude Code");
  assertEquals(plusLabel(entries[3]), "New: ssh web-1");
});

Deno.test("sanitizePlusOpens and isEntryId", () => {
  assertEquals(sanitizePlusOpens("default"), "default");
  assertEquals(sanitizePlusOpens("last"), "last");
  assertEquals(sanitizePlusOpens("agent:claude"), "agent:claude");
  assertEquals(sanitizePlusOpens("shell:/bin/zsh"), "shell:/bin/zsh");
  for (
    const bad of [
      "",
      "agent:",
      "nope:x",
      3,
      null,
      {},
      "ssh:a\0b",
      `ssh:${"x".repeat(1100)}`,
    ]
  ) {
    assertEquals(sanitizePlusOpens(bad), "default", String(bad));
  }
  assertEquals(isEntryId("ssh:web-1"), true);
  assertEquals(isEntryId("ssh"), false);
});

/** A tree's rows as labels: separators "-", each submenu `{ title: [rows] }`. */
function treeLabels(groups: readonly LaunchGroup[]): unknown[] {
  return groups.map((g) => ({
    [g.title]: g.items.map((n) =>
      n.type === "separator"
        ? "-"
        : n.type === "entry"
        ? n.entry.label
        : n.label
    ),
  }));
}

const ALL: Launchables = {
  shells: FOUND.shells,
  agents: [
    { name: "claude", label: "Claude Code", path: "/u/bin/claude" },
    { name: "codex", label: "Codex", path: "/u/bin/codex" },
    { name: "opencode", label: "opencode", path: "/u/bin/opencode" },
  ],
};

const OLLAMA = {
  pairs: [{ harness: "claude", model: "qwen3:8b" }],
  harnesses: new Set(["claude"]),
  models: new Set(["qwen3:8b"]),
};

Deno.test("launchTree: Web Browser, Shell, SSH, Terminal, Coding, in that order", () => {
  const groups = launchTree(
    launchSections(ALL, [{ alias: "web-1" }], OLLAMA),
    {
      web: { open: true, history: true, bookmarks: true, downloads: true },
      chat: true,
      ollama: true,
      anthropic: true,
      presets: [{ id: "p1", name: "Reviewer" }, {
        id: "p2",
        name: "Fast",
        agent: "codex",
      }],
    },
  );
  assertEquals(treeLabels(groups), [
    { "Web Browser": ["Open", "History", "Bookmark Manager", "Downloads"] },
    { Shell: ["zsh", "bash"] },
    { SSH: ["Connections Manager", "-", "web-1"] },
    {
      Terminal: [
        "Claude Code",
        "Codex",
        "Gemini CLI (API key)",
        "Antigravity",
        "Aider",
        "opencode",
        "Goose",
        "Hermes Agent",
        "OpenClaw",
        "-",
        "claude · qwen3:8b",
      ],
    },
    {
      Coding: [
        "Claude Code",
        "Reviewer",
        "Codex",
        "Fast",
        "Antigravity",
        "Gemini CLI",
        "OpenCode",
        "Goose",
        "Aider",
        "Ollama",
        "Anthropic API",
        "-",
        "Ollama models…",
      ],
    },
  ]);
  // The tooltips say what each row opens.
  const detail = (group: number, label: string) => {
    const node = groups[group].items.find((n) =>
      n.type !== "separator" &&
      (n.type === "entry" ? n.entry.label : n.label) === label
    );
    return node && node.type !== "separator" ? node.detail : undefined;
  };
  assertEquals(
    detail(3, "Claude Code"),
    "Claude Code in a plain terminal",
  );
  assertEquals(
    detail(4, "Claude Code"),
    "Qutty's chat view; Claude Code runs headless",
  );
  assertEquals(
    detail(1, "zsh"),
    "A terminal running /bin/zsh, your default shell",
  );
  assert(
    groups.flatMap((g) => g.items).every((n) =>
      n.type === "separator" || n.detail.length > 0
    ),
  );
  // Coding's commands: the chats (a preset's with its id) and the Ollama dialog.
  assertEquals(
    groups[4].items.flatMap((n) => n.type === "command" ? [n.command] : []),
    [
      { kind: "agentChat", agent: "claude" },
      { kind: "agentChat", agent: "claude", presetId: "p1" },
      { kind: "agentChat", agent: "codex" },
      { kind: "agentChat", agent: "codex", presetId: "p2" },
      { kind: "agentChat", agent: "antigravity" },
      { kind: "agentChat", agent: "gemini" },
      { kind: "agentChat", agent: "opencode" },
      { kind: "agentChat", agent: "goose" },
      { kind: "agentChat", agent: "aider" },
      { kind: "agentChat", agent: "ollama" },
      { kind: "agentChat", agent: "anthropic" },
      { kind: "ollamaModels" },
    ],
  );
});

/** A tree's rows offered for install: `label` → its tool. */
function installRows(groups: readonly LaunchGroup[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const g of groups) {
    for (const n of g.items) {
      if (n.type === "separator" || !n.install) continue;
      out[`${g.title}/${n.type === "entry" ? n.entry.label : n.label}`] =
        n.install;
    }
  }
  return out;
}

Deno.test("launchTree: not-installed tools stay listed, flagged with the tool to install", () => {
  // Nothing loaded yet, no web engine, no agent tiles: SSH → Connections Manager alone (nothing
  // is offered for install before the backend has said what is there).
  assertEquals(treeLabels(launchTree([])), [{ SSH: ["Connections Manager"] }]);
  // Claude Code alone, agent tiles on: every other tool listed, Codex's and Antigravity's chats too.
  const groups = launchTree(launchSections(FOUND, []), {
    chat: true,
    install: { os: "darwin", helpers: ["curl", "bash", "sh"] },
  });
  assertEquals(treeLabels(groups), [
    { Shell: ["zsh", "bash"] },
    { SSH: ["Connections Manager"] },
    {
      Terminal: [
        "Claude Code",
        "Codex",
        "Gemini CLI (API key)",
        "Antigravity",
        "Aider",
        "opencode",
        "Goose",
        "Hermes Agent",
        "OpenClaw",
      ],
    },
    {
      Coding: [
        "Claude Code",
        "Codex",
        "Antigravity",
        "Gemini CLI",
        "OpenCode",
        "Goose",
        "Aider",
      ],
    },
  ]);
  assertEquals(installRows(groups), {
    "Terminal/Codex": "codex",
    "Terminal/Gemini CLI (API key)": "gemini",
    "Terminal/Antigravity": "agy",
    "Terminal/Aider": "aider",
    "Terminal/opencode": "opencode",
    "Terminal/Goose": "goose",
    "Terminal/Hermes Agent": "hermes",
    "Terminal/OpenClaw": "openclaw",
    "Coding/Codex": "codex",
    "Coding/Antigravity": "agy",
    "Coding/Gemini CLI": "gemini",
    "Coding/OpenCode": "opencode",
    "Coding/Goose": "goose",
    "Coding/Aider": "aider",
  });
  // A missing tool's entry is flagged and launches by its bare name; installed ones are not.
  const terminal = groups[2].items;
  const agy = terminal.find((n) =>
    n.type === "entry" && n.entry.id === "agent:agy"
  );
  assert(agy?.type === "entry" && agy.entry.kind === "agent");
  assertEquals(agy.entry.kind === "agent" && agy.entry.missing, true);
  assertEquals(agy.entry.kind === "agent" && agy.entry.agent.path, "agy");
  // The tooltip names the installer for this OS and what it has.
  assertEquals(
    agy.detail,
    "Not installed: click to install it with Google's Antigravity CLI installer",
  );
  const gemini = terminal.find((n) =>
    n.type === "entry" && n.entry.id === "agent:gemini"
  );
  // Gemini CLI needs npm or brew, neither here: its install page.
  assertEquals(
    gemini?.type === "entry" && gemini.detail,
    "Not installed: click to open Gemini CLI (API key)'s install page",
  );
  const claude = terminal[0];
  assert(claude.type === "entry" && claude.install === undefined);
  assertEquals(
    claude.type === "entry" && claude.detail,
    "Claude Code in a plain terminal",
  );
  // Ollama known missing: Coding → Ollama and "Ollama models…" listed anyway, flagged.
  assertEquals(
    installRows(
      launchTree(launchSections(FOUND, []), {
        chat: true,
        ollamaMissing: true,
      }),
    ),
    {
      "Terminal/Codex": "codex",
      "Terminal/Gemini CLI (API key)": "gemini",
      "Terminal/Antigravity": "agy",
      "Terminal/Aider": "aider",
      "Terminal/opencode": "opencode",
      "Terminal/Goose": "goose",
      "Terminal/Hermes Agent": "hermes",
      "Terminal/OpenClaw": "openclaw",
      "Coding/Codex": "codex",
      "Coding/Antigravity": "agy",
      "Coding/Gemini CLI": "gemini",
      "Coding/OpenCode": "opencode",
      "Coding/Goose": "goose",
      "Coding/Aider": "aider",
      "Coding/Ollama": "ollama",
      "Coding/Ollama models…": "ollama",
    },
  );
  // Without agent tiles the tools still run in a terminal; installed Ollama keeps its dialog.
  assertEquals(
    treeLabels(launchTree(launchSections(FOUND, []), { ollama: true }))
      .slice(3),
    [{ Coding: ["Ollama models…"] }],
  );
  // History and Bookmark Manager without the native engine's Open.
  assertEquals(
    treeLabels(launchTree([], { web: { history: true, bookmarks: true } }))[0],
    { "Web Browser": ["History", "Bookmark Manager"] },
  );
});

Deno.test("findEntry: an installed entry, or the missing tool the native menu's item names", () => {
  const sections = launchSections(FOUND, []);
  assertEquals(findEntry(sections, "agent:claude")?.kind, "agent");
  const agy = findEntry(sections, "agent:agy");
  assertEquals(agy?.kind === "agent" && agy.missing, true);
  assertEquals(findEntry(sections, "agent:nope"), undefined);
  // Before the backend answered: nothing is missing yet.
  assertEquals(findEntry([], "agent:agy"), undefined);
});

Deno.test("redetected: after an install, the tool's entry with its absolute path", () => {
  const after: Launchables = {
    ...FOUND,
    agents: [...FOUND.agents, {
      name: "agy",
      label: "Antigravity",
      path: "/Users/me/.local/bin/agy",
    }],
  };
  const entry = redetected(after, "agy");
  assertEquals(entry, {
    kind: "agent",
    id: "agent:agy",
    label: "Antigravity",
    detail: "agy",
    agent: {
      name: "agy",
      label: "Antigravity",
      path: "/Users/me/.local/bin/agy",
    },
  });
  // Still not there, or only a bare name: not found.
  assertEquals(redetected(FOUND, "agy"), undefined);
  assertEquals(
    redetected(
      { ...FOUND, agents: [{ name: "agy", label: "A", path: "agy" }] },
      "agy",
    ),
    undefined,
  );
});

Deno.test("flyoutPosition: beside the menu, flipped and moved up near the edges", () => {
  const view = { width: 1000, height: 800 };
  const size = { width: 200, height: 300 };
  const menu = { left: 10, top: 40, right: 230, bottom: 300 };
  const row = { left: 14, top: 100, right: 226, bottom: 124 };
  // Room on the right: there, its first row level with the row.
  assertEquals(flyoutPosition(row, menu, size, view), {
    left: 232,
    top: 95,
    side: "right",
  });
  // The menu near the right edge: flipped left.
  assertEquals(
    flyoutPosition(
      { ...row, left: 774, right: 986 },
      { ...menu, left: 770, right: 990 },
      size,
      view,
    ),
    { left: 568, top: 95, side: "left" },
  );
  // Preferring the left (a menu in the window's right half) with room there.
  assertEquals(
    flyoutPosition(row, { ...menu, left: 400, right: 620 }, size, view, {
      prefer: "left",
    }).side,
    "left",
  );
  // Preferring the left with no room there: the right.
  assertEquals(
    flyoutPosition(row, menu, size, view, { prefer: "left" }).side,
    "right",
  );
  // A row near the bottom: moved up to stay inside.
  assertEquals(
    flyoutPosition({ ...row, top: 700, bottom: 724 }, menu, size, view).top,
    492,
  );
  // Taller than the window: pinned to the top margin.
  assertEquals(
    flyoutPosition(row, menu, { width: 200, height: 900 }, view).top,
    8,
  );
  // Neither side fits (a narrow window): against the edge with more room.
  assertEquals(
    flyoutPosition(
      row,
      { left: 60, top: 40, right: 340, bottom: 300 },
      { width: 300, height: 100 },
      { width: 400, height: 800 },
    ),
    { left: 92, top: 95, side: "right" },
  );
});

Deno.test("activeTileKind & plusLabel: follows the active tile kind unless Settings pins an entry", () => {
  assertEquals(activeTileKind(undefined), "terminal");
  assertEquals(activeTileKind({}), "terminal");
  assertEquals(activeTileKind({ web: { url: "https://qutty.org" } }), "web");
  assertEquals(activeTileKind({ editor: { mode: "code" } }), "editor");
  assertEquals(activeTileKind({ chat: { agent: "claude" } }), "chat");
  assertEquals(activeTileKind({ scm: { root: "/repo" } }), "scm");
  assertEquals(activeTileKind({ jupyter: { tab: "notebook" } }), "jupyter");
  assertEquals(activeTileKind({ api: { mode: "rest" } }), "api");
  assertEquals(activeTileKind({ db: { engine: "sqlite" } }), "db");
  assertEquals(activeTileKind({ containers: {} }), "containers");
  assertEquals(activeTileKind({ playground: {} }), "playground");
  assertEquals(activeTileKind({ tests: {} }), "tests");
  assertEquals(activeTileKind({ denext: {} }), "denext");
  assertEquals(activeTileKind({ fleet: {} }), "fleet");
  assertEquals(activeTileKind({ rmd: {} }), "rmd");
  assertEquals(activeTileKind({ vnc: {} }), "vnc");
  assertEquals(activeTileKind({ rdp: {} }), "rdp");
  assertEquals(activeTileKind({ ssh: { label: "prod-web" } }), "ssh");

  assertEquals(plusLabel(undefined), "New terminal");
  assertEquals(plusLabel(undefined, { web: {} }), "New web browser");
  assertEquals(plusLabel(undefined, { editor: {} }), "New editor");
  assertEquals(plusLabel(undefined, { chat: {} }), "New coding tile");
  assertEquals(plusLabel(undefined, { scm: {} }), "New source control");
  assertEquals(plusLabel(undefined, { jupyter: {} }), "New Jupyter notebook");
  assertEquals(
    plusLabel(undefined, { ssh: { label: "prod-web" } }),
    "New SSH: prod-web",
  );
  // Explicit Settings -> `+` opens pin always takes precedence over the active tile.
  assertEquals(
    plusLabel(
      {
        kind: "agent",
        id: "agent:claude",
        label: "Claude Code",
        detail: "claude",
        agent: {
          name: "claude",
          label: "Claude Code",
          path: "/usr/bin/claude",
        },
      },
      { web: {} },
    ),
    "New: Claude Code",
  );
});
