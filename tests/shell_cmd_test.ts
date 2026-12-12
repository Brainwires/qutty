// Command Prompt (cmd.exe) shell agent: bundled plugin sync, pure ASCII, install/uninstall of
// cmd-autorun.cmd, winShellArgs /K wiring, cmd/bat fence parsing, danger checks, and REM comments.

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import type { ConfigFs } from "../lib/hub/integration.ts";
import { hubPaths } from "../lib/hub/launch.ts";
import {
  commentOut,
  dangerFlags,
  handleShellRequest,
  parseModelReply,
  ShellConversation,
} from "../lib/hub/shell-agent.ts";
import {
  cmdAutorunLine,
  installShellRc,
  shellAgentPaths,
  shellRcStatus,
  shellUnavailable,
  uninstallShellRc,
} from "../lib/hub/shell-integration.ts";
import { QUTTY_CMD_PLUGIN } from "../lib/hub/shell-scripts.ts";
import { winShellArgs } from "../lib/shells/windows.ts";

const HOME = "C:\\Users\\Jane Doe";
const PATHS = hubPaths(HOME);

function memoryFs(files: Map<string, string>): ConfigFs {
  return {
    read: (p) => Promise.resolve(files.get(p)),
    write: (p, text) => {
      files.set(p, text);
      return Promise.resolve();
    },
    remove: (p) => {
      files.delete(p);
      return Promise.resolve();
    },
    realPath: (p) => Promise.resolve(p),
    mode: () => Promise.resolve(0o644),
  };
}

Deno.test("qutty.cmd: generated constant matches resources/shell/qutty.cmd and is pure ASCII", () => {
  const file = Deno.readTextFileSync(
    new URL("../resources/shell/qutty.cmd", import.meta.url),
  );
  assertEquals(QUTTY_CMD_PLUGIN, file);
  assert(
    [...QUTTY_CMD_PLUGIN].every((c) => c.charCodeAt(0) < 128),
    "ASCII only",
  );
  for (
    const needle of [
      "doskey %QUTTY_AGENT_PREFIX%=call",
      "shell='cmd'",
      "QUTTY_HUB",
      "QUTTY_TILE_TOKEN",
      "WriteConsoleInput",
    ]
  ) {
    assertStringIncludes(QUTTY_CMD_PLUGIN, needle);
  }
});

Deno.test("cmdAutorunLine: uses %USERPROFILE% under home, literal path elsewhere", () => {
  const sp = shellAgentPaths(PATHS);
  assertEquals(
    cmdAutorunLine(sp.cmd, HOME),
    '@if defined QUTTY_HUB if exist "%USERPROFILE%\\.qutty\\shell\\qutty.cmd" call "%USERPROFILE%\\.qutty\\shell\\qutty.cmd" --init',
  );
  assertEquals(
    cmdAutorunLine("D:\\tools\\qutty.cmd", HOME),
    '@if defined QUTTY_HUB if exist "D:\\tools\\qutty.cmd" call "D:\\tools\\qutty.cmd" --init',
  );
});

Deno.test("cmd shell integration: install, idempotence, CRLF, and clean uninstall", async () => {
  assertEquals(shellUnavailable(PATHS, "cmd"), undefined);
  assert(
    shellUnavailable(hubPaths("/Users/jane"), "cmd") !== undefined,
    "POSIX reports cmd as Windows-only",
  );
  const files = new Map<string, string>();
  const fs = memoryFs(files);
  const sp = shellAgentPaths(PATHS);

  await installShellRc(fs, HOME, PATHS, "cmd");
  await installShellRc(fs, HOME, PATHS, "cmd"); // idempotent
  const rows = await shellRcStatus(fs, HOME, PATHS);
  const cmdRow = rows.find((r) => r.target === "cmd")!;
  assertEquals(cmdRow.installed, true);
  assertEquals(cmdRow.unavailable, undefined);
  assertStringIncludes(cmdRow.note ?? "", "AutoRun");

  // CRLF round-trip stays recognized as installed and uninstalls cleanly.
  const text = files.get(sp.cmdAutorun)!;
  files.set(sp.cmdAutorun, text.replaceAll("\n", "\r\n"));
  const crlfRow = (await shellRcStatus(fs, HOME, PATHS)).find((r) =>
    r.target === "cmd"
  )!;
  assertEquals(crlfRow.installed, true);

  await uninstallShellRc(fs, HOME, PATHS, "cmd");
  assertEquals(files.has(sp.cmdAutorun), false);
});

Deno.test("winShellArgs: passes /K call <cmdInit> when cmdInit is provided", () => {
  assertEquals(winShellArgs("C:\\Windows\\System32\\cmd.exe"), []);
  assertEquals(
    winShellArgs("C:\\Windows\\System32\\cmd.exe", {
      cmdInit: "C:\\Users\\Jane Doe\\.qutty\\shell\\cmd-autorun.cmd",
    }),
    ["/K", "call", "C:\\Users\\Jane Doe\\.qutty\\shell\\cmd-autorun.cmd"],
  );
});

Deno.test("cmd shell agent: parses cmd/bat fences, flags destructive cmd ops, and uses REM for blocked commands", async () => {
  const parsed = parseModelReply(
    "Lists the largest files.\n```cmd\nC:\\Users\\me> dir /o-s /b\n```",
  );
  assertEquals(parsed.command, "dir /o-s /b");
  assertEquals(parsed.explanation, "Lists the largest files.");

  const bat = parseModelReply("```bat\ndel /s /q temp\\*\n```");
  assertEquals(bat.command, "del /s /q temp\\*");
  assert(
    dangerFlags(bat.command).some((f) => f.reason.includes("del /s")),
    "flags del /s /q",
  );
  assert(
    dangerFlags("rmdir /s /q build").some((f) => f.reason.includes("rmdir")),
    "flags rmdir /s /q",
  );
  assert(
    dangerFlags("format D:").some((f) => f.reason.includes("format")),
    "flags format",
  );
  assertEquals(commentOut("dir\necho hi", "cmd"), "REM dir\nREM echo hi");

  const reply = await handleShellRequest(
    {
      text: "wipe disk",
      cwd: "C:\\Users\\me",
      shell: "cmd",
      os: "Windows",
      brain: "auto",
      model: "",
      history: [],
    },
    new ShellConversation(),
    {
      inbox: () => [],
      send: () => [],
      brain: () =>
        Promise.resolve({
          label: "fake",
          complete: () => Promise.resolve("Dangerous.\n```cmd\nrm -rf /\n```"),
        }),
    },
  );
  assertEquals(reply.ok, true);
  assertStringIncludes(reply.command, "REM ");
});
