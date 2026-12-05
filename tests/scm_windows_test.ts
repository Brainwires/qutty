// Source Control's Windows rules, on every OS: git's batch ssh command, Windows roots kept by the
// tile and the worktree helpers, and desktop/scm.ts's ScmService in its Windows mode over a fake
// runner (paths that would leave the repository, the Recycle Bin for untracked files, drive paths
// for worktrees). Real git on Windows is tests/scm_git_test.ts.

import { assertEquals } from "@std/assert";
import { batchSshCommand } from "../lib/scm/run.ts";
import { repoName, sanitizeScmTile } from "../lib/scm/tile.ts";
import { checkoutPath, sanitizeScmSettings } from "../lib/scm/worktrees.ts";
import { type GitRun, type ProgramRunner, ScmService } from "../desktop/scm.ts";

Deno.test("scm on Windows: ssh in batch mode unless the user chose their own", () => {
  const env = (vars: Record<string, string>) => (n: string) => vars[n];
  assertEquals(batchSshCommand(env({})), "ssh -o BatchMode=yes");
  assertEquals(
    batchSshCommand(env({ GIT_SSH_COMMAND: "ssh -i k" })),
    undefined,
  );
  assertEquals(batchSshCommand(env({ GIT_SSH: "plink.exe" })), undefined);
});

Deno.test("scm on Windows: drive roots are kept, named and given worktree folders", () => {
  assertEquals(sanitizeScmTile({ root: "C:/src/qutty" }), {
    root: "C:/src/qutty",
  });
  assertEquals(sanitizeScmTile({ root: String.raw`D:\work\x` }), {
    root: String.raw`D:\work\x`,
  });
  assertEquals(sanitizeScmTile({ root: "src/qutty" }), undefined);
  assertEquals(repoName("C:/src/qutty"), "qutty");
  assertEquals(repoName("C:\\src\\qutty\\"), "qutty");
  assertEquals(
    checkoutPath("C:/src/qutty", "feat/x"),
    "C:/src/.qutty-worktrees/qutty/feat-x",
  );
  assertEquals(
    checkoutPath("C:/qutty", "b"),
    "C:/.qutty-worktrees/qutty/b",
  );
  assertEquals(
    checkoutPath("C:/src/qutty", "b", "E:\\trees\\"),
    String.raw`E:\trees\qutty\b`,
  );
  assertEquals(
    sanitizeScmSettings({ worktreeFolder: "E:\\trees\\" }),
    { worktreeFolder: String.raw`E:\trees` },
  );
  // POSIX unchanged.
  assertEquals(
    checkoutPath("/src/qutty", "feat/x"),
    "/src/.qutty-worktrees/qutty/feat-x",
  );
  assertEquals(checkoutPath("/qutty", "b"), "/.qutty-worktrees/qutty/b");
});

function windowsScm() {
  const runs: string[][] = [];
  const recycled: string[][] = [];
  const ok: GitRun = {
    code: 0,
    stdout: "",
    stderr: "",
    cancelled: false,
    auth: false,
  };
  const runner: ProgramRunner = {
    run: (cwd, program, args) => {
      runs.push([cwd, program, ...args]);
      return Promise.resolve(ok);
    },
    cancel: () => {},
  };
  const scm = new ScmService({
    runner,
    os: "windows",
    find: () => Promise.resolve(String.raw`C:\Program Files\Git\cmd\git.exe`),
    recycle: (paths) => void recycled.push(paths),
  });
  return { scm, runs, recycled };
}

Deno.test("scm service on Windows: no backslash or drive escapes; untracked files to the Recycle Bin", async () => {
  const { scm, runs, recycled } = windowsScm();
  const root = "C:/src/repo";
  for (
    const p of [
      String.raw`..\x`,
      String.raw`C:\x`,
      "C:x",
      String.raw`a\..\..\x`,
    ]
  ) {
    assertEquals(
      (await scm.stage({ root, paths: [p] })).ok,
      false,
      p,
    );
  }
  assertEquals((await scm.stage({ root, paths: ["src/a.ts"] })).ok, true);
  assertEquals(
    await scm.discardUntracked({ root, paths: ["junk.txt", "d/e.log"] }),
    { ok: true },
  );
  assertEquals(recycled, [["C:/src/repo/junk.txt", "C:/src/repo/d/e.log"]]);
  assertEquals(
    runs.map((r) => r.slice(2)),
    [["add", "-A", "--", "src/a.ts"]],
    "only the stage ran git; the Recycle Bin needs no program",
  );
  // A worktree folder on a drive is absolute.
  assertEquals(
    (await scm.worktreeAdd({ root, path: String.raw`D:\trees\b`, branch: "b" }))
      .ok,
    true,
  );
  assertEquals(
    (await scm.worktreeAdd({ root, path: String.raw`trees\b`, branch: "b" }))
      .ok,
    false,
  );
});

Deno.test("scm service on Windows: a Recycle Bin failure is the result's error", async () => {
  const scm = new ScmService({
    runner: {
      run: () => Promise.reject(new Error("no git here")),
      cancel: () => {},
    },
    os: "windows",
    find: () => Promise.resolve("git.exe"),
    recycle: () => {
      throw new Error(
        "cannot move to the Recycle Bin (SHFileOperation error 0x2)",
      );
    },
  });
  assertEquals(
    await scm.discardUntracked({ root: "C:/r", paths: ["a.txt"] }),
    {
      ok: false,
      error: "cannot move to the Recycle Bin (SHFileOperation error 0x2)",
    },
  );
});
