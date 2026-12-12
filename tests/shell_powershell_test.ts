// The shell agent in PowerShell (resources/shell/qutty.ps1, lib/hub/shell-integration.ts): the
// generated script, the `$PROFILE` block (golden text), the consent-gated Install into both
// PowerShells' profiles (a UTF-8 BOM kept, a UTF-16 profile refused), Git Bash's row, the rows
// Windows cannot have, and (Windows only) a real PowerShell in a ConPTY with the module loaded:
// the OSC 133 / OSC 7 marks it emits, the unread notice and a `, ` request against a fake hub.

import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
} from "@std/assert";
import {
  installShellRc,
  powershellProfileLine,
  powershellProfilePaths,
  shellAgentPaths,
  shellRcStatus,
  uninstallShellRc,
} from "../lib/hub/shell-integration.ts";
import { hubPaths } from "../lib/hub/launch.ts";
import { memoryFs } from "../lib/hub-demo.ts";
import {
  QUTTY_AGENT_SCRIPT,
  QUTTY_BASH_PLUGIN,
  QUTTY_POWERSHELL_PLUGIN,
} from "../lib/hub/shell-scripts.ts";
import { gitBash, winShellDeps } from "../desktop/win-shells.ts";
import { dangerFlags, parseModelReply } from "../lib/hub/shell-agent.ts";
import { resolveProgram } from "../desktop/pty.ts";
import { Recorder, withEnv, withHost } from "./pty_helpers.ts";
import { windowsOnly } from "./os_helpers.ts";

const HOME = "C:\\Users\\Jane Doe";
const PATHS = hubPaths(HOME);
const DOCS = "C:\\Users\\Jane Doe\\OneDrive\\Documents";
const PROFILES = powershellProfilePaths(DOCS, true);

/** The exact block Install adds to a `$PROFILE` (ASCII: Windows PowerShell reads ANSI). */
const PS_BLOCK =
  "# >>> qutty shell agent (Settings > Agent integration; Uninstall removes this block) >>>\n" +
  'if (($env:QUTTY_SOCK -or $env:QUTTY_HUB) -and (Test-Path -LiteralPath "$env:USERPROFILE\\.qutty\\shell\\qutty.ps1")) { . "$env:USERPROFILE\\.qutty\\shell\\qutty.ps1" }\n' +
  "# <<< qutty shell agent <<<\n";

Deno.test("qutty.ps1: generated from resources, ASCII only, the marks it emits", () => {
  assertEquals(
    QUTTY_POWERSHELL_PLUGIN,
    Deno.readTextFileSync(
      new URL("../resources/shell/qutty.ps1", import.meta.url),
    ),
  );
  // deno-lint-ignore no-control-regex
  assert(/^[\x00-\x7f]*$/.test(QUTTY_POWERSHELL_PLUGIN), "ASCII only");
  for (
    const s of [
      // The OSC 133 marks and OSC 7, as the terminal parses them (lib/shell-marks.ts, osc7.ts).
      "']133;' + $Mark + [char]7",
      "(__QuttyMark 'A')",
      "(__QuttyMark 'B')",
      "'C;cmdline_url=' + (__QuttyUrl $q.Cmd)",
      "'D;' + $exit + ';cmdline_url=' + (__QuttyUrl $line) + ';duration=' + $took",
      "']7;file://' + $env:COMPUTERNAME + $path",
      // The hub's protocol (as qutty-agent speaks it).
      '$token + "`n" + $Line + "`n"',
      `'{"qutty":"unread"}'`,
      `'{"qutty":"agent-cancel","id":"'`,
      "shell = 'powershell'",
      // Off outside a Qutty tile, and when asked.
      "if (-not ($env:QUTTY_SOCK -or $env:QUTTY_HUB)) { return }",
      "$env:QUTTY_SHELL_MARKS -eq 'off'",
    ]
  ) assertStringIncludes(QUTTY_POWERSHELL_PLUGIN, s);
});

