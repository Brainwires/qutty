// The login tile's opener (lib/agent/login.ts): a Coding tile's login terminal gets
// `BROWSER=~/.qutty/bin/qutty-browser` from the hub (only when asked, and only once the shim is
// installed), `qutty-browser <url>` runs `qutty-hook open <url>`, and the hub hands the URL to
// the page as an `open` event for that terminal. Outside Qutty (or when the hub does not take
// it) the shim falls back to the system's opener, with $BROWSER unset so it never loops. The
// system openers here are fakes on PATH: nothing real is opened.

import { assert, assertEquals } from "@std/assert";
import { installHubFiles, parseOpenLine } from "../desktop/hub.ts";
import { loginBrowserPath } from "../lib/hub/launch.ts";
import { fixture, HAS_NC } from "./socket_helpers.ts";
import { posixOnly } from "./os_helpers.ts";

const ROOT = new URL("../resources/bin/", import.meta.url).pathname;

Deno.test("qutty-hook open lines: an http(s) URL, else refused", () => {
  assertEquals(
    parseOpenLine(
      '{"qutty":"open","url":"https://claude.ai/oauth/authorize?x=1"}',
    ),
    "https://claude.ai/oauth/authorize?x=1",
  );
  assertEquals(
    parseOpenLine(
      '{"qutty":"open","url":"http://localhost:1455/auth/callback"}',
    ),
    "http://localhost:1455/auth/callback",
  );
  assertEquals(
    parseOpenLine('{"qutty":"open","url":"file:///etc/passwd"}'),
    null,
  );
  assertEquals(
    parseOpenLine('{"qutty":"open","url":"javascript:alert(1)"}'),
    null,
  );
  assertEquals(parseOpenLine('{"qutty":"open"}'), null);
  assertEquals(
    parseOpenLine(`{"qutty":"open","url":"https://x/${"a".repeat(9000)}"}`),
    null,
  );
  assertEquals(parseOpenLine('{"qutty":"say","args":["hi"]}'), undefined);
  assertEquals(parseOpenLine("not json"), undefined);
});

Deno.test({
  name: "login tiles: $BROWSER is Qutty's opener only when asked and installed",
  ignore: posixOnly,
  sanitizeResources: false,
  sanitizeOps: false,
  async fn() {
    const f = await fixture();
    try {
      const opener = loginBrowserPath(f.hub.paths)!;
      const login = { program: "/x/claude", cwd: "/", cols: 80, rows: 24 };
      // Not installed yet: no $BROWSER (the CLI keeps its own way to open a browser).
      assertEquals(
        f.hub.spawning("pty-1", { ...login, loginBrowser: true }).env.BROWSER,
        undefined,
      );
      await installHubFiles(f.hub.paths);
      const mode = (await Deno.stat(opener)).mode ?? 0;
      assert((mode & 0o111) !== 0, "the opener is executable");
      assertEquals(
        f.hub.spawning("pty-2", { ...login, loginBrowser: true }).env.BROWSER,
        opener,
      );
      // Any other terminal (and a login for the system browser): none.
      assertEquals(f.hub.spawning("pty-3", login).env.BROWSER, undefined);
      assertEquals(
        f.hub.spawning("pty-4", { cwd: "/", cols: 80, rows: 24 }).env.BROWSER,
        undefined,
      );
    } finally {
      await f.dispose();
    }
  },
});

/** A folder with fake `open` and `xdg-open` that write their URL (and $BROWSER) to `log`. */
async function fakeOpeners(): Promise<{ dir: string; log: string }> {
  const dir = await Deno.makeTempDir({ prefix: "qutty-openers" });
  const log = `${dir}/opened.log`;
  const script =
    `#!/bin/sh\nprintf '%s|%s\\n' "$1" "\${BROWSER:-}" >> '${log}'\n`;
  for (const name of ["open", "xdg-open"]) {
    await Deno.writeTextFile(`${dir}/${name}`, script, { mode: 0o755 });
  }
  return { dir, log };
}

/** Run `resources/bin/<shim> <args>` with `env` (PATH: the fake openers first). */
async function runShim(
  shim: string,
  args: string[],
  env: Record<string, string>,
  openers: string,
) {
  const out = await new Deno.Command("sh", {
    args: [`${ROOT}${shim}`, ...args],
    env: { ...env, PATH: `${openers}:/usr/bin:/bin` },
    clearEnv: true,
    stdout: "piped",
    stderr: "piped",
  }).output();
  return { code: out.code, stderr: new TextDecoder().decode(out.stderr) };
}

Deno.test({
  name:
    "qutty-browser: the URL reaches the page as an open event for its terminal",
  ignore: posixOnly || !HAS_NC,
  sanitizeResources: false,
  sanitizeOps: false,
  async fn() {
    const f = await fixture();
    const fake = await fakeOpeners();
    try {
      const sock = f.hub.spawning("pty-1", {
        program: "/x/claude",
        cwd: "/",
        cols: 80,
        rows: 24,
      }).env.QUTTY_SOCK;
      const url =
        "https://claude.ai/oauth/authorize?code=true&redirect_uri=http%3A%2F%2Flocalhost%3A5%2Fcallback&state=s";
      const r = await runShim("qutty-browser", [url], {
        QUTTY_SOCK: sock,
        BROWSER: `${ROOT}qutty-browser`,
      }, fake.dir);
      assertEquals(r.code, 0, r.stderr);
      const open = f.events.find((e) => e.event === "open")?.data as {
        tileId: string;
        url: string;
        id: string;
      };
      assertEquals([open.tileId, open.url], ["pty-1", url]);
      assert(open.id.length > 0);
      // The hub took it: the system opener was not run.
      const opened = await Deno.readTextFile(fake.log).catch(() => "");
      assertEquals(opened, "");
      // Not an http(s) URL: refused, nothing opened.
      const bad = await runShim("qutty-browser", ["file:///etc/passwd"], {
        QUTTY_SOCK: sock,
      }, fake.dir);
      assertEquals(bad.code, 2);
      assertEquals(f.events.filter((e) => e.event === "open").length, 1);
    } finally {
      await Deno.remove(fake.dir, { recursive: true }).catch(() => {});
      await f.dispose();
    }
  },
});

Deno.test({
  name:
    "qutty-hook open outside Qutty: the system opener, $BROWSER unset (no loop)",
  ignore: posixOnly,
  async fn() {
    const fake = await fakeOpeners();
    try {
      const url = "https://example.com/sign-in";
      const r = await runShim("qutty-hook", ["open", url], {
        BROWSER: `${ROOT}qutty-browser`,
      }, fake.dir);
      assertEquals(r.code, 0, r.stderr);
      assertEquals(await Deno.readTextFile(fake.log), `${url}|\n`);
    } finally {
      await Deno.remove(fake.dir, { recursive: true }).catch(() => {});
    }
  },
});
