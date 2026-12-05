// Coding tiles on Windows, the pure parts, with the OS and the environment passed in so every
// branch runs on every CI leg: how each CLI is started (a PTY wrapper off Windows; piped, an `.exe`
// directly or an npm `.cmd` through cmd.exe, on Windows), Windows paths in the permission rules
// (and the ways a path could slip out of a folder rule), Claude Code's project-folder slug and
// where its sessions are, the resume line per shell flavor, and the Coding tiles' folders.

import { assert, assertEquals, assertThrows } from "@std/assert";
import {
  acpAgentLaunch,
  type AgentLaunch,
  batchCwdProblem,
  claudeAgentLaunch,
  cmdExe,
  codexAgentLaunch,
  needsPromptFile,
  pipedLaunch,
  windowsCommandArgv,
} from "../lib/agent/spawn.ts";
import {
  type ClaudeAgentConfig,
  FORWARD_SUBAGENT_TEXT,
} from "../lib/agent/claude-stream.ts";
import {
  isStrictlyUnder,
  normalizeAgentPath,
  parentOf,
  relativeTo,
  samePath,
} from "../lib/agent/paths.ts";
import {
  alwaysLabel,
  alwaysRule,
  isPlainCommand,
  normalizePath,
  ruleMatches,
  ruleText,
} from "../lib/agent/permission-rules.ts";
import type { PermissionRequest } from "../lib/agent/adapter.ts";
import {
  claudeConfigDir,
  claudeProjectDir,
  claudeProjectSlug,
  claudeTranscriptPath,
} from "../lib/agent/claude-history.ts";
import { identityOf, resumeHubArgs, resumeLine } from "../lib/agent/resume.ts";
import { absPath, isInside, shortPath } from "../lib/agent/changes.ts";
import { resolvePath } from "../lib/agent/inference-agent.ts";
import { fileUri } from "../lib/agent/mentions.ts";
import { folderPath } from "../desktop/agent-host.ts";
import { attentionLabel } from "../lib/os-labels.ts";

/** A Windows environment. */
const WIN_ENV: Record<string, string> = {
  ComSpec: "C:\\Windows\\system32\\cmd.exe",
  SystemRoot: "C:\\Windows",
};
const get = (name: string) => WIN_ENV[name];
const TILE_ENV = { QUTTY_HUB: "127.0.0.1:50123", QUTTY_TILE_TOKEN: "tok" };

const claudeCfg = (
  claude: string,
  extra: Partial<ClaudeAgentConfig> = {},
): ClaudeAgentConfig => ({
  claude,
  spec: { cwd: "C:\\src\\app", model: "opus" },
  hubArgs: ["--mcp-config", "C:\\Users\\me\\.qutty\\hub\\claude-mcp.json"],
  env: TILE_ENV,
  ...extra,
});

const piped = (l: AgentLaunch) => {
  assertEquals(l.kind, "piped");
  return l as Extract<AgentLaunch, { kind: "piped" }>;
};

// ---------------------------------------------------------------------------------------------
// Spawn argv per OS and CLI type
// ---------------------------------------------------------------------------------------------

Deno.test("windows coding: off Windows each CLI keeps its PTY wrapper", () => {
  for (const os of ["darwin", "linux"]) {
    const l = claudeAgentLaunch(claudeCfg("/usr/local/bin/claude"), os, get);
    assertEquals(l.kind, "pty");
    if (l.kind !== "pty") continue;
    assertEquals(l.program, "/usr/bin/env");
    assert(l.args.includes("/bin/bash"));
    assert(l.args.includes(`${FORWARD_SUBAGENT_TEXT}=1`));
    const codex = codexAgentLaunch(
      { codex: "/opt/codex", env: TILE_ENV },
      os,
      get,
    );
    assertEquals(codex.kind, "pty");
    const acp = acpAgentLaunch(
      { program: "/opt/agy", args: ["acp"], env: TILE_ENV },
      os,
      get,
    );
    assertEquals(acp.kind, "pty");
  }
});

