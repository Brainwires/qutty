import { assertEquals, assertMatch } from "@std/assert";
import {
  buildPrAuditPrompt,
  formatPrReviewBody,
  parsePrDiffFiles,
  parseReviewFindings,
} from "../lib/agent/pr-review.ts";
import { createDemoScm } from "../lib/scm/demo.ts";

const SAMPLE_DIFF = [
  "diff --git a/app/auth.ts b/app/auth.ts",
  "--- a/app/auth.ts",
  "+++ b/app/auth.ts",
  "@@ -10,4 +10,6 @@",
  " export function login(user: string) {",
  "-  return true;",
  "+  if (!user) return false;",
  "+  return checkToken(user);",
  " }",
  "diff --git a/tests/auth_test.ts b/tests/auth_test.ts",
  "--- a/tests/auth_test.ts",
  "+++ b/tests/auth_test.ts",
  "@@ -1,2 +1,4 @@",
  "+Deno.test('login rejects empty', () => {});",
].join("\n");

Deno.test("pr-review: parsePrDiffFiles extracts files, hunks, additions, and deletions", () => {
  const files = parsePrDiffFiles(SAMPLE_DIFF);
  assertEquals(files.length, 2);
  assertEquals(files[0].path, "app/auth.ts");
  assertEquals(files[0].additions, 2);
  assertEquals(files[0].deletions, 1);
  assertEquals(files[0].hunks, 1);
  assertEquals(files[1].path, "tests/auth_test.ts");
  assertEquals(files[1].additions, 1);
});

Deno.test("pr-review: buildPrAuditPrompt includes PR metadata, focus areas, file inventory, and diff", () => {
  const prompt = buildPrAuditPrompt(
    {
      number: 166,
      title: "Harden auth login",
      headRefName: "feat/auth",
      baseRefName: "main",
      author: "dev",
      checks: "fail",
    },
    SAMPLE_DIFF,
    { focus: ["security", "tests"] },
  );
  assertMatch(prompt, /# Automated PR Review: #166 — Harden auth login/);
  assertMatch(prompt, /CI: fail/);
  assertMatch(prompt, /\*\*security\*\*/);
  assertMatch(prompt, /\*\*tests\*\*/);
  assertMatch(prompt, /`app\/auth\.ts` \(\+2 \/ -1\)/);
  assertMatch(prompt, /checkToken\(user\)/);
});

Deno.test("pr-review: parseReviewFindings and formatPrReviewBody round-trip structured comments", () => {
  const md = [
    "Here is my audit:",
    "- [CRITICAL] app/auth.ts:12 — `checkToken` is unawaited and always truthy.",
    "- [WARNING] `tests/auth_test.ts:1` — Test body is empty.",
    "* [SUGGESTION] Add rate limiting on repeated login attempts.",
  ].join("\n");

  const findings = parseReviewFindings(md);
  assertEquals(findings.length, 3);
  assertEquals(findings[0].severity, "critical");
  assertEquals(findings[0].file, "app/auth.ts");
  assertEquals(findings[0].line, 12);
  assertEquals(findings[1].severity, "warning");
  assertEquals(findings[1].file, "tests/auth_test.ts");
  assertEquals(findings[2].severity, "suggestion");

  const formatted = formatPrReviewBody(findings.slice(0, 2), {
    summary: "Found 2 issues:",
  });
  assertMatch(formatted, /Found 2 issues:/);
  assertMatch(formatted, /\*\*\[CRITICAL\]\*\* `app\/auth\.ts:12`/);
  assertMatch(formatted, /\*\*\[WARNING\]\*\* `tests\/auth_test\.ts:1`/);
});

Deno.test("demo scm: forgePrDiff and forgePrReview work offline", async () => {
  const demo = createDemoScm();
  const diff = await demo.forgePrDiff({ root: "/repo", number: 42 });
  assertEquals(diff.ok, true);
  assertMatch(diff.diff, /app\/scm-tile\.tsx/);

  const okRev = await demo.forgePrReview({
    root: "/repo",
    number: 42,
    event: "comment",
    body: "Looks good!",
  });
  assertEquals(okRev.ok, true);

  const emptyRev = await demo.forgePrReview({
    root: "/repo",
    number: 42,
    event: "request-changes",
    body: "",
  });
  assertEquals(emptyRev.ok, false);
});
