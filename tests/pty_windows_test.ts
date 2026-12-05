// The PTY backend on Windows, for real (Windows only; the POSIX twins are tests/pty_test.ts,
// pty_lifecycle_test.ts and launchables_test.ts): ConPTY terminals through the runtime's
// `Deno.openPty` with cmd.exe and PowerShell, programs found through `PATHEXT`, a batch file's
// arguments (BatBadBut), kills without signals, the default shell and the picker's list on this
// machine, and the registry and file-removal FFI.
//
// The sanitizers are off: a terminal's read loop lasts until the shell's exit is seen, and the
// FFI libraries live for the process. Run: deno task test

import { assert, assertEquals, assertMatch, assertRejects } from "@std/assert";
import ext, { PtyHost, resolveProgram } from "../desktop/pty.ts";
import { regString, regSubkeys } from "../desktop/os/registry-win32.ts";
import { removeFile } from "../desktop/os/remove.ts";
import { homeDir } from "../desktop/os/env.ts";
import {
  computeLine,
  joinLines,
  printVarLine,
  setVarLine,
  shellFlavor,
  sleepLine,
  wslDistroOf,
} from "../lib/shells/windows.ts";
import { Recorder, withEnv, withHost } from "./pty_helpers.ts";
import { windowsOnly } from "./os_helpers.ts";

const opts = {
  ignore: windowsOnly,
  sanitizeOps: false,
  sanitizeResources: false,
};

const CMD = Deno.env.get("ComSpec") ?? "C:\\Windows\\System32\\cmd.exe";
const TMP = Deno.env.get("TEMP") ?? "C:\\Windows\\Temp";
/** A shell's start can be slow on a busy runner (PowerShell loads .NET). */
const SLOW = 60_000;

Deno.test(
  "PtyHost (Windows): cmd.exe: spawn, environment, a computed answer, info, exit code",
  opts,
  async () => {
    await withHost(async (host, rec) => {
      const t = await host.spawn({ cols: 120, rows: 30, cwd: TMP, shell: CMD });
      assertMatch(t.id, /^pty-\d+$/);
      assert(t.pid > 0);
      assertEquals(t.shell, CMD);
      assertEquals(t.cwd, TMP);
      await rec.waitReady(t.id, SLOW);

      // The answer, not the echo of the line typed, proves the shell ran it.
      await host.write(t.id, `${computeLine("cmd", "hi-", 6, 7)}\r`);
      await rec.waitFor(t.id, "hi-42", SLOW);
      // TERM and COLORTERM are set as everywhere; `%VAR%` in the typed line is not the value.
      await host.write(
        t.id,
        "echo T=%TERM% C=%COLORTERM% P=%TERM_PROGRAM%\r",
      );
      await rec.waitFor(t.id, "T=xterm-256color C=truecolor P=qutty");
      // No POSIX locale is made up on Windows.
      if (Deno.env.get("LANG") === undefined) {
        await host.write(
          t.id,
          "if defined LANG (echo LANG-IS-SET) else (echo LANG-NOT-%OS%)\r",
        );
        await rec.waitFor(t.id, "LANG-NOT-Windows_NT");
      }
      // A variable set in the shell stays (what the persist self-test types).
      await host.write(t.id, `${setVarLine("cmd", "QV", "tok1")}\r`);
      await host.write(
        t.id,
        `${
          joinLines(
            "cmd",
            sleepLine("cmd", 1),
            printVarLine("cmd", "QP", "QV"),
          )
        }\r`,
      );
      await rec.waitFor(t.id, "QP<tok1>");

      const info = await host.info(t.id);
      assertEquals(info.id, t.id);
      assertEquals(info.pid, t.pid);
      console.log(`cmd.exe info: ${JSON.stringify(info)}`);
      assert(
        info.process !== "" && !/[\\/]|\.exe$/i.test(info.process),
        info.process,
      );
      const fg = await host.foreground(t.id);
      console.log(`cmd.exe foreground: ${JSON.stringify(fg)}`);
      if (fg) assert(!/[\\/]|\.exe$/i.test(fg.name), fg.name);

      // seq increases by one per event.
      rec.data.get(t.id)!.forEach((d, i) => assertEquals(d.seq, i + 1));

      await host.write(t.id, "exit 7\r");
      assertEquals(await rec.waitExit(t.id), {
        id: t.id,
        exitCode: 7,
        signal: null,
      });
      assertEquals(host.size, 0);
      await assertRejects(
        () => host.write(t.id, "x"),
        Error,
        "no such terminal",
      );
    });
  },
);

