// The prompt box's `@` file picker without a DOM (lib/agent/mentions.ts): when it opens, how files
// rank, what a pick inserts, the per-folder cache and its refresh, `git ls-files` output, and what
// each backend gets at send time (Codex plain paths, ACP resource links).

import { assert, assertEquals } from "@std/assert";
import {
  extractContextMentions,
  type FileList,
  fileScore,
  fileUri,
  FRESH_MS,
  matchContextMentions,
  mentionedPaths,
  mentionedRefs,
  MentionFiles,
  mentionQuery,
  mentionText,
  parseLsFiles,
  parseMentionRef,
  plainMentions,
  rankFiles,
  sanitizeFileList,
} from "../lib/agent/mentions.ts";
import { codexInput } from "../lib/agent/codex-app-server.ts";
import { acpPrompt } from "../lib/agent/acp.ts";

Deno.test("mentionQuery: an @ at a word's start, up to the caret", () => {
  assertEquals(mentionQuery("@", 1), { start: 0, query: "" });
  assertEquals(mentionQuery("look at @src/a", 14), {
    start: 8,
    query: "src/a",
  });
  assertEquals(mentionQuery("look at @src/a", 11), { start: 8, query: "sr" });
  assertEquals(mentionQuery("me@example.com", 14), undefined);
  assertEquals(mentionQuery("@a b", 4), undefined);
  assertEquals(mentionQuery("line\n@x", 7), { start: 5, query: "x" });
});

Deno.test("mentionText: @path and a space; quoted when the path has one", () => {
  assertEquals(mentionText("src/a.ts"), "@src/a.ts ");
  assertEquals(mentionText("docs/my notes.md"), '@"docs/my notes.md" ');
});

Deno.test("rankFiles: the file name first, then the path, then the letters in order", () => {
  const files = [
    "src/components/button.tsx",
    "src/app.ts",
    "test/app_test.ts",
    "docs/application.md",
    "README.md",
    "lib/a/p/p.ts",
  ];
  // The file itself first; paths with the letters in order after it.
  assertEquals(rankFiles(files, "app.ts"), [
    "src/app.ts",
    "test/app_test.ts",
    "lib/a/p/p.ts",
  ]);
  assertEquals(rankFiles(files, "app").slice(0, 3), [
    "src/app.ts",
    "test/app_test.ts",
    "docs/application.md",
  ]);
  // Subsequence matches come last; a closer one first.
  const fuzzy = rankFiles(files, "btn");
  assertEquals(fuzzy, ["src/components/button.tsx"]);
  assertEquals(rankFiles(files, "zzz"), []);
  assertEquals(rankFiles(files, "", 2), files.slice(0, 2));
  assertEquals(rankFiles(files, "APP").length, 4);
  assert(
    fileScore("a/b/readme.md", "readme") > fileScore("readme/x.md", "readme"),
  );
});

Deno.test("parseLsFiles: NUL-separated, each path once, capped", () => {
  assertEquals(parseLsFiles("a.ts\0b/c.ts\0a.ts\0\0"), ["a.ts", "b/c.ts"]);
  assertEquals(parseLsFiles("a\0b\0c\0", 2), ["a", "b"]);
  assertEquals(parseLsFiles(""), []);
});

Deno.test("sanitizeFileList: strings only; walk or git", () => {
  assertEquals(
    sanitizeFileList({
      files: ["a", 1, "", "b\0c", "d"],
      source: "walk",
      truncated: true,
    }),
    { files: ["a", "d"], source: "walk", truncated: true },
  );
  assertEquals(sanitizeFileList(null), { files: [], source: "git" });
});