Deno.test("powershellProfileLine: from $env:USERPROFILE under the home (ASCII), literal elsewhere", () => {
  const sp = shellAgentPaths(PATHS);
  assertEquals(sp.powershell, "C:\\Users\\Jane Doe\\.qutty\\shell\\qutty.ps1");
  assertEquals(
    powershellProfileLine(sp.powershell, HOME),
    PS_BLOCK.split("\n")[1],
  );
  assertEquals(
    powershellProfileLine("D:\\Qutty's\\qutty.ps1", HOME),
    "if (($env:QUTTY_SOCK -or $env:QUTTY_HUB) -and (Test-Path -LiteralPath 'D:\\Qutty''s\\qutty.ps1')) { . 'D:\\Qutty''s\\qutty.ps1' }",
  );
  // A user name outside ASCII still gives an ASCII line.
  const josé = hubPaths("C:\\Users\\José");
  assert(
    // deno-lint-ignore no-control-regex
    /^[\x00-\x7f]*$/.test(
      powershellProfileLine(
        shellAgentPaths(josé).powershell,
        "C:\\Users\\José",
      ),
    ),
  );
  assertEquals(PROFILES, [
    `${DOCS}\\WindowsPowerShell\\Microsoft.PowerShell_profile.ps1`,
    `${DOCS}\\PowerShell\\Microsoft.PowerShell_profile.ps1`,
  ]);
  assertEquals(powershellProfilePaths(DOCS, false).length, 1);
});

Deno.test("Windows shell rows: Git Bash, PowerShell and Command Prompt installable, zsh says why", async () => {
  const files = new Map<string, string>();
  const fs = memoryFs(files);
  const rows = await shellRcStatus(fs, HOME, PATHS, {
    powershellProfiles: PROFILES,
  });
  assertEquals(files.size, 0, "reading the rows writes nothing");
  const by = Object.fromEntries(rows.map((r) => [r.target, r]));
  assertEquals(rows.map((r) => r.target), ["zsh", "bash", "powershell", "cmd"]);
  assertStringIncludes(by.zsh.unavailable ?? "", "zsh is not a Windows shell");
  assertEquals(by.cmd.unavailable, undefined);
  assertEquals(by.cmd.label, "Shell agent (Command Prompt)");
  assertEquals(by.cmd.installed, false);
  assertEquals(by.cmd.changes.length, 1);
  assertEquals(by.bash.label, "Shell agent (Git Bash)");
  assertEquals(by.bash.changes, [{
    path: "~/.bashrc",
    adds:
      "# >>> qutty shell agent (Settings → Agent integration; Uninstall removes this block) >>>\n" +
      `if [ -n "\${QUTTY_SOCK-}\${QUTTY_HUB-}" ] && [ -r 'C:/Users/Jane Doe/.qutty/shell/qutty.bash' ]; then . 'C:/Users/Jane Doe/.qutty/shell/qutty.bash'; fi\n` +
      "# <<< qutty shell agent <<<\n",
  }]);
  assertEquals(by.powershell.label, "Shell agent (PowerShell)");
  assertEquals(by.powershell.installed, false);
  assertStringIncludes(by.powershell.note ?? "", "RemoteSigned");
  assertEquals(by.powershell.changes, [
    {
      path:
        "~/OneDrive/Documents/WindowsPowerShell/Microsoft.PowerShell_profile.ps1",
      adds: PS_BLOCK,
    },
    {
      path: "~/OneDrive/Documents/PowerShell/Microsoft.PowerShell_profile.ps1",
      adds: PS_BLOCK,
    },
  ]);
});

Deno.test("PowerShell Install: both profiles, after the user's own lines; a BOM kept; Uninstall gives the bytes back", async () => {
  const own51 = "\uFEFFSet-PSReadLineOption -EditMode Emacs\r\n# héllo";
  const files = new Map([[PROFILES[0], own51]]);
  const fs = memoryFs(files);
  const opts = { powershellProfiles: PROFILES };
  await installShellRc(fs, HOME, PATHS, "powershell", opts);
  await installShellRc(fs, HOME, PATHS, "powershell", opts); // idempotent
  assertEquals(files.get(PROFILES[0]), `${own51}\n\n${PS_BLOCK}`);
  assertEquals(files.get(PROFILES[1]), PS_BLOCK);
  assertEquals(files.get(`${PROFILES[0]}.qutty-backup`), own51);
  const [, , ps] = await shellRcStatus(fs, HOME, PATHS, opts);
  assertEquals(ps.installed, true);
  await uninstallShellRc(fs, HOME, PATHS, "powershell", opts);
  assertEquals(files.get(PROFILES[0]), own51);
  assertEquals(
    files.has(PROFILES[1]),
    false,
    "the profile Install created is removed",
  );

  // A profile that starts with the block (after a BOM) is found too: one of two is a partial
  // install, and Uninstall takes it out, BOM kept.
  files.set(PROFILES[1], `\uFEFF${PS_BLOCK}`);
  const partial = (await shellRcStatus(fs, HOME, PATHS, opts))[2];
  assertEquals(partial.installed, false);
  assertEquals(partial.note, "Partly installed: Install completes it.");
  await uninstallShellRc(fs, HOME, PATHS, "powershell", opts);
  assertEquals(files.get(PROFILES[1]), "\uFEFF");
});

