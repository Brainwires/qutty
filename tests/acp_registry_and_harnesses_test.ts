// Universal ACP Provider Registry, built-in native ACP adapters (Antigravity, Gemini CLI,
// OpenCode, Goose), custom ACP providers, and native Aider CLI adapter helpers.
// Run: deno test -A tests/acp_registry_and_harnesses_test.ts

import { assert, assertEquals, assertExists } from "@std/assert";
import {
  ACP_CATALOG_TEMPLATES,
  formatAcpArgs,
  formatAcpEnv,
  nextAcpProviderId,
  parseAcpArgs,
  parseAcpEnv,
  sanitizeAcpLaunch,
  sanitizeAcpProvider,
  sanitizeAcpProviders,
  toAcpLaunchSpec,
} from "../lib/agent/acp-registry.ts";
import {
  buildAiderArgs,
  isAiderAuthError,
  parseAiderUsage,
  parseGitUnifiedDiff,
  prepareAiderMessage,
} from "../lib/agent/aider.ts";
import {
  AGENT_KINDS,
  agentDefaultName,
  agentLabel,
  isAcpAgent,
} from "../lib/agent/adapter.ts";
import { agentEfforts, agentModes, loginCommand } from "../lib/agent/tile.ts";
import {
  AcpAgentAdapter,
  acpProfileFor,
  antigravityProfile,
  customAcpProfile,
  geminiProfile,
  gooseProfile,
  opencodeProfile,
} from "../desktop/agent-acp.ts";
import { AiderAgentAdapter } from "../desktop/agent-aider.ts";
import { agentStartInput, createAgentAdapter } from "../desktop/agent-host.ts";
import {
  AGENT_TOOLS,
  type Launchables,
  launchSections,
  launchTree,
} from "../lib/launcher.ts";
import { menuAction, shellMenu } from "../lib/workspace/menus.ts";
import {
  DEFAULT_SETTINGS,
  initialState,
  reduce,
  sanitizeSettings,
} from "../lib/workspace/store.ts";

Deno.test("ACP_CATALOG_TEMPLATES: all templates are valid, unique, and never include X/Grok", () => {
  const sanitized = sanitizeAcpProviders(ACP_CATALOG_TEMPLATES);
  assertEquals(sanitized.length, ACP_CATALOG_TEMPLATES.length);
  for (const t of ACP_CATALOG_TEMPLATES) {
    assert(!/\b(grok|xai)\b/i.test(`${t.id} ${t.label} ${t.program}`));
  }
});

Deno.test("sanitizeAcpProvider: validates id/label/program, strips QUTTY_* env, rejects bad inputs", () => {
  const clean = sanitizeAcpProvider({
    id: "Kiro",
    label: "  Kiro CLI  ",
    program: " kiro-cli ",
    args: ["acp", "--verbose", "bad\0arg"],
    env: {
      API_ENDPOINT: "https://example.test",
      QUTTY_SOCK: "/tmp/evil.sock",
      "123BAD": "x",
    },
    color: "#9046FF",
    glyph: "◆extra",
    docs: "https://kiro.dev/",
  });
  assertExists(clean);
  assertEquals(clean.id, "kiro");
  assertEquals(clean.label, "Kiro CLI");
  assertEquals(clean.program, "kiro-cli");
  assertEquals(clean.args, ["acp", "--verbose"]);
  assertEquals(clean.env, { API_ENDPOINT: "https://example.test" });
  assertEquals(clean.color, "#9046ff");
  assertEquals(clean.glyph, "◆e");
  assertEquals(clean.docs, "https://kiro.dev/");

  // Invalid cases rejected.
  assertEquals(
    sanitizeAcpProvider({ id: "bad id!", label: "X", program: "x" }),
    undefined,
  );
  assertEquals(
    sanitizeAcpProvider({ id: "ok", label: "", program: "x" }),
    undefined,
  );
  assertEquals(
    sanitizeAcpProvider({ id: "ok", label: "X", program: "bad\nbin" }),
    undefined,
  );
  assertEquals(sanitizeAcpLaunch(null), undefined);
});

Deno.test("parseAcpArgs / formatAcpArgs and parseAcpEnv / formatAcpEnv round-trip", () => {
  const args = parseAcpArgs(`acp --mode "plan mode" --tag 'my tag' --plain`);
  assertEquals(args, [
    "acp",
    "--mode",
    "plan mode",
    "--tag",
    "my tag",
    "--plain",
  ]);
  assertEquals(parseAcpArgs(formatAcpArgs(args)), args);

  const env = parseAcpEnv(`
    # comment
    GOOSE_PROVIDER=anthropic
    QUTTY_TILE_ID=forbidden
    FOO=bar=baz
  `);
  assertEquals(env, { GOOSE_PROVIDER: "anthropic", FOO: "bar=baz" });
  assertEquals(parseAcpEnv(formatAcpEnv(env)), env);
});