Deno.test("windows coding: claude.exe is started directly with pipes and the hub variables", () => {
  const exe = "C:\\Users\\me\\.local\\bin\\claude.exe";
  const l = piped(claudeAgentLaunch(claudeCfg(exe), "windows", get));
  assertEquals(l.program, exe);
  assertEquals(l.file, exe);
  assertEquals(l.rawArguments, false);
  assertEquals(l.args.slice(0, 5), [
    "-p",
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
  ]);
  assert(l.args.includes("--mcp-config"));
  assertEquals(l.env, { ...TILE_ENV, [FORWARD_SUBAGENT_TEXT]: "1" });
  // No bash, no env wrapper.
  assert(!l.args.includes("/bin/bash"));
});

Deno.test("windows coding: npm's claude.cmd goes through cmd.exe, every argument quoted", () => {
  const cmd = "C:\\Users\\me\\AppData\\Roaming\\npm\\claude.cmd";
  const l = piped(claudeAgentLaunch(claudeCfg(cmd), "windows", get));
  assertEquals(l.program, "C:\\Windows\\system32\\cmd.exe");
  assertEquals(l.file, cmd);
  assertEquals(l.rawArguments, true);
  assertEquals(l.args.length, 1);
  const line = l.args[0];
  assert(line.startsWith(`/e:ON /v:OFF /d /c ""${cmd}" "-p" "--input-format"`));
  assert(line.endsWith(`"--model" "opus""`), line);
});

Deno.test("windows coding: a multi-line system prompt goes in a file for claude.cmd only", () => {
  const prompt = "You review code.\nBe brief.";
  const cmd = "C:\\npm\\claude.cmd";
  const exe = "C:\\bin\\claude.exe";
  assert(needsPromptFile("windows", cmd, prompt));
  assert(!needsPromptFile("windows", exe, prompt));
  assert(!needsPromptFile("windows", cmd, "one line"));
  assert(!needsPromptFile("darwin", "/bin/claude.cmd", prompt));
  // A long one-line prompt too: cmd.exe stops at 8191 characters for the whole line.
  assert(needsPromptFile("windows", cmd, "x".repeat(2001)));
  assert(!needsPromptFile("windows", exe, "x".repeat(9000)));
  // A batch file cannot start in a UNC folder (cmd.exe would fall back to C:\Windows).
  assertEquals(batchCwdProblem(exe, "\\\\server\\share\\proj"), undefined);
  assertEquals(batchCwdProblem(cmd, "C:\\src\\app"), undefined);
  for (
    const unc of ["\\\\server\\share\\proj", "//wsl.localhost/Ubuntu/home/me"]
  ) {
    const why = batchCwdProblem(cmd, unc);
    assert(
      why?.startsWith("claude.cmd cannot start in the network or WSL folder"),
      why,
    );
  }
  const spec = { cwd: "C:\\src\\app", systemPrompt: prompt };
  // Inline, cmd.exe cannot carry it: refused before anything starts.
  assertThrows(
    () => claudeAgentLaunch(claudeCfg(cmd, { spec }), "windows", get),
    TypeError,
    "line break",
  );
  const l = piped(claudeAgentLaunch(
    claudeCfg(cmd, { spec, systemPromptFile: "C:\\Temp\\qutty-prompt-1.txt" }),
    "windows",
    get,
  ));
  assert(
    l.args[0].includes(
      `"--append-system-prompt-file" "C:\\Temp\\qutty-prompt-1.txt"`,
    ),
  );
  assert(!l.args[0].includes('--append-system-prompt"'));
  // claude.exe takes the prompt as an argument, line breaks and all.
  const direct = piped(
    claudeAgentLaunch(claudeCfg(exe, { spec }), "windows", get),
  );
  const at = direct.args.indexOf("--append-system-prompt");
  assertEquals(direct.args[at + 1], prompt);
});

