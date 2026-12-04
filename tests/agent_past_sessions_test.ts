// The launch dialog's "Resume a past session" listings (lib/agent/past-sessions.ts), from fixtures
// for each backend: a Claude Code transcript file (its title rule, the messages counted, the
// lines that do not count), Codex's `thread/list` and an ACP agent's `session/list`; the demo
// backends' listings through the real clients; and the history a resumed Codex thread or ACP
// session shows.

import { assert, assertEquals } from "@std/assert";
import {
  acpSessionList,
  agoText,
  claudeSessionFile,
  claudeSessionInfo,
  codexThreadList,
  sanitizePastSessions,
  titleLine,
} from "../lib/agent/past-sessions.ts";
import { DEMO_PAST_THREAD, DemoCodexAdapter } from "../lib/agent/codex-demo.ts";
import { DEMO_PAST_SESSION, DemoAcpAdapter } from "../lib/agent/acp-demo.ts";
import { AgentSessions, type AgentUpdate } from "../lib/agent/sessions.ts";
import { waitUntil } from "./hub_helpers.ts";

const fixture = (name: string) =>
  Deno.readTextFileSync(new URL(`./fixtures/agent/${name}`, import.meta.url));

const ID = "5a1e0f3c-6a51-4a3e-9d0c-2b8d1a9e7f10";

Deno.test("claude: the summary is the title; prompts typed and replies counted", () => {
  const info = claudeSessionInfo(ID, fixture("claude-session.jsonl"));
  assertEquals(info, {
    id: ID,
    title: "Fix flaky login test timeout",
    at: Date.parse("2026-12-01T10:05:04.000Z"),
    // Two prompts typed (not the caveat, not /model's echo) and three replies (not the
    // subagent's line, not the thinking-only part of msg_01 twice).
    messages: 5,
  });
});

Deno.test("claude: a custom title wins, then the AI's; else the first prompt, one line", () => {
  const base = fixture("claude-session.jsonl");
  assertEquals(
    claudeSessionInfo(
      ID,
      `${base}\n{"type":"ai-title","aiTitle":"AI title"}\n{"type":"custom-title","customTitle":"Mine"}`,
    )?.title,
    "Mine",
  );
  assertEquals(
    claudeSessionInfo(ID, `${base}\n{"type":"ai-title","aiTitle":"AI title"}`)
      ?.title,
    "AI title",
  );
  const noSummary = base.split("\n").filter((l) => !l.includes('"summary"'))
    .join("\n");
  assertEquals(
    claudeSessionInfo(ID, noSummary)?.title,
    "Fix the flaky login test it times out on CI",
  );
});

Deno.test("claude: a subagent's file, or one with nothing typed, is not listed", () => {
  assertEquals(
    claudeSessionInfo(
      ID,
      '{"type":"user","isSidechain":true,"message":{"content":"task"}}\n',
    ),
    undefined,
  );
  assertEquals(
    claudeSessionInfo(ID, '{"type":"summary","summary":"x"}\n'),
    undefined,
  );
  // The file's time when its lines carry none.
  assertEquals(
    claudeSessionInfo(ID, '{"type":"user","message":{"content":"hi"}}', 42)?.at,
    42,
  );
});

Deno.test("claude: only <session id>.jsonl files are sessions", () => {
  assertEquals(claudeSessionFile(`${ID}.jsonl`), ID);
  assertEquals(claudeSessionFile("notes.txt"), undefined);
  assertEquals(claudeSessionFile("../x.jsonl"), undefined);
});

Deno.test("codex: thread/list's threads, newest first; ephemeral and bad ids left out", () => {
  const list = codexThreadList(JSON.parse(fixture("codex-thread-list.json")));
  assertEquals(list, [
    {
      id: "019a1111-2222-7333-8444-000000000002",
      title: "Release checklist",
      at: 1764690000 * 1000,
    },
    {
      id: "019a1111-2222-7333-8444-555566667777",
      title: "Add a --json flag to the export command and a test",
      at: 1764590000 * 1000,
    },
  ]);
  assertEquals(codexThreadList(null), []);
});

Deno.test("acp: session/list's sessions, newest first; a session without a title", () => {
  const list = acpSessionList(JSON.parse(fixture("acp-session-list.json")));
  assertEquals(list, [
    {
      id: "sess-aaaa-0002",
      title: "Session sess-aaa",
      at: Date.parse("2026-12-03T08:00:00Z"),
    },
    {
      id: "sess-aaaa-0001",
      title: "Refactor the parser",
      at: Date.parse("2026-12-02T08:00:00Z"),
    },
  ]);
});

