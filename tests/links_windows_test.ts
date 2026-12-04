// Windows paths in links, on every OS: the terminal-line detection of drive, UNC, backslash and
// `file:///C:/` forms (lib/links.ts), Windows path resolution, the editor argv for a Windows file,
// and desktop/links.ts on Windows (ShellExecuteW for open, `explorer /select,` for reveal, faked):
// nothing is opened or launched.

import { assertEquals, assertRejects } from "@std/assert";
import {
  editorArgv,
  fileUrlPath,
  findLinks,
  findPaths,
  resolvePath,
} from "../lib/links.ts";
import { LinkService, runsOnOpen } from "../desktop/links.ts";

/** Each path candidate of `line` as `[path, line?, col?]`, and each URL's text. */
function links(line: string): (string | [string, number?, number?])[] {
  return findLinks(line).map((m) =>
    m.kind === "url" ? m.text : [
      m.path,
      ...(m.line === undefined ? [] : [m.line]),
      ...(m.col === undefined ? [] : [m.col]),
    ] as [
      string,
      number?,
      number?,
    ]
  );
}

Deno.test("windows links: drive paths with either separator, and their line and column", () => {
  assertEquals(links(String.raw`error at C:\Users\x\src\a.ts:12:3 here`), [
    [String.raw`C:\Users\x\src\a.ts`, 12, 3],
  ]);
  assertEquals(links("see C:/Users/x/a.ts(4,5)"), [["C:/Users/x/a.ts", 4, 5]]);
  assertEquals(links(String.raw`d:\data\report.csv.`), [
    [String.raw`d:\data\report.csv`],
  ]);
  // MSBuild / csc: a bare relative path with backslashes and `(line,col)`.
  assertEquals(links(String.raw`src\app\main.cs(10,2): error CS0103`), [
    [String.raw`src\app\main.cs`, 10, 2],
  ]);
  // The match is the whole path, from the drive letter.
  const [m] = findPaths(String.raw`at C:\a\b.rs:7`);
  assertEquals([m.start, m.end, m.text], [3, 14, String.raw`C:\a\b.rs:7`]);
});

Deno.test("windows links: UNC, home and explicitly relative backslash paths", () => {
  assertEquals(links(String.raw`\\server\share\dir\file.txt.`), [
    [String.raw`\\server\share\dir\file.txt`],
  ]);
  assertEquals(links(String.raw`.\build\out.log and ~\Documents\x.md`), [
    [String.raw`.\build\out.log`],
    [String.raw`~\Documents\x.md`],
  ]);
  assertEquals(links(String.raw`..\lib`), [[String.raw`..\lib`]]);
});

Deno.test("windows links: file:///C:/ is a URL; escapes and bare drives are not paths", () => {
  assertEquals(links("open file:///C:/Users/x/a%20b.txt now"), [
    "file:///C:/Users/x/a%20b.txt",
  ]);
  // `\n` and `\t` in printed text, a drive alone, a UNC prefix alone, a word with a drive inside.
  for (
    const line of [
      String.raw`"hello\nworld" and a\tb`,
      String.raw`C:\ alone`,
      "C: drive",
      String.raw`\\ x`,
      String.raw`\\server`,
      String.raw`abcC:\x`,
    ]
  ) {
    assertEquals(links(line), [], line);
  }
  // POSIX forms are unchanged beside them.
  assertEquals(links(String.raw`/usr/bin/env, ./a.ts:3 and C:\x\y.py`), [
    ["/usr/bin/env"],
    ["./a.ts", 3],
    [String.raw`C:\x\y.py`],
  ]);
});

Deno.test("windows links: resolvePath by Windows rules", () => {
  const home = String.raw`C:\Users\me`;
  const cwd = String.raw`C:\Users\me\proj`;
  const cases: [string, string | undefined][] = [
    [String.raw`src\a.ts`, String.raw`C:\Users\me\proj\src\a.ts`],
    ["src/a.ts", String.raw`C:\Users\me\proj\src\a.ts`],
    [String.raw`..\other\b.ts`, String.raw`C:\Users\me\other\b.ts`],
    [String.raw`~\notes.md`, String.raw`C:\Users\me\notes.md`],
    ["~/notes.md", String.raw`C:\Users\me\notes.md`],
    ["~", home],
    [String.raw`D:\data\x.csv`, String.raw`D:\data\x.csv`],
    ["D:/data/./y/../x.csv", String.raw`D:\data\x.csv`],
    ["/C:/Users/me/a b.txt", String.raw`C:\Users\me\a b.txt`],
    ["\\\\srv\\share\\a\\", String.raw`\\srv\share\a`],
    ["C:\\", "C:\\"],
    // No drive, or relative to a drive's own folder: unknown.
    ["/usr/bin", undefined],
    [String.raw`\x`, undefined],
    ["C:x", undefined],
    ["~bob\\x", undefined],
  ];
  for (const [path, want] of cases) {
    assertEquals(resolvePath(path, cwd, home, "windows"), want, path);
  }
  assertEquals(resolvePath("a.ts", undefined, home, "windows"), undefined);
  assertEquals(resolvePath("a.ts", "/posix/cwd", home, "windows"), undefined);
  assertEquals(resolvePath("~\\a", cwd, "/home/me", "windows"), undefined);
});