Deno.test("windows coding: codex.exe and npm's codex.cmd, agy.exe", () => {
  const exe = piped(codexAgentLaunch(
    { codex: "C:\\tools\\codex.exe", env: TILE_ENV },
    "windows",
    get,
  ));
  assertEquals([exe.program, ...exe.args], [
    "C:\\tools\\codex.exe",
    "app-server",
  ]);
  assertEquals(exe.env, TILE_ENV);
  const cmd = piped(codexAgentLaunch(
    { codex: "C:\\npm\\codex.cmd", env: TILE_ENV },
    "windows",
    get,
  ));
  assertEquals(cmd.program, "C:\\Windows\\system32\\cmd.exe");
  assertEquals(cmd.args, [
    `/e:ON /v:OFF /d /c ""C:\\npm\\codex.cmd" "app-server""`,
  ]);
  const agy = piped(acpAgentLaunch(
    { program: "C:\\agy\\agy.exe", args: ["acp", "--sandbox"], env: TILE_ENV },
    "windows",
    get,
  ));
  assertEquals([agy.program, ...agy.args], [
    "C:\\agy\\agy.exe",
    "acp",
    "--sandbox",
  ]);
  assertEquals(agy.rawArguments, false);
});

Deno.test("windows coding: cmd.exe from ComSpec, else System32's", () => {
  assertEquals(cmdExe(get), "C:\\Windows\\system32\\cmd.exe");
  assertEquals(
    cmdExe((n) => ({ SystemRoot: "D:\\Win" } as Record<string, string>)[n]),
    "D:\\Win\\System32\\cmd.exe",
  );
  // A ComSpec that is not cmd.exe is not trusted with batch files.
  assertEquals(
    cmdExe((n) =>
      ({ ComSpec: "C:\\tcc\\tcc.exe", SystemRoot: "C:\\Windows" } as Record<
        string,
        string
      >)[n]
    ),
    "C:\\Windows\\System32\\cmd.exe",
  );
  // `--version` of an npm shim: through cmd.exe too; `%` defused.
  const v = pipedLaunch("C:\\npm\\codex.cmd", ["--version", "%PATH%"], {}, get);
  assertEquals(v.args, [
    `/e:ON /v:OFF /d /c ""C:\\npm\\codex.cmd" "--version" "%%cd:~,%PATH%%cd:~,%""`,
  ]);
});

