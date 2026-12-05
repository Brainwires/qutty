// The agent hub's launch wiring (lib/hub/launch.ts), the shims' sync with lib/hub/scripts.ts,
// and the screen mirror (lib/hub/mirror.ts).

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  claudeHooksSettings,
  claudeMcpConfig,
  CODEX_SESSION_FLAGS_SOURCE_WINDOWS,
  codexHookHash,
  codexHookKey,
  codexHubArgs,
  hookCommand,
  hubArgsFor,
  hubPaths,
  isWindowsHub,
  powershellQuote,
  shellQuote,
  tomlQuoteFree,
  tomlString,
} from "../lib/hub/launch.ts";
import { parse as parseToml } from "@std/toml";
import { HOOK_EVENTS } from "../lib/hub/hooks.ts";
import {
  QUTTY_BROWSER_SCRIPT,
  QUTTY_HOOK_SCRIPT,
  QUTTY_MCP_SCRIPT,
} from "../lib/hub/scripts.ts";
import { grepMatcher, ScreenMirror } from "../lib/hub/mirror.ts";
import { AGENT_TOOLS } from "../lib/launcher.ts";

const paths = hubPaths("/Users/ann");

Deno.test("hubPaths: everything under ~/.qutty", () => {
  assertEquals(paths, {
    dir: "/Users/ann/.qutty",
    bin: "/Users/ann/.qutty/bin",
    mcp: "/Users/ann/.qutty/bin/qutty-mcp",
    hook: "/Users/ann/.qutty/bin/qutty-hook",
    claudeMcpConfig: "/Users/ann/.qutty/claude-mcp.json",
    claudeHooks: "/Users/ann/.qutty/claude-hooks.json",
  });
  assertEquals(hubPaths("/home/bo/").dir, "/home/bo/.qutty");
});

Deno.test("argv: Claude Code gets --mcp-config and --settings; Codex -c overrides; others nothing", () => {
  assertEquals(hubArgsFor("claude", paths), [
    "--mcp-config",
    "/Users/ann/.qutty/claude-mcp.json",
    "--settings",
    "/Users/ann/.qutty/claude-hooks.json",
  ]);
  // (the Codex overrides in detail: tests/hub_codex_test.ts)
  assertEquals(hubArgsFor("codex", paths), codexHubArgs(paths));
  for (
    const tool of AGENT_TOOLS.filter((t) =>
      t.name !== "claude" && t.name !== "codex"
    )
  ) {
    assertEquals(hubArgsFor(tool.name, paths), [], tool.name);
  }
  assertEquals(hubArgsFor(undefined, paths), []);
});

Deno.test("argv: skipped when the user-scope integration is installed (no double registration)", () => {
  assertEquals(hubArgsFor("claude", paths, { claude: true }), []);
  assertEquals(hubArgsFor("codex", paths, { codex: true }), []);
  assertEquals(
    hubArgsFor("codex", paths, { claude: true }),
    codexHubArgs(paths),
  );
});

Deno.test("argv: paths with spaces and quotes stay one argument / valid TOML", () => {
  const odd = hubPaths(`/Users/a "b" c`);
  const [, value] = codexHubArgs(odd);
  assertEquals(
    value,
    `mcp_servers.qutty.command="/Users/a \\"b\\" c/.qutty/bin/qutty-mcp"`,
  );
  assertEquals(JSON.parse(tomlString("x\\y")), "x\\y");
  assertEquals(shellQuote("/plain/path"), "/plain/path");
  assertEquals(shellQuote("/it's here"), `'/it'\\''s here'`);
  assertEquals(
    hookCommand(hubPaths("/Users/my name")),
    "'/Users/my name/.qutty/bin/qutty-hook' claude",
  );
});

Deno.test("Windows: paths with backslashes, the .exe relay shims", () => {
  assertEquals(hubPaths("C:\\Users\\Jane Doe"), {
    dir: "C:\\Users\\Jane Doe\\.qutty",
    bin: "C:\\Users\\Jane Doe\\.qutty\\bin",
    mcp: "C:\\Users\\Jane Doe\\.qutty\\bin\\qutty-mcp.exe",
    hook: "C:\\Users\\Jane Doe\\.qutty\\bin\\qutty-hook.exe",
    claudeMcpConfig: "C:\\Users\\Jane Doe\\.qutty\\claude-mcp.json",
    claudeHooks: "C:\\Users\\Jane Doe\\.qutty\\claude-hooks.json",
  });
  assertEquals(hubPaths("C:\\Users\\bo\\").dir, "C:\\Users\\bo\\.qutty");
  assert(isWindowsHub(hubPaths("D:/home/x")));
  assert(!isWindowsHub(paths));
});

