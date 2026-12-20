import { assert, assertEquals, assertExists } from "@std/assert";
import {
  appendScheduleHistory,
  dueScheduledTasks,
  EMPTY_SCHEDULES_STATE,
  matchesCron,
  nextCronRun,
  parseCronExpr,
  parseSchedulesState,
  removeScheduledTask,
  removeWorkflow,
  upsertScheduledTask,
  upsertWorkflow,
} from "../lib/agent/schedules.ts";
import {
  DEFAULT_VOICE_CONVERSATION,
  isValidSttEndpointUrl,
  nextHandsFreePhase,
  parseVoiceConversation,
  stripMarkdownForSpeech,
  transcribeWithCustomStt,
} from "../lib/voice/conversation.ts";
import {
  buildForgeTaskPrompt,
  extractOpReferences,
  HARNESS_UPDATE_SPECS,
  harnessUpdateSpec,
  isValidOpReference,
  parseForgeReference,
} from "../lib/scm/forges.ts";

Deno.test("schedules: cron parsing, matching, nextCronRun & dueScheduledTasks", () => {
  assertExists(parseCronExpr("*/15 9-17 * * 1-5"));
  assertExists(parseCronExpr("@daily"));
  assertExists(parseCronExpr("@hourly"));
  assertEquals(parseCronExpr("not a cron"), null);
  assertEquals(parseCronExpr("99 * * * *"), null);

  const monday9am = new Date(2026, 0, 5, 9, 0, 0, 0); // Jan 5 2026 is Monday
  assert(matchesCron("0 9 * * 1-5", monday9am));
  assert(!matchesCron("30 9 * * 1-5", monday9am));

  const next = nextCronRun("0 9 * * *", monday9am.getTime());
  assertExists(next);
  const nextDate = new Date(next);
  assertEquals(nextDate.getHours(), 9);
  assertEquals(nextDate.getMinutes(), 0);
  assertEquals(nextDate.getDate(), 6);

  let st = upsertScheduledTask(EMPTY_SCHEDULES_STATE, {
    name: "Morning triage",
    cron: "0 9 * * 1-5",
    cwd: "/repo",
    prompt: "Check CI failures",
    harness: "claude",
    model: "sonnet",
    effort: "high",
    enabled: true,
  });
  assertEquals(dueScheduledTasks(st.tasks, monday9am.getTime()).length, 1);
  // Already ran this minute -> not due again
  st = upsertScheduledTask(st, {
    ...st.tasks[0],
    lastRunAt: monday9am.getTime(),
  });
  assertEquals(dueScheduledTasks(st.tasks, monday9am.getTime()).length, 0);

  st = upsertWorkflow(st, {
    name: "Verify & Ship",
    description: "Run checks",
    cwd: "/repo",
    harness: "codex",
    steps: [{
      id: "s1",
      title: "Check",
      prompt: "Fix lint",
      verifyCommand: "deno lint",
      stopOnFail: true,
    }],
  });
  st = appendScheduleHistory(st, {
    id: "r1",
    taskId: st.tasks[0].id,
    taskName: "Morning triage",
    startedAt: monday9am.getTime(),
    status: "ok",
    summary: "All green",
  });
  const roundTrip = parseSchedulesState(JSON.stringify(st));
  assertEquals(roundTrip.tasks.length, 1);
  assertEquals(roundTrip.workflows.length, 1);
  assertEquals(roundTrip.history.length, 1);

  assertEquals(removeScheduledTask(st, st.tasks[0].id).tasks.length, 0);
  assertEquals(removeWorkflow(st, st.workflows[0].id).workflows.length, 0);
});