Deno.test(
  "PtyHost (Windows): PowerShell: -NoLogo, a computed answer, resize, exit code",
  opts,
  async () => {
    const shells = [
      await resolveProgram("pwsh"),
      await resolveProgram("powershell"),
    ].filter((s): s is string => s !== undefined);
    assert(shells.length > 0, "Windows PowerShell is part of Windows");
    for (const shell of shells) {
      await withHost(async (host, rec) => {
        const t = await host.spawn({ cols: 120, rows: 30, cwd: TMP, shell });
        assertEquals(t.shell, shell);
        await rec.waitReady(t.id, SLOW);
        await host.write(
          t.id,
          `${computeLine("powershell", "ps-", 6, 7)}\r`,
        );
        await rec.waitFor(t.id, "ps-42", SLOW);
        // -NoLogo: no banner before the first prompt.
        assert(!rec.text(t.id).includes("Copyright"), rec.text(t.id));
        await host.write(t.id, `${setVarLine("powershell", "QV", "tok2")}\r`);
        await host.write(t.id, `${printVarLine("powershell", "QP", "QV")}\r`);
        await rec.waitFor(t.id, "QP<tok2>", SLOW);

        // The pseudoconsole takes the new size (asked until the shell has seen it).
        host.resize(t.id, 100, 31);
        let width = false;
        for (let i = 0; i < 40 && !width; i++) {
          await host.write(
            t.id,
            'echo "W=$($Host.UI.RawUI.WindowSize.Width)x"\r',
          );
          await new Promise((r) => setTimeout(r, 500));
          width = rec.text(t.id).includes("W=100x");
        }
        assert(width, `no resize seen: ${rec.text(t.id).slice(-400)}`);

        await host.write(t.id, "exit 5\r");
        assertEquals(await rec.waitExit(t.id, SLOW), {
          id: t.id,
          exitCode: 5,
          signal: null,
        });
      });
    }
  },
);

Deno.test(
  "PtyHost (Windows): a program by name through PATHEXT, on a useless PATH; paths and refusals",
  opts,
  async () => {
    await withHost(async (host, rec) => {
      // A bare name is found in the system folders even when PATH has nothing.
      let t!: Awaited<ReturnType<PtyHost["spawn"]>>;
      await withEnv({ PATH: "C:\\qutty-nonexistent" }, async () => {
        t = await host.spawn({
          cols: 120,
          rows: 30,
          cwd: TMP,
          program: "cmd",
          args: ["/d", "/c", "echo PROG-%OS%& exit 3"],
        });
        assertMatch((await resolveProgram("cmd"))!, /\\cmd\.exe$/i);
        assertMatch((await resolveProgram("CMD.EXE"))!, /\\cmd\.exe$/i);
        assertEquals(await resolveProgram("qutty-no-such-program"), undefined);
      });
      assertMatch(t.shell, /\\cmd\.exe$/i);
      const e = await rec.waitExit(t.id, SLOW);
      assert(rec.text(t.id).includes("PROG-Windows_NT"), rec.text(t.id));
      assertEquals(e, { id: t.id, exitCode: 3, signal: null });

      // An absolute path, either slash (it is started with `\`).
      const abs = await host.spawn({
        cols: 80,
        rows: 24,
        program: CMD.replaceAll("\\", "/"),
        args: ["/d", "/c", "exit 0"],
      });
      assertEquals(abs.shell, CMD);
      assertEquals((await rec.waitExit(abs.id, SLOW)).exitCode, 0);

      for (
        const program of [
          "qutty-no-such-program",
          // A relative path (nothing says what it is relative to), a drive-relative one.
          "System32\\cmd",
          "C:cmd.exe",
          // A file that is no program (not one of PATHEXT's extensions), and a folder.
          "C:\\Windows\\win.ini",
          "C:\\Windows",
        ]
      ) {
        await assertRejects(
          () => host.spawn({ cols: 80, rows: 24, program }),
          Error,
          "program not found",
          program,
        );
      }
    });
  },
);