Deno.test("nextAcpProviderId: generates unique slugs", () => {
  assertEquals(nextAcpProviderId([], "My Agent!"), "my-agent");
  assertEquals(nextAcpProviderId([{ id: "acp" }], "acp"), "acp-2");
  assertEquals(
    nextAcpProviderId([{ id: "acp" }, { id: "acp-2" }], "acp"),
    "acp-3",
  );
});

Deno.test("AgentKind labels, default names, ACP classification, modes, efforts, login", () => {
  for (const kind of ["gemini", "opencode", "goose", "aider", "acp"] as const) {
    assert(AGENT_KINDS.includes(kind));
  }
  assert(isAcpAgent("antigravity"));
  assert(isAcpAgent("gemini"));
  assert(isAcpAgent("opencode"));
  assert(isAcpAgent("goose"));
  assert(isAcpAgent("acp"));
  assert(!isAcpAgent("claude"));
  assert(!isAcpAgent("codex"));
  assert(!isAcpAgent("aider"));

  assertEquals(agentLabel("gemini"), "Gemini CLI");
  assertEquals(agentLabel("opencode"), "OpenCode");
  assertEquals(agentLabel("goose"), "Goose");
  assertEquals(agentLabel("aider"), "Aider");
  assertEquals(agentLabel("acp", { label: "Kiro CLI" }), "Kiro CLI");
  assertEquals(agentDefaultName("acp", { id: "kiro" }), "kiro");

  const listedModes = [{ id: "build", label: "Build" }];
  assertEquals(agentModes("opencode", listedModes), listedModes);
  assertEquals(agentModes("goose", listedModes), listedModes);
  assertEquals(agentModes("acp", listedModes), listedModes);
  assertEquals(agentModes("aider", listedModes), undefined);

  assertEquals(
    agentEfforts("gemini", [{
      id: "pro",
      label: "Pro",
      efforts: ["low", "high"],
    }]),
    ["", "low", "high"],
  );
  assertEquals(loginCommand("opencode")?.args, ["acp", "--login"]);
  assertEquals(loginCommand("goose")?.args, ["configure"]);
  assertEquals(loginCommand("gemini")?.program, "gemini");
});

Deno.test("acpProfileFor and createAgentAdapter dispatch every built-in and custom harness", () => {
  assertEquals(
    acpProfileFor({ agent: "antigravity", cwd: "/tmp" }),
    antigravityProfile,
  );
  assertEquals(acpProfileFor({ agent: "gemini", cwd: "/tmp" }), geminiProfile);
  assertEquals(
    acpProfileFor({ agent: "opencode", cwd: "/tmp" }),
    opencodeProfile,
  );
  assertEquals(acpProfileFor({ agent: "goose", cwd: "/tmp" }), gooseProfile);
  assertEquals(geminiProfile.args({ cwd: "/tmp", sandbox: true }), [
    "--acp",
    "--sandbox",
  ]);
  assertEquals(opencodeProfile.args({ cwd: "/tmp" }), ["acp"]);
  assertEquals(gooseProfile.args({ cwd: "/tmp" }), ["acp"]);

  const customLaunch = toAcpLaunchSpec({
    id: "kiro",
    label: "Kiro CLI",
    program: "kiro-cli",
    args: ["acp"],
    env: { KIRO_MODE: "1" },
  });
  const prof = customAcpProfile(customLaunch);
  assertEquals(prof.label, "Kiro CLI");
  assertEquals(prof.program, "kiro-cli");
  assertEquals(prof.args({ cwd: "/tmp" }), ["acp"]);
  assertEquals(prof.env, { KIRO_MODE: "1" });

  const opts = { hubArgs: () => [] };
  const tile = { id: "agent-1", env: { QUTTY_TILE_ID: "agent-1" } };
  assert(
    createAgentAdapter({ agent: "gemini", cwd: "/tmp" }, tile, opts) instanceof
      AcpAgentAdapter,
  );
  assert(
    createAgentAdapter(
      { agent: "opencode", cwd: "/tmp" },
      tile,
      opts,
    ) instanceof AcpAgentAdapter,
  );
  assert(
    createAgentAdapter({ agent: "goose", cwd: "/tmp" }, tile, opts) instanceof
      AcpAgentAdapter,
  );
  assert(
    createAgentAdapter(
      { agent: "acp", acp: customLaunch, cwd: "/tmp" },
      tile,
      opts,
    ) instanceof AcpAgentAdapter,
  );
  assert(
    createAgentAdapter({ agent: "aider", cwd: "/tmp" }, tile, opts) instanceof
      AiderAgentAdapter,
  );
});

Deno.test("agentStartInput validates custom ACP launch payload", async () => {
  const missing = await agentStartInput["~standard"].validate({
    agent: "acp",
    cwd: "/tmp",
  });
  assert("issues" in missing && (missing.issues?.length ?? 0) > 0);

  const ok = await agentStartInput["~standard"].validate({
    agent: "acp",
    cwd: "/tmp",
    acp: { id: "amp", label: "Amp", program: "amp", args: ["acp"] },
  });
  assert("value" in ok);
  assertEquals(ok.value.agent, "acp");
  assertEquals(ok.value.acp?.program, "amp");
});

