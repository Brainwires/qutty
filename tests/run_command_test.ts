// desktop/run-command.ts: plain processes with pipes (byte-exact stdout, stdin, streamed stderr,
// kill and timeout), the runner over them, and the Windows program lookup (`PATH` × `PATHEXT`)
// with a fake file system, so its Windows branch runs on every OS. The processes are this test's
// own Deno (`deno eval`): portable, nothing else is started.

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  findProgram,
  ProcessRunner,
  startProcess,
} from "../desktop/run-command.ts";
import { posixOnly, windowsOnly } from "./os_helpers.ts";

const DENO = Deno.execPath();

// A batch file's program (here `ping`, as git.exe's or code.cmd's real program would be) holds
// the pipes: a timeout must end the whole tree, or `done` waits for it to finish by itself.
Deno.test({
  name:
    "startProcess (Windows): a timeout ends the whole tree, not only the launcher",
  ignore: windowsOnly,
  sanitizeOps: false,
  sanitizeResources: false,
  async fn() {
    const dir = await Deno.makeTempDir({ prefix: "qutty-run-tree-" });
    try {
      const bat = `${dir}\\slow.cmd`;
      Deno.writeTextFileSync(
        bat,
        "@echo off\r\necho started\r\nping -n 60 127.0.0.1\r\n",
      );
      const started = Date.now();
      const r = await startProcess(bat, [], { timeoutMs: 1500 }).done;
      assert(r.killed, "the timeout ended it");
      assert(
        Date.now() - started < 30_000,
        `done after ${Date.now() - started} ms: the ping kept the pipes`,
      );
    } finally {
      await Deno.remove(dir, { recursive: true }).catch(() => {});
    }
  },
});
const evalArgs = (code: string) => ["eval", "--quiet", code];

Deno.test("run command: stdout comes back byte for byte, stdin goes in whole", async () => {
  const bytes = [97, 0, 13, 10, 99, 195, 169, 10, 27, 91, 109];
  const out = await startProcess(
    DENO,
    evalArgs(
      `await Deno.stdout.write(new Uint8Array(${JSON.stringify(bytes)}))`,
    ),
  ).done;
  assertEquals(out.code, 0);
  assertEquals([...out.stdout], bytes, "no CRLF rewriting, no escapes eaten");

  const input = "a\0b\r\nline 2\n";
  const echo = await startProcess(
    DENO,
    evalArgs(
      "await Deno.stdout.write(new Uint8Array(await new Response(Deno.stdin.readable).arrayBuffer()))",
    ),
    { stdin: input },
  ).done;
  assertEquals(new TextDecoder().decode(echo.stdout), input);
});