Deno.test("Windows hook commands: Git Bash words for Claude Code, PowerShell for Codex", () => {
  const jane = hubPaths("C:\\Users\\Jane Doe");
  // Claude Code runs hooks with Git Bash: forward slashes, POSIX-quoted when needed.
  assertEquals(
    hookCommand(jane),
    "'C:/Users/Jane Doe/.qutty/bin/qutty-hook.exe' claude",
  );
  assertEquals(
    hookCommand(hubPaths("C:\\Users\\bo")),
    "C:/Users/bo/.qutty/bin/qutty-hook.exe claude",
  );
  assertEquals(
    hookCommand(hubPaths("C:\\Users\\O'Neil")),
    "'C:/Users/O'\\''Neil/.qutty/bin/qutty-hook.exe' claude",
  );
  // Codex runs hooks with PowerShell: the call operator and a literal string.
  assertEquals(
    hookCommand(jane, "codex"),
    "& 'C:\\Users\\Jane Doe\\.qutty\\bin\\qutty-hook.exe' codex",
  );
  assertEquals(
    hookCommand(hubPaths("C:\\Users\\O'Neil $x"), "codex"),
    "& 'C:\\Users\\O''Neil $x\\.qutty\\bin\\qutty-hook.exe' codex",
  );
  assertEquals(powershellQuote("a\u2019b"), "'a\u2019\u2019b'");
  // The settings file Claude Code loads, and its MCP server: the exe's path as is.
  const hooks = JSON.parse(claudeHooksSettings(jane)).hooks;
  assertEquals(
    hooks.Stop[0].hooks[0].command,
    "'C:/Users/Jane Doe/.qutty/bin/qutty-hook.exe' claude",
  );
  assertEquals(
    JSON.parse(claudeMcpConfig(jane)).mcpServers.qutty.command,
    "C:\\Users\\Jane Doe\\.qutty\\bin\\qutty-mcp.exe",
  );
  assertEquals(hubArgsFor("claude", jane), [
    "--mcp-config",
    "C:\\Users\\Jane Doe\\.qutty\\claude-mcp.json",
    "--settings",
    "C:\\Users\\Jane Doe\\.qutty\\claude-hooks.json",
  ]);
});

Deno.test("Windows Codex overrides: the exe as valid TOML, PowerShell hooks, trust keyed under C:\\", () => {
  const jane = hubPaths("C:\\Users\\Jane Doe");
  const args = codexHubArgs(jane);
  // Literal strings: no `"` anywhere (a resume line typed into cmd.exe or Windows PowerShell).
  assertEquals(
    args[1],
    "mcp_servers.qutty.command='C:\\Users\\Jane Doe\\.qutty\\bin\\qutty-mcp.exe'",
  );
  for (const a of args) assert(!a.includes('"'), a);
  const stop = args.find((a) => a.startsWith("hooks.Stop="))!;
  assertStringIncludes(
    stop,
    "command = '''& 'C:\\Users\\Jane Doe\\.qutty\\bin\\qutty-hook.exe' codex'''",
  );
  const state = args.at(-1)!;
  assertStringIncludes(
    state,
    `'${codexHookKey(CODEX_SESSION_FLAGS_SOURCE_WINDOWS, "Stop", 0)}' = `,
  );
  // As TOML they say what the basic strings said.
  const value = (a: string) =>
    parseToml(`v = ${a.slice(a.indexOf("=") + 1)}`).v;
  assertEquals(value(args[1]), jane.mcp);
  assertEquals(
    (value(stop) as { hooks: { command: string }[] }[])[0].hooks[0].command,
    "& 'C:\\Users\\Jane Doe\\.qutty\\bin\\qutty-hook.exe' codex",
  );
  assertEquals(
    Object.keys(value(state) as Record<string, unknown>)[0],
    codexHookKey(CODEX_SESSION_FLAGS_SOURCE_WINDOWS, "SessionStart", 0),
  );
  // A home with a `'` in it (O'Brien): a multi-line literal string, still no `"`.
  const obrien = codexHubArgs(hubPaths("C:\\Users\\O'Brien"));
  assertEquals(
    value(obrien[1]),
    "C:\\Users\\O'Brien\\.qutty\\bin\\qutty-mcp.exe",
  );
  for (const a of obrien) assert(!a.includes('"'), a);
  assertEquals(tomlQuoteFree("a\nb"), tomlString("a\nb"));
  assertEquals(tomlQuoteFree("ends'"), tomlString("ends'"));
  assertStringIncludes(state, codexHookHash(jane, "Stop"));
  // The hash follows the command: a Windows home's differs from a Mac's.
  assert(codexHookHash(jane, "Stop") !== codexHookHash(paths, "Stop"));
  assertEquals(
    CODEX_SESSION_FLAGS_SOURCE_WINDOWS,
    "C:\\<session-flags>\\config.toml",
  );
});

