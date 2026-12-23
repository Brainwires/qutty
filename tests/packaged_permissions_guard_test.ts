// Static regression guard for packaged-build permissions & POSIX hardening (Audit Wave 1B):
//
// Packaged builds omit `--allow-write` (all file writes, directory creation, removals, renames,
// and Unix sockets go through FFI helpers in `desktop/libc.ts`, `desktop/os/remove.ts`, and
// `desktop/hub-socket.ts`). This test ensures production `desktop/` modules never regress into
// calling direct `Deno.write*` / `Deno.mkdir*` / `Deno.remove*` / `Deno.rename*` / `Deno.chmod*`
// / `Deno.listen({ transport: "unix" })`.

import { assert, assertEquals } from "@std/assert";
import { fromFileUrl, join } from "@std/path";

const ROOT = fromFileUrl(new URL("..", import.meta.url));
const DESKTOP_DIR = join(ROOT, "desktop");

/**
 * Files explicitly exempt from the direct-Deno write guard:
 * - `*-selftest.ts`: dev-only diagnostic harnesses run with `-A`, never invoked in normal use.
 * - `ptyd-tcp.ts`: its non-Windows `daemonFiles` branch is test-only (Windows uses FFI).
 * - `ssh.ts`, `agent-acp.ts`: owned by sibling Wave 1A security PR.
 */
const ALLOWED_FILES = new Set([
  "desktop/webview-selftest.ts",
  "desktop/webtrap-selftest.ts",
  "desktop/ptyd-tcp.ts",
  "desktop/ssh.ts",
  "desktop/agent-acp.ts",
]);

const FORBIDDEN_PATTERNS: readonly { name: string; re: RegExp }[] = [
  {
    name: "Deno.writeTextFile(Sync)",
    re: /\bDeno\.writeTextFile(?:Sync)?\s*\(/,
  },
  { name: "Deno.writeFile(Sync)", re: /\bDeno\.writeFile(?:Sync)?\s*\(/ },
  { name: "Deno.mkdir(Sync)", re: /\bDeno\.mkdir(?:Sync)?\s*\(/ },
  { name: "Deno.remove(Sync)", re: /\bDeno\.remove(?:Sync)?\s*\(/ },
  { name: "Deno.rename(Sync)", re: /\bDeno\.rename(?:Sync)?\s*\(/ },
  { name: "Deno.chmod(Sync)", re: /\bDeno\.chmod(?:Sync)?\s*\(/ },
  {
    name: 'Deno.listen({ transport: "unix" })',
    re: /\bDeno\.listen\s*\(\s*\{[^}]*transport\s*:\s*["']unix["']/s,
  },
];

async function collectTsFiles(dir: string, prefix: string): Promise<string[]> {
  const out: string[] = [];
  for await (const entry of Deno.readDir(dir)) {
    const rel = `${prefix}/${entry.name}`;
    const abs = join(dir, entry.name);
    if (entry.isDirectory) {
      out.push(...(await collectTsFiles(abs, rel)));
    } else if (entry.isFile && entry.name.endsWith(".ts")) {
      out.push(rel);
    }
  }
  return out.sort();
}

/** Strip line and block comments so explanatory comments never trigger false positives. */
function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:\\])\/\/.*$/gm, "$1");
}

Deno.test("packaged permissions guard: production desktop/ files avoid direct Deno write/mkdir/remove/unix-listen calls", async () => {
  const files = [
    "desktop.ts",
    ...(await collectTsFiles(DESKTOP_DIR, "desktop")),
  ];
  const violations: string[] = [];

  for (const rel of files) {
    if (ALLOWED_FILES.has(rel)) continue;
    const raw = await Deno.readTextFile(join(ROOT, rel));
    const code = stripComments(raw);
    for (const pat of FORBIDDEN_PATTERNS) {
      if (pat.re.test(code)) {
        violations.push(`${rel}: forbidden ${pat.name}`);
      }
    }
  }

  assertEquals(
    violations,
    [],
    `Packaged builds omit --allow-write; migrate these to desktop/libc.ts / desktop/os/remove.ts / desktop/hub-socket.ts:\n${
      violations.join("\n")
    }`,
  );
});

Deno.test("audit wave 1B invariants: fs-posix, desktop.ts scheduler hook, and wake-daemon SIGCONT removal", async () => {
  const fsPosix = stripComments(
    await Deno.readTextFile(join(ROOT, "desktop/os/fs-posix.ts")),
  );
  assert(!/\bcreat\s*:/.test(fsPosix), "fs-posix must not use libc.creat");
  assert(fsPosix.includes("O_EXCL"), "fs-posix must use O_EXCL");
  assert(fsPosix.includes("O_NOFOLLOW"), "fs-posix must use O_NOFOLLOW");
  assert(fsPosix.includes("fchmod"), "fs-posix must use fchmod on the open fd");
  assert(
    fsPosix.includes("crypto.randomUUID"),
    "fs-posix must use cryptographically random temp suffixes",
  );

  const desktopEntry = stripComments(
    await Deno.readTextFile(join(ROOT, "desktop.ts")),
  );
  const tickIdx = desktopEntry.indexOf("SCHEDULER_TICK_ARG");
  const runDesktopIdx = desktopEntry.indexOf("await runDesktop(");
  assert(tickIdx > 0 && tickIdx < runDesktopIdx);

  const wakeDaemon = stripComments(
    await Deno.readTextFile(join(ROOT, "desktop/wake-daemon.ts")),
  );
  assert(
    !wakeDaemon.includes('"SIGCONT"'),
    "wake-daemon must use processAlive (signal 0), never SIGCONT",
  );
});