Deno.test("run command: stderr apart and streamed, the exit code, the folder and environment", async () => {
  const seen: string[] = [];
  const dir = await Deno.realPath(await Deno.makeTempDir());
  try {
    const r = await startProcess(
      DENO,
      evalArgs(
        "console.error('one'); console.log(Deno.cwd()); console.log(Deno.env.get('QUTTY_RC_TEST')); console.error('two'); Deno.exit(3)",
      ),
      {
        cwd: dir,
        env: { QUTTY_RC_TEST: "yes" },
        onStderr: (text) => seen.push(text),
      },
    ).done;
    assertEquals(r.code, 3);
    assertEquals(r.killed, false);
    assertEquals(r.stderr.replaceAll("\r\n", "\n"), "one\ntwo\n");
    assert(seen.length >= 1 && seen.at(-1) === r.stderr);
    const lines = new TextDecoder().decode(r.stdout).trim().split(/\r?\n/);
    assertEquals(await Deno.realPath(lines[0]), dir);
    assertEquals(lines[1], "yes");
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("run command: kill and the timeout end it, once", async () => {
  const slow = evalArgs("await new Promise((r) => setTimeout(r, 60_000))");
  const timed = await startProcess(DENO, slow, { timeoutMs: 200 }).done;
  assertEquals(timed.killed, true);
  const h = startProcess(DENO, slow);
  h.kill();
  h.kill();
  assertEquals((await h.done).killed, true);
  // After the exit, kill is a no-op.
  const quick = startProcess(DENO, evalArgs("1"));
  assertEquals((await quick.done).killed, false);
  quick.kill();
});

Deno.test("run command: the runner gives stdout then stderr; 124 on timeout, 127 when it cannot start", async () => {
  const runner = new ProcessRunner();
  const r = await runner.run(
    DENO,
    evalArgs("console.log('out'); console.error('the error'); Deno.exit(2)"),
  );
  assertEquals(r.code, 2);
  assertEquals(r.out.replaceAll("\r\n", "\n"), "out\nthe error\n");
  const slow = await runner.run(
    DENO,
    evalArgs("await new Promise((r) => setTimeout(r, 60_000))"),
    { timeoutMs: 200 },
  );
  assertEquals(slow.code, 124);
  const missing = await runner.run("/nonexistent/qutty-no-such-program", []);
  assertEquals(missing.code, 127);
  assert(missing.out.length > 0);
});

Deno.test("findProgram (Windows rules): PATH × PATHEXT, extra folders, absolute paths", async () => {
  const files = new Set([
    "C:\\Program Files\\Git\\cmd\\git.exe",
    "C:\\Users\\x\\AppData\\Roaming\\npm\\code.cmd",
    "C:\\Users\\x\\AppData\\Local\\Programs\\Ollama\\ollama.exe",
    "C:\\Windows\\System32\\curl.exe",
    "C:\\tools\\noext",
  ]);
  const env: Record<string, string> = {
    PATH:
      'C:\\Windows\\System32;"C:\\Users\\x\\AppData\\Roaming\\npm";;C:\\tools\\',
    PATHEXT: ".COM;.EXE;.BAT;.CMD",
  };
  const deps = {
    os: "windows" as const,
    env: (n: string) => env[n],
    isFile: (p: string) => files.has(p),
  };
  assertEquals(
    await findProgram("curl", [], deps),
    "C:\\Windows\\System32\\curl.exe",
  );
  assertEquals(
    await findProgram("code", [], deps),
    "C:\\Users\\x\\AppData\\Roaming\\npm\\code.cmd",
  );
  assertEquals(
    await findProgram("curl.exe", [], deps),
    "C:\\Windows\\System32\\curl.exe",
  );
  // Not on PATH: only in the caller's folders.
  assertEquals(await findProgram("git", [], deps), undefined);
  assertEquals(
    await findProgram("git", ["C:\\Program Files\\Git\\cmd"], deps),
    "C:\\Program Files\\Git\\cmd\\git.exe",
  );
  assertEquals(
    await findProgram(
      "ollama",
      ["C:\\Users\\x\\AppData\\Local\\Programs\\Ollama"],
      deps,
    ),
    "C:\\Users\\x\\AppData\\Local\\Programs\\Ollama\\ollama.exe",
  );
  // A file without a PATHEXT extension is not a program on Windows.
  assertEquals(await findProgram("noext", [], deps), undefined);
  // Absolute: as given (or with its extension); relative paths are refused.
  assertEquals(
    await findProgram("C:\\Program Files\\Git\\cmd\\git", [], deps),
    "C:\\Program Files\\Git\\cmd\\git.exe",
  );
  assertEquals(
    await findProgram("C:\\Windows\\System32\\curl.exe", [], deps),
    "C:\\Windows\\System32\\curl.exe",
  );
  assertEquals(await findProgram("tools\\curl", [], deps), undefined);
  assertEquals(await findProgram("nope", [], deps), undefined);
});

Deno.test("findProgram: macOS and Linux keep the PTY extension's lookup", {
  ignore: posixOnly,
}, async () => {
  const sh = await findProgram("sh");
  assert(sh?.startsWith("/"), String(sh));
  assertStringIncludes(sh!, "sh");
});