Deno.test("generated files: the MCP config and the hooks settings", () => {
  const mcp = JSON.parse(claudeMcpConfig(paths));
  assertEquals(mcp, {
    mcpServers: {
      qutty: { type: "stdio", command: paths.mcp, args: [], env: {} },
    },
  });
  const hooks = JSON.parse(claudeHooksSettings(paths)).hooks;
  assertEquals(Object.keys(hooks), [...HOOK_EVENTS]);
  for (const e of HOOK_EVENTS) {
    assertEquals(hooks[e], [{
      hooks: [{
        type: "command",
        command: `${paths.hook} claude`,
        timeout: 15,
      }],
    }]);
  }
});

Deno.test("shims: lib/hub/scripts.ts matches resources/bin (run scripts/gen-hub-scripts.ts)", () => {
  const root = new URL("../resources/bin/", import.meta.url);
  assertEquals(
    QUTTY_MCP_SCRIPT,
    Deno.readTextFileSync(new URL("qutty-mcp", root)),
  );
  assertEquals(
    QUTTY_HOOK_SCRIPT,
    Deno.readTextFileSync(new URL("qutty-hook", root)),
  );
  assertEquals(
    QUTTY_BROWSER_SCRIPT,
    Deno.readTextFileSync(new URL("qutty-browser", root)),
  );
  assertStringIncludes(QUTTY_BROWSER_SCRIPT, 'qutty-hook" open');
  assert(QUTTY_MCP_SCRIPT.startsWith("#!/usr/bin/env bash\n"));
  assertStringIncludes(QUTTY_MCP_SCRIPT, 'exec nc -U "$QUTTY_SOCK"');
  assertStringIncludes(QUTTY_HOOK_SCRIPT, "exit 0");
});

Deno.test("mirror: screen, scrollback paging, offset, grep, resize, alternate screen", async () => {
  const m = new ScreenMirror(30, 4);
  for (let i = 0; i < 10; i++) m.write(`row ${i}\r\n`);
  m.write("\x1b[32mprompt\x1b[0m $ ");
  assertEquals(await m.screen(), ["row 7", "row 8", "row 9", "prompt $"]);
  const last = await m.scrollback({ lines: 3 });
  assertEquals([last.total, last.start], [11, 8]);
  assertEquals(last.lines.map((l) => l.text), ["row 8", "row 9", "prompt $"]);
  const fromTop = await m.scrollback({ offset: 2, lines: 2 });
  assertEquals(fromTop.lines, [{ n: 2, text: "row 2" }, {
    n: 3,
    text: "row 3",
  }]);
  const grep = await m.scrollback({ grep: "row [13]$" });
  assertEquals(grep.lines.map((l) => l.n), [1, 3]);
  // A full-screen program's alternate screen shows on read_screen; the shell's history stays.
  m.write("\x1b[?1049h\x1b[H\x1b[2Jvim buffer");
  assertEquals(await m.screen(), ["vim buffer"]);
  m.write("\x1b[?1049l");
  assertEquals((await m.screen()).at(-1), "prompt $");
  m.resize(10, 4);
  assertEquals((await m.screen()).length <= 4, true);
  m.dispose();
});

Deno.test("grepMatcher: case-insensitive regex, literal fallback for a bad pattern", () => {
  assert(grepMatcher("err(or)?")("An ERROR here"));
  assert(grepMatcher("([")("weird ([ text"));
  assertEquals(grepMatcher("([")("nothing"), false);
});