Deno.test("Aider pure helpers: args, message prep, usage parsing, auth detection, unified diff", () => {
  const args = buildAiderArgs({
    chatHistoryFile: "/tmp/h.md",
    restoreHistory: true,
    prompt: "fix bug",
    model: "sonnet",
    permissionMode: "plan",
    files: ["src/a.ts", "src/a.ts", "src/b.ts"],
    readFiles: ["/tmp/img.png"],
  });
  assert(args.includes("--restore-chat-history"));
  assert(args.includes("--chat-mode"));
  assert(args.includes("ask"));
  assert(args.includes("--model"));
  assert(args.includes("sonnet"));
  assertEquals(args.filter((a) => a === "--file").length, 2);
  assert(args.includes("--read"));
  assertEquals(args.at(-2), "--message");
  assertEquals(args.at(-1), "fix bug");

  const prep = prepareAiderMessage(
    {
      text: "Check @src/app.ts please",
      attachments: [{
        name: "err.log",
        kind: "text",
        mediaType: "text/plain",
        data: "stack trace",
      }],
    },
    { systemPrompt: "Be concise." },
    true,
  );
  assertEquals(prep.files, ["src/app.ts"]);
  assert(prep.prompt.includes("[Instructions]\nBe concise."));
  assert(prep.prompt.includes("--- err.log ---\nstack trace"));

  const usage = parseAiderUsage(
    "Applied edit to app.ts\nTokens: 2.5k sent, 410 received. Cost: $0.008 message, $0.024 session.\n",
  );
  assertEquals(usage, {
    sentTokens: 2500,
    outputTokens: 410,
    messageCostUsd: 0.008,
    sessionCostUsd: 0.024,
  });

  assert(isAiderAuthError("Error: OPENAI_API_KEY not set"));
  assert(!isAiderAuthError("Applied edit to src/main.ts"));

  const diff = [
    "diff --git a/src/a.ts b/src/a.ts",
    "--- a/src/a.ts",
    "+++ b/src/a.ts",
    "@@ -1,2 +1,2 @@",
    "-const x = 1;",
    "+const x = 2;",
    " export default x;",
  ].join("\n");
  const parsed = parseGitUnifiedDiff(diff);
  assertEquals(parsed, [{
    path: "src/a.ts",
    patch: [{
      oldStart: 1,
      newStart: 1,
      lines: ["-const x = 1;", "+const x = 2;", " export default x;"],
    }],
  }]);
});

Deno.test("launchTree, native menus, and store persist & expose built-in + custom ACP providers", () => {
  assert(AGENT_TOOLS.some((t) => t.name === "goose"));

  const found: Launchables = {
    shells: [{ path: "/bin/zsh", label: "zsh", isDefault: true }],
    agents: [
      { name: "claude", label: "Claude Code", path: "/usr/local/bin/claude" },
      {
        name: "opencode",
        label: "opencode",
        path: "/opt/homebrew/bin/opencode",
      },
    ],
  };
  const custom = [
    { id: "kiro", label: "Kiro CLI", program: "kiro-cli", args: ["acp"] },
    {
      id: "hidden",
      label: "Hidden ACP",
      program: "hidden-acp",
      args: [],
      enabled: false,
    },
  ];
  const groups = launchTree(launchSections(found, []), {
    chat: true,
    acpProviders: custom,
  });
  const coding = groups.find((g) => g.id === "coding");
  assertExists(coding);
  const labels = coding.items.flatMap((n) =>
    n.type === "command" ? [n.label] : []
  );
  assert(labels.includes("Claude Code"));
  assert(labels.includes("Gemini CLI"));
  assert(labels.includes("OpenCode"));
  assert(labels.includes("Goose"));
  assert(labels.includes("Aider"));
  assert(labels.includes("Kiro CLI"));
  assert(!labels.includes("Hidden ACP"));

  // Native menu item round-trip for custom ACP provider.
  const menu = shellMenu("mac", {
    sections: launchSections(found, []),
    ollama: false,
    webPage: false,
    agentChat: true,
    acpProviders: custom,
  });
  assert(JSON.stringify(menu).includes("qutty:launch-agent-acp:kiro"));
  assertEquals(menuAction("qutty:launch-agent-acp:kiro"), {
    kind: "agentChat",
    agent: "acp",
    acpProvider: "kiro",
  });

  // Store persistence & reducer.
  assertEquals(DEFAULT_SETTINGS.acpProviders, []);
  const s = sanitizeSettings({ acpProviders: custom });
  assertEquals(s.acpProviders.length, 2);
  const next = reduce(initialState(), {
    type: "setAcpProviders",
    providers: custom,
  });
  assertEquals(next.settings.acpProviders.length, 2);
  assertEquals(next.settings.acpProviders[0].id, "kiro");
});