Deno.test("PowerShell Install: a profile turned to CRLF still has its block: installed, refreshed once, removed", async () => {
  const own = "Set-Alias ll Get-ChildItem\r\n";
  const crlf = `${own}\r\n${PS_BLOCK.replaceAll("\n", "\r\n")}# mine after\r\n`;
  const files = new Map([[PROFILES[0], crlf], [PROFILES[1], crlf]]);
  const fs = memoryFs(files);
  const opts = { powershellProfiles: PROFILES };
  const [, , ps] = await shellRcStatus(fs, HOME, PATHS, opts);
  assertEquals(ps.installed, true, "found with CRLF line ends");
  // Install refreshes it in place: one block, not a second one appended.
  await installShellRc(fs, HOME, PATHS, "powershell", opts);
  const text = files.get(PROFILES[0])!;
  assertEquals(text.split("# >>> qutty shell agent").length, 2, text);
  assertStringIncludes(text, "# mine after\r\n");
  // Uninstall takes it out and leaves the user's lines.
  await uninstallShellRc(fs, HOME, PATHS, "powershell", opts);
  assertEquals(files.get(PROFILES[0])!.includes("qutty shell agent"), false);
  assertStringIncludes(files.get(PROFILES[0])!, "Set-Alias ll Get-ChildItem");
  assertStringIncludes(files.get(PROFILES[0])!, "# mine after");
});

Deno.test("PowerShell Install: a UTF-16 profile is refused, not rewritten", async () => {
  // Windows PowerShell's `Out-File` writes UTF-16 LE; read as UTF-8 it has NULs.
  const utf16 = "\uFFFD\uFFFDS\0e\0t\0";
  const files = new Map([[PROFILES[0], utf16]]);
  const fs = memoryFs(files);
  await assertRejects(
    () =>
      installShellRc(fs, HOME, PATHS, "powershell", {
        powershellProfiles: PROFILES,
      }),
    Error,
    "not UTF-8 text",
  );
  assertEquals(files.get(PROFILES[0]), utf16);
});

Deno.test("the hub reads a PowerShell answer and warns on Remove-Item -Recurse", () => {
  assertEquals(
    parseModelReply(
      "Lists them.\n```powershell\nGet-ChildItem | Sort-Object Length\n```",
    )
      .command,
    "Get-ChildItem | Sort-Object Length",
  );
  assertEquals(
    dangerFlags("Remove-Item -Path .\\build -Recurse -Force").map((f) =>
      f.level
    ),
    ["warn"],
  );
  assertEquals(dangerFlags("Get-ChildItem -Recurse"), []);
});

// ---------------------------------------------------------------------------------------------
// A real PowerShell (Windows)
// ---------------------------------------------------------------------------------------------

/** A fake hub on 127.0.0.1: `unread` → 1; an agent request → an explanation and a command. */
function fakeHub() {
  const listener = Deno.listen({ hostname: "127.0.0.1", port: 0 });
  const requests: Record<string, unknown>[] = [];
  const tokens: string[] = [];
  const cancels: string[] = [];
  const serve = async (conn: Deno.Conn) => {
    const dec = new TextDecoder();
    let text = "";
    const buf = new Uint8Array(4096);
    while (text.split("\n").length < 3) {
      const n = await conn.read(buf).catch(() => null);
      if (n === null) break;
      text += dec.decode(buf.subarray(0, n));
    }
    const [token, line] = text.split("\n");
    tokens.push(token);
    const req = JSON.parse(line ?? "null");
    if (req?.qutty === "agent-cancel") cancels.push(req.id);
    // `, slow`: the model thinks for a long time (until the connection is dropped).
    if (req?.qutty === "agent" && req.text === "slow") {
      requests.push(req);
      await new Promise((r) => setTimeout(r, 30_000));
      conn.close();
      return;
    }
    const reply = req?.qutty === "unread"
      ? "1\n"
      : req?.qutty === "agent"
      ? (requests.push(req),
        req.shell === "powershell"
          ? "explain Here it is: a proposal\ncommand Write-Output ('qp-' + 6*7)\nend\n"
          : "explain Here it is: a proposal\ncommand echo qp-$((6*7))\nend\n")
      : "";
    await conn.write(new TextEncoder().encode(reply)).catch(() => {});
    conn.close();
  };
  void (async () => {
    for await (const conn of listener) void serve(conn);
  })().catch(() => {});
  const port = (listener.addr as Deno.NetAddr).port;
  return { port, requests, tokens, cancels, close: () => listener.close() };
}