Deno.test(
  "PtyHost (Windows): a batch file's arguments reach it as text (no second command, no %VAR%)",
  opts,
  async () => {
    const dir = await Deno.makeTempDir({ prefix: "qutty-bat-" });
    try {
      // What an npm shim is to the OS: a .cmd, found by its bare name through PATHEXT.
      await Deno.writeTextFile(
        `${dir}\\qutty-bat.cmd`,
        [
          "@echo off",
          "setlocal DisableDelayedExpansion",
          'set "A1=%~1"',
          'set "A2=%~2"',
          'set "A3=%~3"',
          "setlocal EnableDelayedExpansion",
          "echo ARG1=[!A1!]",
          "echo ARG2=[!A2!]",
          "echo ARG3=[!A3!]",
          "exit /b 7",
          "",
        ].join("\r\n"),
      );
      await withHost(async (host, rec) => {
        let t!: Awaited<ReturnType<PtyHost["spawn"]>>;
        await withEnv({ PATH: dir }, async () => {
          t = await host.spawn({
            cols: 200,
            rows: 30,
            cwd: dir,
            program: "qutty-bat",
            // The C runtime's quoting alone would run `echo PWNED` and expand %OS%.
            args: ["a&echo PWNED", "%OS%", "has space"],
          });
        });
        assertEquals(
          t.shell.toLowerCase(),
          `${dir}\\qutty-bat.cmd`.toLowerCase(),
        );
        const e = await rec.waitExit(t.id, SLOW);
        const text = rec.text(t.id);
        assert(text.includes("ARG1=[a&echo PWNED]"), text);
        assert(text.includes("ARG2=[%OS%]"), text);
        assert(text.includes("ARG3=[has space]"), text);
        assertEquals(e.exitCode, 7);
        assertEquals(e.signal, null);

        // A line break cannot be escaped for cmd.exe: refused before anything starts.
        await assertRejects(
          () =>
            host.spawn({
              cols: 80,
              rows: 24,
              program: `${dir}\\qutty-bat.cmd`,
              args: ["a\r\necho PWNED"],
            }),
          Error,
          "could not start the program",
        );
      });
    } finally {
      await Deno.remove(dir, { recursive: true });
    }
  },
);

Deno.test(
  "PtyHost (Windows): kill ends the terminal at once, with no signal and nothing to escalate",
  opts,
  async () => {
    const rec = new Recorder();
    const host = new PtyHost(rec.emit);
    try {
      // No cwd: the home folder; a missing one falls back to it too.
      const t = await host.spawn({ cols: 80, rows: 24, shell: CMD });
      assertEquals(t.cwd, homeDir());
      const lost = await host.spawn({
        cols: 80,
        rows: 24,
        shell: CMD,
        cwd: "C:\\qutty-no-such-folder",
      });
      assertEquals(lost.cwd, homeDir());
      await rec.waitReady(t.id, SLOW);
      await rec.waitReady(lost.id, SLOW);
      // A child the shell waits on: the kill takes the tree.
      await host.write(t.id, "ping -n 120 127.0.0.1\r");
      await new Promise((r) => setTimeout(r, 1000));
      assert(host.isRunning(t.id));
      const before = Date.now();
      host.kill(t.id);
      host.kill(t.id); // silently ignored or repeated: never an error
      const e = await rec.waitExit(t.id, SLOW);
      assertEquals(e.signal, null);
      // Well inside the 3 s after which macOS and Linux escalate to SIGKILL.
      assert(Date.now() - before < 2500, `took ${Date.now() - before} ms`);
      assertEquals(host.isRunning(t.id), false);
      host.kill(t.id);

      // The teardown at exit ends what is left, synchronously.
      assert(host.isRunning(lost.id));
      host.killAllNow();
      assertEquals(host.size, 0);
    } finally {
      await host.dispose();
    }
  },
);