Deno.test("sanitizePastSessions: well-formed entries only; titles one line", () => {
  assertEquals(
    sanitizePastSessions({
      sessions: [
        { id: "abcdefgh-1", title: "a\nb", at: 5, messages: 3.7 },
        { id: "../x", title: "bad" },
        { id: "abcdefgh-2", title: 7 },
      ],
      note: "n",
    }, "codex"),
    {
      agent: "codex",
      sessions: [
        { id: "abcdefgh-1", title: "a b", at: 5, messages: 3 },
        { id: "abcdefgh-2", title: "" },
      ],
      note: "n",
    },
  );
  assertEquals(titleLine("x".repeat(500)).length, 160);
});

Deno.test("agoText: minutes, hours, days, then the date", () => {
  const now = Date.parse("2026-12-04T12:00:00");
  assertEquals(agoText(undefined, now), "");
  assertEquals(agoText(now - 10_000, now), "just now");
  assertEquals(agoText(now - 5 * 60_000, now), "5m ago");
  assertEquals(agoText(now - 3 * 3600_000, now), "3h ago");
  assertEquals(agoText(now - 2 * 86400_000, now), "2d ago");
  assertEquals(agoText(Date.parse("2026-11-01T12:00:00"), now), "Nov 1");
});

Deno.test("demo backends list their past sessions through the real clients", async () => {
  const codex = await new DemoCodexAdapter().listThreads("/Users/demo/project");
  assertEquals(codex.map((s) => s.id), [DEMO_PAST_THREAD]);
  const acp = await new DemoAcpAdapter().listSessions("/Users/demo/project");
  assertEquals(acp?.map((s) => [s.id, s.title]), [
    [DEMO_PAST_SESSION, "Tidy up notes.md"],
  ]);
});

/** A session layer over the demo adapters; its updates. */
function demoSessions() {
  const updates: AgentUpdate[] = [];
  const sessions = new AgentSessions({
    emit: (u) => updates.push(u),
    createAdapter: (spec) =>
      spec.agent === "codex" ? new DemoCodexAdapter() : new DemoAcpAdapter(),
  });
  return { sessions, updates };
}

Deno.test("a past Codex thread resumed with no rows of its own shows its turns", async () => {
  const { sessions } = demoSessions();
  const snap = sessions.start({
    agent: "codex",
    cwd: "/Users/demo/project",
    resumeId: DEMO_PAST_THREAD,
  });
  sessions.send(snap.id, { text: "hello" });
  await waitUntil(() =>
    sessions.snapshot(snap.id)!.transcript.rows.some((r) =>
      r.type === "footer" && !r.id.startsWith("h:")
    )
  );
  const rows = sessions.snapshot(snap.id)!.transcript.rows;
  const kinds = rows.map((r) => r.type === "tool" ? `tool:${r.name}` : r.type);
  // The history first (its prompt, its read, its answer, its end), then the resume notice and the
  // new turn.
  assertEquals(kinds.slice(0, 4), ["user", "tool:Read", "text", "footer"]);
  assert(rows[0].id.startsWith("h:"));
  assertEquals(
    rows[0].type === "user" && rows[0].text,
    "What does notes.md say?",
  );
  assertEquals(kinds[4], "notice");
});

Deno.test("a past ACP session resumed with no rows of its own is loaded, its replay shown", async () => {
  const { sessions } = demoSessions();
  const snap = sessions.start({
    agent: "antigravity",
    cwd: "/Users/demo/project",
    resumeId: DEMO_PAST_SESSION,
  });
  sessions.send(snap.id, { text: "hello" });
  await waitUntil(() =>
    sessions.snapshot(snap.id)!.transcript.rows.some((r) =>
      r.type === "footer" && !r.id.startsWith("h:")
    )
  );
  const rows = sessions.snapshot(snap.id)!.transcript.rows;
  assertEquals(
    rows.slice(0, 3).map((r) =>
      r.type === "user" || r.type === "text" ? `${r.type}:${r.text}` : r.type
    ),
    ["user:an earlier prompt", "text:an earlier answer", "footer"],
  );
});

Deno.test("a tile that has rows of its own does not take the history again", async () => {
  const { sessions } = demoSessions();
  const snap = sessions.start({
    agent: "codex",
    cwd: "/Users/demo/project",
    resumeId: DEMO_PAST_THREAD,
    rows: [{ type: "user", id: "u0", text: "mine", at: 1 }],
  });
  sessions.send(snap.id, { text: "hello" });
  await waitUntil(() =>
    sessions.snapshot(snap.id)!.transcript.rows.some((r) => r.type === "footer")
  );
  const rows = sessions.snapshot(snap.id)!.transcript.rows;
  assert(!rows.some((r) => r.id.startsWith("h:")));
});