Deno.test("windows coding: the in-process agents' commands run in Git Bash, else PowerShell", () => {
  assertEquals(
    windowsCommandArgv("ls -la", "C:\\Program Files\\Git\\bin\\bash.exe"),
    {
      program: "C:\\Program Files\\Git\\bin\\bash.exe",
      args: ["-lc", "ls -la"],
    },
  );
  assertEquals(
    windowsCommandArgv(
      "Get-ChildItem",
      "C:\\Program Files\\PowerShell\\7\\pwsh.exe",
    )
      .args,
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", "Get-ChildItem"],
  );
  assertEquals(
    windowsCommandArgv(
      "dir",
      "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    ).args[3],
    "-Command",
  );
});

// ---------------------------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------------------------

Deno.test("windows coding: paths normalized by Windows' rules, POSIX ones as before", () => {
  const cases: [string, string | undefined, string | undefined][] = [
    ["C:\\src\\app\\a.ts", undefined, "C:\\src\\app\\a.ts"],
    ["c:/src/app/./x/../a.ts", undefined, "C:\\src\\app\\a.ts"],
    ["C:\\src\\\\app//a.ts", undefined, "C:\\src\\app\\a.ts"],
    ["src\\a.ts", "C:\\src\\app", "C:\\src\\app\\src\\a.ts"],
    ["src/a.ts", "C:/src/app/", "C:\\src\\app\\src\\a.ts"],
    ["..\\..\\..\\..\\x", "C:\\src\\app", "C:\\x"],
    ["C:\\", undefined, "C:\\"],
    ["\\\\srv\\share\\a\\..\\..\\b", undefined, "\\\\srv\\share\\b"],
    ["\\\\?\\C:\\src\\a.ts", undefined, "C:\\src\\a.ts"],
    ["\\\\?\\UNC\\srv\\share\\a", undefined, "\\\\srv\\share\\a"],
    // Not absolute, and no folder to take them from.
    ["C:a.ts", "C:\\src", undefined],
    ["\\a.ts", "C:\\src", undefined],
    ["a.ts", undefined, undefined],
    // POSIX: unchanged.
    ["/p/q/../r", undefined, "/p/r"],
    ["x\\y", "/p", "/p/x\\y"],
  ];
  for (const [path, cwd, want] of cases) {
    assertEquals(normalizeAgentPath(path, cwd), want, `${path} in ${cwd}`);
  }
  assert(samePath("C:\\Src\\App", "c:/src/app"));
  assert(!samePath("/Src", "/src"));
  assert(isStrictlyUnder("C:\\SRC\\app\\a.ts", "c:\\src"));
  assert(!isStrictlyUnder("C:\\src", "C:\\src"));
  assert(!isStrictlyUnder("D:\\src\\a", "C:\\src"));
  assert(!isStrictlyUnder("C:\\src\\a", "/src"));
  assert(!isStrictlyUnder("C:\\srcx\\a", "C:\\src"));
  assertEquals(parentOf("C:\\a"), "C:\\");
  assertEquals(parentOf("\\\\srv\\share\\a"), "\\\\srv\\share");
  assertEquals(relativeTo("C:\\src\\app\\lib\\a.ts", "c:/SRC/app"), "lib/a.ts");
});

Deno.test("windows coding: strict paths refuse what Windows reads otherwise", () => {
  for (
    const p of [
      "\\\\?\\C:\\src\\app\\..\\..\\Windows\\x",
      "\\\\?\\C:\\src\\app/../x",
      "\\\\.\\C:\\src\\app\\a.ts",
      "C:\\src\\app\\a.ts::$DATA",
      "C:\\src\\app\\a.ts:stream",
      "C:\\src\\app.\\a.ts",
      "C:\\src\\app \\a.ts",
      "C:\\src\\app\\a.ts.",
      "C:\\src\\app\\a?.ts",
      "C:\\src\\app\\a\0.ts",
    ]
  ) {
    assertEquals(normalizeAgentPath(p, undefined, true), undefined, p);
  }
  assertEquals(
    normalizeAgentPath("\\\\?\\C:\\src\\app\\a.ts", undefined, true),
    "C:\\src\\app\\a.ts",
  );
});

const edit = (file_path: string): PermissionRequest => ({
  toolName: "Edit",
  input: { file_path, old_string: "a", new_string: "b" },
});

Deno.test("windows coding: a folder rule on Windows, and paths that must not escape it", () => {
  const cwd = "C:\\Users\\me\\project";
  const rule = alwaysRule(edit("C:\\Users\\me\\project\\src\\a.ts"), cwd);
  assertEquals(rule, { kind: "folder", dir: "C:\\Users\\me\\project\\src" });
  assertEquals(alwaysLabel(rule!, cwd), "Always allow edits in src/");
  assertEquals(ruleText(rule!, cwd), "Edit(src/**)");
  // Inside, however it is written.
  for (
    const p of [
      "C:\\Users\\me\\project\\src\\b.ts",
      "c:/users/ME/project/SRC/deep/c.ts",
      "src\\b.ts",
      "src/x/../b.ts",
      "C:\\Users\\me\\project\\src\\\\b.ts",
      "\\\\?\\C:\\Users\\me\\project\\src\\b.ts",
    ]
  ) assert(ruleMatches(rule!, edit(p), cwd), p);
  // Outside, or read by Windows otherwise: never.
  for (
    const p of [
      "C:\\Users\\me\\project\\src\\..\\secrets.txt",
      "src\\..\\..\\other\\a.ts",
      "C:\\Users\\me\\project\\src/../../.ssh/config",
      "C:\\Users\\me\\project\\srcx\\a.ts",
      "C:\\Users\\me\\project\\src",
      "D:\\Users\\me\\project\\src\\a.ts",
      "\\\\?\\C:\\Users\\me\\project\\src\\..\\..\\x",
      "\\\\?\\C:\\Users\\me\\project\\src/../x",
      "\\\\.\\C:\\Users\\me\\project\\src\\a.ts",
      "\\\\attacker\\share\\project\\src\\a.ts",
      "C:\\Users\\me\\project\\src\\a.ts::$DATA",
      "C:\\Users\\me\\project\\src.\\..\\x",
      "/Users/me/project/src/a.ts",
      "C:src\\a.ts",
      "\\Users\\me\\project\\src\\a.ts",
    ]
  ) assert(!ruleMatches(rule!, edit(p), cwd), p);
  // A path Windows reads otherwise gets no rule at all.
  assertEquals(
    alwaysRule(edit("C:\\Users\\me\\project\\src\\a.ts::$DATA"), cwd),
    undefined,
  );
  assertEquals(normalizePath("\\\\?\\C:\\x\\..\\y"), undefined);
});

Deno.test("windows coding: a file rule matches its file without regard to case or separators", () => {
  const cwd = "C:\\work";
  const rule = alwaysRule(edit("C:\\work\\README.md"), cwd);
  assertEquals(rule, { kind: "file", path: "C:\\work\\README.md" });
  assert(ruleMatches(rule!, edit("c:/WORK/readme.md"), cwd));
  assert(ruleMatches(rule!, edit("README.md"), cwd));
  assert(!ruleMatches(rule!, edit("C:\\work\\README.md.bak"), cwd));
  assert(!ruleMatches(rule!, edit("C:\\work\\README.md."), cwd));
});

Deno.test("windows coding: cmd.exe and PowerShell syntax is never scoped", () => {
  for (
    const c of [
      "npm test ^& calc",
      "npm test %PATH%",
      "echo %USERPROFILE%",
      "npm test (Remove-Item x)",
      "npm test @(Remove-Item x)",
      "git log HEAD^",
    ]
  ) {
    assert(!isPlainCommand(c, "windows"), c);
    assertEquals(
      alwaysRule(
        { toolName: "Bash", input: { command: c } },
        undefined,
        "windows",
      ),
      undefined,
    );
  }
  assert(isPlainCommand("npm test -- --watch", "windows"));
  assert(isPlainCommand("git diff 50%", "windows"));
  const rule = alwaysRule(
    {
      toolName: "Bash",
      input: { command: "npm test" },
    },
    undefined,
    "windows",
  )!;
  assert(
    !ruleMatches(
      rule,
      {
        toolName: "Bash",
        input: { command: "npm test %X%" },
      },
      undefined,
      "windows",
    ),
  );
});

Deno.test("windows coding: the Changes tab and the in-process tools take Windows paths", () => {
  assertEquals(absPath("lib\\a.ts", "C:\\p"), "C:\\p\\lib\\a.ts");
  assert(isInside("C:/P/lib/a.ts", "c:\\p"));
  assert(!isInside("C:\\p\\..\\q\\a.ts", "C:\\p"));
  assertEquals(shortPath("C:\\p\\lib\\a.ts", "C:\\p"), "lib/a.ts");
  assertEquals(resolvePath("C:\\p\\q", "..\\x\\.\\y.ts"), "C:\\p\\x\\y.ts");
  assertEquals(resolvePath("C:\\p", "D:\\abs.ts"), "D:\\abs.ts");
  // POSIX as before.
  assertEquals(resolvePath("/p/q", "../x/./y.ts"), "/p/x/y.ts");
});

Deno.test("windows coding: a mention's file URI from a Windows folder", () => {
  assertEquals(
    fileUri("docs/my notes.md", "C:\\w\\app"),
    "file:///C:/w/app/docs/my%20notes.md",
  );
  assertEquals(
    fileUri("src/a.ts", "\\\\srv\\share\\app"),
    "file://srv/share/app/src/a.ts",
  );
  assertEquals(fileUri("/abs/x.ts", "/w"), "file:///abs/x.ts");
});

// ---------------------------------------------------------------------------------------------
// Claude Code's project folders
// ---------------------------------------------------------------------------------------------

Deno.test("windows coding: Claude Code's slug of a Windows folder", () => {
  assertEquals(claudeProjectSlug("C:\\Users\\me\\app"), "C--Users-me-app");
  assertEquals(claudeProjectSlug("C:/Users/me/my.app"), "C--Users-me-my-app");
  assertEquals(claudeProjectSlug("\\\\srv\\share\\x"), "--srv-share-x");
  assertEquals(claudeProjectSlug("/Users/me/app"), "-Users-me-app");
});

Deno.test("windows coding: a slug past 200 characters is cut and hashed as Claude Code does", () => {
  const long = "C:\\Users\\me\\" +
    Array.from({ length: 30 }, (_, i) => `folder${String(i).padStart(2, "0")}`)
      .join("\\");
  assertEquals(long.length, 281);
  // The hash (Java's String.hashCode, base 36) worked out independently of the code.
  assertEquals(
    claudeProjectSlug(long),
    `${long.replace(/[^A-Za-z0-9]/g, "-").slice(0, 200)}-19zxwg`,
  );
  const short = "/" + "a".repeat(199);
  assertEquals(claudeProjectSlug(short), `-${"a".repeat(199)}`);
});

Deno.test("windows coding: where a folder's past sessions are looked up", () => {
  const config = claudeConfigDir("C:\\Users\\me");
  assertEquals(config, "C:\\Users\\me\\.claude");
  assertEquals(
    claudeProjectDir(config, "C:\\src\\app"),
    "C:\\Users\\me\\.claude\\projects\\C--src-app",
  );
  assertEquals(
    claudeTranscriptPath(
      config,
      "C:\\src\\app",
      "0b8e7c6a-1111-2222-3333-444455556666",
    ),
    "C:\\Users\\me\\.claude\\projects\\C--src-app\\0b8e7c6a-1111-2222-3333-444455556666.jsonl",
  );
  assertEquals(claudeConfigDir("C:\\Users\\me", "D:\\cc"), "D:\\cc");
  assertEquals(
    claudeProjectDir(claudeConfigDir("/Users/me"), "/w/app"),
    "/Users/me/.claude/projects/-w-app",
  );
});

// ---------------------------------------------------------------------------------------------
// Resume lines per shell flavor
// ---------------------------------------------------------------------------------------------

const SID = "0b8e7c6a-1111-2222-3333-444455556666";

Deno.test("windows coding: a resumed agent's folder may be a Windows path", () => {
  assertEquals(
    identityOf({ harness: "claude", session: SID, cwd: "C:\\src\\app" })?.cwd,
    "C:\\src\\app",
  );
  assertEquals(
    identityOf({ harness: "claude", session: SID, cwd: "relative" })?.cwd,
    undefined,
  );
});

Deno.test("windows coding: the resume line per shell flavor", () => {
  const agent = {
    harness: "claude" as const,
    session: SID,
    cwd: "C:\\My Src\\app",
  };
  assertEquals(
    resumeLine(agent, [], undefined, "posix"),
    `cd -- 'C:\\My Src\\app' && claude --resume ${SID}\r`,
  );
  assertEquals(
    resumeLine(agent, [], undefined, "powershell"),
    `Set-Location -LiteralPath 'C:\\My Src\\app'; if ($?) { & claude '--resume' ${SID} }\r`,
  );
  assertEquals(
    resumeLine(agent, [], undefined, "cmd"),
    `cd /d "C:\\My Src\\app" && claude --resume ${SID}\r`,
  );
  // The `+` picker's agent tile: the shell ends with the agent.
  const program = { path: "C:\\Users\\me\\.local\\bin\\claude.exe" };
  assertEquals(
    resumeLine({ ...agent, cwd: undefined }, [], program, "powershell"),
    `& C:\\Users\\me\\.local\\bin\\claude.exe '--resume' ${SID}; exit\r`,
  );
  assertEquals(
    resumeLine({ ...agent, cwd: undefined }, [], program, "cmd"),
    `C:\\Users\\me\\.local\\bin\\claude.exe --resume ${SID} & exit\r`,
  );
});

Deno.test("windows coding: cmd.exe resume lines quote, escape, and refuse `%`", () => {
  const codex = { harness: "codex" as const, session: SID, cwd: "C:\\a&b" };
  const hubArgs = ["-c", 'mcp_servers.qutty.command="C:\\q (x)\\mcp.exe"'];
  // An unquoted `&` is `^`-escaped; the quoted `\"` ends cmd.exe's quoting, so what follows
  // outside it is escaped too.
  assertEquals(
    resumeLine(codex, hubArgs, undefined, "cmd"),
    `cd /d C:\\a^&b && codex -c "mcp_servers.qutty.command=\\"C:\\q ^(x^)\\mcp.exe\\"" resume ${SID}\r`,
  );
  assertEquals(
    resumeLine({ ...codex, cwd: "C:\\100%\\x" }, [], undefined, "cmd"),
    undefined,
  );
  // cmd.exe cannot `cd` into a UNC folder (a share, a WSL distro's files): `pushd` maps a drive.
  assertEquals(
    resumeLine(
      { ...codex, cwd: "\\\\wsl.localhost\\Ubuntu\\home\\me" },
      [],
      undefined,
      "cmd",
    ),
    `pushd \\\\wsl.localhost\\Ubuntu\\home\\me && codex resume ${SID}\r`,
  );
  // A WSL tile resumes with no hub arguments (they are Windows paths); others get them.
  assertEquals(resumeHubArgs("wsl:Ubuntu", () => ["--hub"]), []);
  assertEquals(
    resumeHubArgs("C:\\Windows\\System32\\cmd.exe", () => ["--hub"]),
    [
      "--hub",
    ],
  );
  assertEquals(resumeHubArgs(undefined, () => ["--hub"]), ["--hub"]);
  // PowerShell: single quotes are literal (no `$` expansion), a quote doubled.
  assertEquals(
    resumeLine(
      { ...codex, cwd: "C:\\it's $HOME" },
      [],
      undefined,
      "powershell",
    ),
    `Set-Location -LiteralPath 'C:\\it''s $HOME'; if ($?) { & codex resume ${SID} }\r`,
  );
});

// ---------------------------------------------------------------------------------------------
// The Coding tiles' folders
// ---------------------------------------------------------------------------------------------

Deno.test("windows coding: a Coding tile's folder from what the page names", () => {
  const home = "C:\\Users\\me";
  assertEquals(folderPath("~", home), home);
  assertEquals(folderPath("~/src/app", home), "C:\\Users\\me\\src\\app");
  assertEquals(folderPath("~\\src\\app\\", home), "C:\\Users\\me\\src\\app");
  assertEquals(folderPath("C:/src/app/", home), "C:\\src\\app");
  assertEquals(folderPath("C:\\", home), "C:\\");
  assertEquals(folderPath("C:/", home), "C:\\");
  assertEquals(folderPath("\\\\srv\\share\\x\\", home), "\\\\srv\\share\\x");
  assertEquals(folderPath("src\\app", home), undefined);
  assertEquals(folderPath("C:src", home), undefined);
  // POSIX as before.
  assertEquals(folderPath("~/w/", "/Users/me"), "/Users/me/w");
  assertEquals(folderPath("/", "/Users/me"), "/");
  assertEquals(folderPath("/w//", "/Users/me"), "/w");
});

Deno.test("windows coding: the attention setting's words per OS", () => {
  assertEquals(attentionLabel("mac"), "Bounce the Dock icon");
  assertEquals(attentionLabel("win"), "Flash the taskbar button");
  assertEquals(attentionLabel("other"), "Mark the window as urgent");
});