Deno.test("MentionFiles: asks once per folder, refreshes when stale, keeps the old list on failure", async () => {
  let now = 1000;
  let calls = 0;
  let fail = false;
  const files = new MentionFiles((cwd): Promise<FileList> => {
    calls++;
    return fail
      ? Promise.reject(new Error("no"))
      : Promise.resolve({ files: [`${cwd}/${calls}`], source: "git" });
  }, () => now);
  assertEquals(files.peek("/p"), undefined);
  const [a, b] = await Promise.all([files.get("/p"), files.get("/p")]);
  assertEquals(calls, 1);
  assertEquals(a, b);
  assertEquals((await files.get("/p")).files, ["/p/1"]);
  // Fresh: no ask.
  assertEquals(files.refresh("/p"), undefined);
  now += FRESH_MS + 1;
  assertEquals((await files.refresh("/p"))!.files, ["/p/2"]);
  assertEquals(files.peek("/p")!.files, ["/p/2"]);
  // A failed refresh keeps what was there.
  now += FRESH_MS + 1;
  fail = true;
  assertEquals((await files.refresh("/p"))!.files, ["/p/2"]);
  // Another folder is its own list.
  fail = false;
  assertEquals((await files.get("/q")).files, ["/q/4"]);
});

Deno.test("mentionedPaths / plainMentions: what Codex and an ACP agent get", () => {
  const text =
    'look at @src/a.ts, @"docs/my notes.md" and @agent-reviewer; mail me@x.io';
  assertEquals(mentionedPaths(text), ["src/a.ts", "docs/my notes.md"]);
  assertEquals(
    plainMentions(text),
    'look at src/a.ts, "docs/my notes.md" and @agent-reviewer; mail me@x.io',
  );
  assertEquals(
    fileUri("docs/my notes.md", "/w/app/"),
    "file:///w/app/docs/my%20notes.md",
  );
  assertEquals(fileUri("/abs/x.ts", "/w"), "file:///abs/x.ts");
});

Deno.test("send time: Codex gets plain paths, an ACP agent resource links beside the text", () => {
  const msg = { text: "explain @src/a.ts" };
  assertEquals(codexInput(msg), [
    { type: "text", text: "explain src/a.ts", text_elements: [] },
  ]);
  assertEquals(acpPrompt(msg, { image: true, embeddedContext: true }, "/w"), [
    { type: "resource_link", uri: "file:///w/src/a.ts", name: "a.ts" },
    { type: "text", text: "explain @src/a.ts" },
  ]);
  // Without the folder (older callers): text only.
  assertEquals(acpPrompt(msg), [{ type: "text", text: "explain @src/a.ts" }]);
});

Deno.test("rich mentions: @file:line-range, @terminal, @diff, @changes", () => {
  assertEquals(parseMentionRef("src/app.ts:10-45"), {
    path: "src/app.ts",
    startLine: 10,
    endLine: 45,
  });
  assertEquals(parseMentionRef("src/app.ts:42"), {
    path: "src/app.ts",
    startLine: 42,
  });
  assertEquals(parseMentionRef("C:\\work\\a.ts:5-9"), {
    path: "C:\\work\\a.ts",
    startLine: 5,
    endLine: 9,
  });
  assertEquals(parseMentionRef("C:\\work\\a.ts"), { path: "C:\\work\\a.ts" });

  const prompt =
    'Compare @src/a.ts:12-30 with @"docs/my notes.md":5 and inspect @terminal and @diff!';
  assertEquals(mentionedPaths(prompt), ["src/a.ts", "docs/my notes.md"]);
  assertEquals(mentionedRefs(prompt), [
    { path: "src/a.ts", startLine: 12, endLine: 30 },
    { path: "docs/my notes.md", startLine: 5 },
  ]);
  assertEquals(extractContextMentions(prompt), ["terminal", "diff"]);
  assertEquals(
    plainMentions(prompt),
    'Compare src/a.ts:12-30 with "docs/my notes.md":5 and inspect @terminal and @diff!',
  );

  assertEquals(
    matchContextMentions("term").map((m) => m.token),
    ["@terminal"],
  );
  assertEquals(
    matchContextMentions("diff").map((m) => m.token),
    ["@diff", "@changes"],
  );
});