Deno.test("windows links: file URLs and the editor argv", () => {
  assertEquals(
    fileUrlPath("file:///C:/Users/x/a%20b.txt"),
    "C:/Users/x/a b.txt",
  );
  assertEquals(fileUrlPath("file:///Users/x/a"), "/Users/x/a");
  assertEquals(
    editorArgv("code -g {file}:{line}", {
      file: String.raw`C:\src\a.ts`,
      line: 3,
    }),
    ["code", "-g", String.raw`C:\src\a.ts:3`],
  );
  assertEquals(
    editorArgv("code {file}", { file: String.raw`src\a.ts` }),
    undefined,
  );
  assertEquals(runsOnOpen(String.raw`C:\x\setup.EXE`, null), true);
  assertEquals(runsOnOpen(String.raw`C:\x\notes.txt`, null), false);
});

const WIN_FILES: Record<string, { dir?: boolean }> = {
  [String.raw`C:\Users\me\proj`]: { dir: true },
  [String.raw`C:\Users\me\proj\src\a.ts`]: {},
  [String.raw`C:\Users\me\run.bat`]: {},
};

function windowsService() {
  const calls: string[][] = [];
  const runs: string[][] = [];
  const svc = new LinkService({
    os: "windows",
    home: String.raw`C:\Users\me`,
    runner: {
      run: (program, args) => {
        runs.push([program, ...args]);
        return Promise.resolve({ code: 0, out: "" });
      },
    },
    stat: (path) => {
      const f = WIN_FILES[path];
      return Promise.resolve(
        f ? { isFile: !f.dir, isDirectory: !!f.dir, mode: null } : null,
      );
    },
    find: (name) =>
      Promise.resolve(
        name === "code"
          ? String.raw`C:\Users\me\AppData\npm\code.cmd`
          : undefined,
      ),
    shell: {
      open: (target) => void calls.push(["open", target]),
      reveal: (path) => void calls.push(["reveal", path]),
    },
  });
  return { svc, calls, runs };
}

Deno.test("windows links service: resolve, open through the shell, reveal in Explorer", async () => {
  const { svc, calls, runs } = windowsService();
  assertEquals(
    await svc.resolve(String.raw`C:\Users\me\proj`, [
      String.raw`src\a.ts`,
      "src/a.ts",
      String.raw`C:\Users\me\proj`,
      "missing.ts",
      "/usr/bin/env",
    ]),
    [
      { path: String.raw`C:\Users\me\proj\src\a.ts`, kind: "file" },
      { path: String.raw`C:\Users\me\proj\src\a.ts`, kind: "file" },
      { path: String.raw`C:\Users\me\proj`, kind: "dir" },
      null,
      null,
    ],
  );
  await svc.open({ kind: "url", url: "https://example.com/a b" });
  await svc.open({ kind: "open", path: String.raw`C:\Users\me\proj\src\a.ts` });
  await svc.open({ kind: "open", path: "C:/Users/me/proj" });
  await svc.open({ kind: "open", path: String.raw`C:\Users\me\run.bat` });
  await svc.open({
    kind: "reveal",
    path: String.raw`C:\Users\me\proj\src\a.ts`,
  });
  assertEquals(calls, [
    ["open", "https://example.com/a%20b"],
    ["open", String.raw`C:\Users\me\proj\src\a.ts`],
    // A folder and a runnable file are shown, not opened.
    ["reveal", String.raw`C:\Users\me\proj`],
    ["reveal", String.raw`C:\Users\me\run.bat`],
    ["reveal", String.raw`C:\Users\me\proj\src\a.ts`],
  ]);
  assertEquals(runs, [], "nothing ran");
  await assertRejects(
    () => svc.open({ kind: "open", path: String.raw`proj\a.ts` }),
    Error,
    "absolute",
  );
  await assertRejects(
    () => svc.open({ kind: "open", path: String.raw`C:\nope.txt` }),
    Error,
    "does not exist",
  );
});

Deno.test("windows links service: the editor runs as its program with the Windows file", async () => {
  const { svc, runs } = windowsService();
  assertEquals(await svc.editors(), ["code"]);
  await svc.edit({
    command: "code -g {file}:{line}:{col}",
    file: String.raw`C:\Users\me\proj\src\a.ts`,
    line: 4,
    col: 2,
  });
  assertEquals(runs, [[
    String.raw`C:\Users\me\AppData\npm\code.cmd`,
    "-g",
    String.raw`C:\Users\me\proj\src\a.ts:4:2`,
  ]]);
});