const TMP = Deno.env.get("TEMP") ?? "C:\\Windows\\Temp";
const SLOW = 60_000;

/** Wait until `ok()` holds (at most {@linkcode SLOW}). */
async function until(ok: () => boolean, what: string) {
  const deadline = Date.now() + SLOW;
  while (!ok()) {
    if (Date.now() > deadline) throw new Error(`no ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

/** Wait until the text after `from` contains `needle`. */
async function waitAfter(
  rec: Recorder,
  id: string,
  from: number,
  needle: string,
) {
  await rec.waitFor(id, needle, SLOW, from);
}

Deno.test({
  name:
    "PowerShell (Windows, ConPTY): qutty.ps1 emits OSC 133 A/B/C/D and OSC 7, the unread notice, and a `, ` request lands in the buffer",
  ignore: windowsOnly,
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const shells = [
      await resolveProgram("pwsh"),
      await resolveProgram("powershell"),
    ].filter((s): s is string => s !== undefined);
    assert(shells.length > 0, "Windows PowerShell is part of Windows");
    const dir = await Deno.makeTempDir({ prefix: "qutty-ps1-" });
    const plugin = `${dir}\\qutty.ps1`;
    Deno.writeTextFileSync(plugin, QUTTY_POWERSHELL_PLUGIN);
    const hub = fakeHub();
    try {
      for (const shell of shells) {
        console.log(`--- ${shell}`);
        await withEnv({
          QUTTY_HUB: `127.0.0.1:${hub.port}`,
          QUTTY_TILE_TOKEN: "tok-ps",
          QUTTY_SOCK: undefined,
          QUTTY_AGENT_NOTIFY_EVERY: "0",
          QUTTY_SHELL_MARKS: undefined,
        }, async () => {
          await withHost(async (host, rec) => {
            const t = await host.spawn({
              cols: 140,
              rows: 40,
              cwd: TMP,
              shell,
            });
            await rec.waitReady(t.id, SLOW);
            await host.write(
              t.id,
              `Set-ExecutionPolicy -Scope Process Bypass -Force; . '${plugin}'\r`,
            );
            // The next prompt is the module's: A, the prompt, B; the folder; one new message.
            await rec.waitFor(t.id, "]133;B", SLOW);
            await rec.waitFor(t.id, "]7;file://", SLOW);
            await rec.waitFor(t.id, "1 new message - , inbox", SLOW);
            assertStringIncludes(rec.text(t.id), "]133;A");

            // A command: C with its line, then D with its exit status, line and duration.
            let from = rec.text(t.id).length;
            await host.write(t.id, "cmd /c exit 3\r");
            await waitAfter(
              rec,
              t.id,
              from,
              "]133;C;cmdline_url=cmd /c exit 3",
            );
            await waitAfter(
              rec,
              t.id,
              from,
              "]133;D;3;cmdline_url=cmd /c exit 3;duration=",
            );
            // A cmdlet that fails after that: exit 1 (not the stale 3); `;` is escaped.
            from = rec.text(t.id).length;
            await host.write(t.id, "Write-Output a; Get-Item C:\\qutty-nope\r");
            await waitAfter(
              rec,
              t.id,
              from,
              "]133;D;1;cmdline_url=Write-Output a%3B Get-Item C:\\qutty-nope;duration=",
            );

            // A request: the explanation prints, the prompt comes back with the proposal.
            from = rec.text(t.id).length;
            const asked = hub.requests.length;
            await host.write(t.id, ", say hi\r");
            await waitAfter(rec, t.id, from, "Here it is: a proposal");
            from = rec.text(t.id).indexOf("Here it is: a proposal", from);
            await waitAfter(rec, t.id, from, "]133;B");
            await new Promise((r) => setTimeout(r, 1000));
            // The proposal is in the buffer: Enter runs it.
            from = rec.text(t.id).length;
            await host.write(t.id, "\r");
            await waitAfter(rec, t.id, from, "qp-42");
            await waitAfter(
              rec,
              t.id,
              from,
              "]133;D;0;cmdline_url=Write-Output ('qp-' + 6*7)",
            );

            assertEquals(hub.requests.length, asked + 1);
            const req = hub.requests[asked] as {
              text: string;
              shell: string;
              os: string;
              cwd: string;
              history: { exit: number; cmd: string }[];
            };
            assertEquals(req.text, "say hi");
            assertEquals(req.shell, "powershell");
            assertEquals(req.os, "Windows");
            // PowerShell reports the long name of a folder given as 8.3 (`RUNNER~1`).
            assertEquals(
              req.cwd.toLowerCase(),
              Deno.realPathSync(TMP).replace(/^\\\\\?\\/, "").toLowerCase(),
            );
            assertEquals(req.history.map((h) => [h.exit, h.cmd]), [
              [3, "cmd /c exit 3"],
              [1, "Write-Output a; Get-Item C:\\qutty-nope"],
            ]);
            assert(hub.tokens.every((tok) => tok === "tok-ps"));

            // Ctrl+C while the model thinks (ETX through the ConPTY, as a key press is): the
            // request is cancelled at the hub and the prompt comes back at once.
            from = rec.text(t.id).length;
            const slow = hub.requests.length;
            await host.write(t.id, ", slow\r");
            await waitAfter(rec, t.id, from, "qutty: thinking");
            await until(() => hub.requests.length > slow, "the slow request");
            const started = Date.now();
            await host.write(t.id, "\x03");
            await waitAfter(rec, t.id, from, "qutty: cancelled");
            assert(Date.now() - started < 15_000, "cancelled, not timed out");
            const id = (hub.requests[slow] as { id: string }).id;
            await until(
              () => hub.cancels.includes(id),
              "agent-cancel at the hub",
            );
            from = rec.text(t.id).indexOf("qutty: cancelled", from);
            await waitAfter(rec, t.id, from, "]133;B");

            await host.write(t.id, "exit 0\r");
            await rec.waitExit(t.id, SLOW);
          });
        });
      }
    } finally {
      hub.close();
      await Deno.remove(dir, { recursive: true }).catch(() => {});
    }
  },
});

// Git Bash (checklist item 18): the bash plugin and qutty-agent as Install puts them in a Windows
// home, in a real Git Bash in a ConPTY, reaching the hub over bash's /dev/tcp with the token. A
// `, ` request prints the explanation and leaves the proposal in the line; Enter runs it.
Deno.test({
  name:
    "Git Bash (Windows, ConPTY): qutty.bash and qutty-agent over /dev/tcp: a `, ` request lands in the line",
  ignore: windowsOnly,
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const bash = await gitBash(winShellDeps(resolveProgram));
    if (!bash) {
      console.log("no Git Bash on this machine: skipped");
      return;
    }
    const dir = await Deno.makeTempDir({ prefix: "qutty-gitbash-" });
    const slash = (p: string) => p.replaceAll("\\", "/");
    Deno.mkdirSync(`${dir}\\shell`);
    Deno.mkdirSync(`${dir}\\bin`);
    Deno.writeTextFileSync(`${dir}\\shell\\qutty.bash`, QUTTY_BASH_PLUGIN);
    Deno.writeTextFileSync(`${dir}\\bin\\qutty-agent`, QUTTY_AGENT_SCRIPT);
    const hub = fakeHub();
    try {
      await withEnv({
        QUTTY_HUB: `127.0.0.1:${hub.port}`,
        QUTTY_TILE_TOKEN: "tok-bash",
        QUTTY_SOCK: undefined,
        QUTTY_AGENT_NOTIFY_EVERY: "off",
        QUTTY_AGENT_BIN: undefined,
      }, async () => {
        await withHost(async (host, rec) => {
          const t = await host.spawn({
            cols: 140,
            rows: 40,
            cwd: TMP,
            shell: bash,
          });
          await rec.waitReady(t.id, SLOW);
          await host.write(t.id, `source '${slash(dir)}/shell/qutty.bash'\r`);
          await new Promise((r) => setTimeout(r, 1000));
          let from = rec.text(t.id).length;
          const asked = hub.requests.length;
          await host.write(t.id, ", say hi\r");
          await waitAfter(rec, t.id, from, "Here it is: a proposal");
          await until(() => hub.requests.length > asked, "the request");
          await new Promise((r) => setTimeout(r, 1000));
          from = rec.text(t.id).length;
          await host.write(t.id, "\r");
          await waitAfter(rec, t.id, from, "qp-42");
          const req = hub.requests[asked] as { text: string; shell: string };
          assertEquals(req.text, "say hi");
          assertEquals(req.shell, "bash");
          assert(hub.tokens.includes("tok-bash"));
          await host.write(t.id, "exit 0\r");
          await rec.waitExit(t.id, SLOW);
        });
      });
    } finally {
      hub.close();
      await Deno.remove(dir, { recursive: true }).catch(() => {});
    }
  },
});