Deno.test(
  "PtyHost (Windows): with no shell named, the default shell starts and answers",
  opts,
  async () => {
    await withHost(async (host, rec) => {
      const t = await host.spawn({ cols: 120, rows: 30, cwd: TMP });
      console.log(`default shell: ${t.shell}`);
      assert(t.shell !== "");
      if (wslDistroOf(t.shell) === undefined) {
        assert((await Deno.stat(t.shell)).isFile, t.shell);
      }
      await rec.waitReady(t.id, SLOW);
      await host.write(
        t.id,
        `${computeLine(shellFlavor(t.shell), "QUTTY_PTY_", 6, 7)}\r`,
      );
      await rec.waitFor(t.id, "QUTTY_PTY_42", SLOW);
    });
  },
);

Deno.test(
  "launchables (Windows): this machine's shells, one default first, each one a file",
  opts,
  async () => {
    const found = await ext.methods.launchables.handler();
    console.log(`shells: ${JSON.stringify(found.shells)}`);
    assert(found.shells.length >= 2, "at least Windows PowerShell and cmd.exe");
    assertEquals(found.shells.filter((s) => s.isDefault).length, 1);
    assert(found.shells[0].isDefault, "the default comes first");
    const seen = new Set<string>();
    for (const s of found.shells) {
      assert(s.label !== "", s.path);
      const key = s.path.toLowerCase();
      assert(!seen.has(key), `${s.path} is listed twice`);
      seen.add(key);
      if (wslDistroOf(s.path) === undefined) {
        assert((await Deno.stat(s.path)).isFile, s.path);
      }
    }
    assert(seen.has(CMD.toLowerCase()), "cmd.exe (%ComSpec%) is offered");
    assert(
      found.shells.some((s) => /\\powershell\.exe$/i.test(s.path)),
      "Windows PowerShell is offered",
    );
    for (const a of found.agents) assertMatch(a.path, /^[A-Za-z]:[\\/]/);
  },
);

Deno.test(
  "registry (Windows): a string value and a key's subkeys over advapi32",
  {
    ignore: windowsOnly,
    sanitizeResources: false,
  },
  () => {
    const current = "SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion";
    assertMatch(regString("HKLM", current, "CurrentBuild") ?? "", /^\d+$/);
    assert((regString("HKLM", current, "ProductName") ?? "").length > 0);
    assertEquals(regString("HKLM", current, "QuttyNoSuchValue"), undefined);
    assertEquals(regString("HKLM", "SOFTWARE\\QuttyNoSuchKey", "x"), undefined);
    // Not a string (a DWORD): not handed out as one.
    assertEquals(
      regString("HKLM", current, "CurrentMajorVersionNumber"),
      undefined,
    );
    const keys = regSubkeys("HKLM", "SOFTWARE\\Microsoft\\Windows NT");
    assert(keys.includes("CurrentVersion"), JSON.stringify(keys));
    assertEquals(regSubkeys("HKLM", "SOFTWARE\\QuttyNoSuchKey"), []);
    // HKCU opens too (every user has Software).
    assert(regSubkeys("HKCU", "Software").length > 0);
  },
);

Deno.test(
  "removeFile (Windows): a file is removed through kernel32, a missing one is false",
  {
    ignore: windowsOnly,
    sanitizeResources: false,
  },
  async () => {
    const dir = await Deno.makeTempDir({ prefix: "qutty-rm-" });
    try {
      const path = `${dir}/marker.json`;
      await Deno.writeTextFile(path, "{}");
      assertEquals(removeFile(path), true);
      await assertRejects(() => Deno.stat(path), Deno.errors.NotFound);
      assertEquals(removeFile(path), false);
    } finally {
      await Deno.remove(dir, { recursive: true });
    }
  },
);