Deno.test("voice conversation: hands-free state machine, markdown stripper & custom STT client", async () => {
  let phase = nextHandsFreePhase("idle", "start", true);
  assertEquals(phase, "listening");
  phase = nextHandsFreePhase(phase, "speech_captured", true);
  assertEquals(phase, "transcribing");
  phase = nextHandsFreePhase(phase, "transcript_ready", true);
  assertEquals(phase, "waiting_reply");
  phase = nextHandsFreePhase(phase, "reply_ready", true);
  assertEquals(phase, "speaking");
  phase = nextHandsFreePhase(phase, "speech_done", true);
  assertEquals(phase, "listening");
  assertEquals(nextHandsFreePhase("speaking", "speech_done", false), "idle");

  const spoken = stripMarkdownForSpeech(
    "## Summary\nFixed `auth.ts` and see [docs](https://example.com):\n```ts\nconst a = 1;\n```\nReady to merge!",
  );
  assert(spoken.includes("Fixed auth.ts and see docs"));
  assert(spoken.includes("(code block omitted)"));
  assert(!spoken.includes("const a = 1"));

  assert(
    isValidSttEndpointUrl("http://127.0.0.1:8080/v1/audio/transcriptions"),
  );
  assert(!isValidSttEndpointUrl("ftp://bad.host/stt"));

  const cfg = parseVoiceConversation(JSON.stringify({
    ...DEFAULT_VOICE_CONVERSATION,
    customSttEnabled: true,
    customSttApiKey: "test-key",
  }));
  const mockFetch: typeof fetch = (_input, init) => {
    const auth = (init?.headers as Record<string, string>)?.Authorization;
    assertEquals(auth, "Bearer test-key");
    return Promise.resolve(
      new Response(JSON.stringify({ text: "Run the unit tests" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
  };
  const res = await transcribeWithCustomStt(
    new Blob([new Uint8Array([1, 2, 3])], { type: "audio/webm" }),
    cfg,
    mockFetch,
  );
  assert(res.ok);
  if (res.ok) assertEquals(res.text, "Run the unit tests");
});

Deno.test("forges: parses GitHub/GitLab/Bitbucket/Forgejo/Linear/Jira, excludes X/Grok & validates op://", () => {
  const gh = parseForgeReference(
    "https://github.com/Brainwires/qutty/pull/190",
  );
  assertExists(gh);
  assertEquals(gh.forge, "github");
  assertEquals(gh.kind, "pr");
  assertEquals(gh.id, "#190");
  assert(
    buildForgeTaskPrompt(gh, "work-acct").includes(
      "gh auth switch -u work-acct",
    ),
  );

  const gl = parseForgeReference(
    "https://gitlab.com/acme/api/-/merge_requests/77",
  );
  assertEquals(gl?.forge, "gitlab");
  assertEquals(gl?.id, "!77");

  const bb = parseForgeReference(
    "https://bitbucket.org/team/app/pull-requests/14",
  );
  assertEquals(bb?.forge, "bitbucket");

  const fj = parseForgeReference("https://codeberg.org/org/repo/pulls/9");
  assertEquals(fj?.forge, "forgejo");

  const lin = parseForgeReference(
    "https://linear.app/acme/issue/ENG-404/fix-crash",
  );
  assertEquals(lin?.forge, "linear");
  assertEquals(lin?.id, "ENG-404");

  const jira = parseForgeReference("https://acme.atlassian.net/browse/CORE-99");
  assertEquals(jira?.forge, "jira");
  assertEquals(jira?.id, "CORE-99");

  assertEquals(parseForgeReference("PROD-12")?.id, "PROD-12");

  // Strictly ZERO X / Grok support in harness updater specs
  assert(HARNESS_UPDATE_SPECS.length >= 6);
  assert(!HARNESS_UPDATE_SPECS.some((s) => /grok|xai/i.test(s.id + s.label)));
  assertExists(harnessUpdateSpec("claude"));
  assertExists(harnessUpdateSpec("agy"));

  // 1Password op:// validation & extraction
  assert(isValidOpReference("op://Engineering/Prod DB/password"));
  assert(!isValidOpReference("op://Engineering/Prod;rm -rf /"));
  assert(!isValidOpReference("op://only-two/parts"));
  assertEquals(
    extractOpReferences("DB=op://Dev/Postgres/url API=op://Dev/Stripe/key"),
    ["op://Dev/Postgres/url", "op://Dev/Stripe/key"],
  );
});
