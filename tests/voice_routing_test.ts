// Where a transcript goes (lib/voice/routing.ts): the companion, the window summary, or — in dictate
// mode — typed into the focused tile with no model; plus the alert rules (lib/voice/alerts.ts).

import { assertEquals } from "@std/assert";
import {
  cleanTranscript,
  dictationText,
  isSummaryRequest,
  routeTranscript,
} from "../lib/voice/routing.ts";
import type { WakeTarget } from "../lib/voice/wake.ts";
import {
  anyAlertOn,
  isFailureNote,
  spokenName,
  tileAlerts,
} from "../lib/voice/alerts.ts";
import type { TileInfo } from "../lib/hub/protocol.ts";

Deno.test("routing: the companion gets what was said, dictate mode types it", () => {
  assertEquals(
    routeTranscript(" Restart the dev server. ", { dictate: false }),
    {
      kind: "companion",
      text: "Restart the dev server.",
    },
  );
  assertEquals(
    routeTranscript("Tell the Codex tile to run the tests.", {
      dictate: false,
    }),
    { kind: "companion", text: "Tell the Codex tile to run the tests." },
  );
  assertEquals(routeTranscript("git status.", { dictate: true }), {
    kind: "dictate",
    text: "git status",
  });
  // Dictate mode never asks the model, not even for the summary phrase.
  assertEquals(routeTranscript("What's going on?", { dictate: true }), {
    kind: "dictate",
    text: "What's going on?",
  });
});

Deno.test("routing: nothing heard, and Whisper's non-speech markers", () => {
  for (const raw of ["", "   ", "[BLANK_AUDIO]", "(silence)", " [Music] "]) {
    assertEquals(routeTranscript(raw, { dictate: false }), { kind: "empty" });
    assertEquals(routeTranscript(raw, { dictate: true }), { kind: "empty" });
  }
  assertEquals(cleanTranscript("[BLANK_AUDIO] ls   -la "), "ls -la");
});

Deno.test("routing: the summary phrases", () => {
  for (
    const yes of [
      "What's going on?",
      "what is going on here",
      "Summarize the window.",
      "summarise the tiles",
      "Companion, what's happening?",
      "Hey companion summarize this window please",
      "Qutty, status report",
      "Status report",
      "Give me a summary.",
    ]
  ) {
    assertEquals(isSummaryRequest(yes), true, yes);
    assertEquals(routeTranscript(yes, { dictate: false }), {
      kind: "summarize",
    });
  }
  for (
    const no of [
      "What's going on with the build in tile two?",
      "summarize the README",
      "tell codex what is going on",
    ]
  ) {
    assertEquals(isSummaryRequest(no), false, no);
  }
});

Deno.test("routing: the summary phrase addressed by the companion's own name", () => {
  // A custom name, and still "qutty" and "companion".
  for (
    const yes of [
      "Hey Jarvis, what's going on?",
      "jarvis summarize the window",
      "Qutty, what's happening?",
      "OK companion, status report.",
    ]
  ) {
    assertEquals(isSummaryRequest(yes, "Jarvis"), true, yes);
    assertEquals(
      routeTranscript(yes, { dictate: false, name: "Jarvis" }),
      { kind: "summarize" },
      yes,
    );
  }
  // The old name (Loopy) is not an address any more, nor is another name.
  for (const no of ["Loopy, what's going on?", "Hey Friday, status report"]) {
    assertEquals(isSummaryRequest(no, "Jarvis"), false, no);
    assertEquals(
      routeTranscript(no, { dictate: false, name: "Jarvis" }).kind,
      "companion",
      no,
    );
  }
  // A name with spaces.
  assertEquals(
    isSummaryRequest("Mr Robot, what's going on?", "Mr Robot"),
    true,
  );
  // Without a name: the default, "Companion".
  assertEquals(isSummaryRequest("Companion, what's going on?"), true);
});

Deno.test("routing: a name with regular expression metacharacters is matched literally", () => {
  const name = "R2.D2 (beta)+";
  assertEquals(isSummaryRequest("R2.D2 (beta)+, what's going on?", name), true);
  assertEquals(isSummaryRequest("hey r2.d2 (beta)+ status report", name), true);
  // `.` is not any character, `+` not "one or more", the parentheses not a group.
  assertEquals(
    isSummaryRequest("R2xD2 (beta)+, what's going on?", name),
    false,
  );
  assertEquals(isSummaryRequest("R2.D2 beta, what's going on?", name), false);
  assertEquals(
    isSummaryRequest("R2.D2 (beta)), what's going on?", name),
    false,
  );
  // Neither breaks the pattern nor matches everything.
  for (const odd of ["[", "(", "a|b", ".*", "\\", "^$", "/"]) {
    assertEquals(isSummaryRequest(`${odd}, what's going on?`, odd), true, odd);
    assertEquals(isSummaryRequest("tell codex hi", odd), false, odd);
  }
  assertEquals(isSummaryRequest("b, what's going on?", "a|b"), false);
  assertEquals(isSummaryRequest("anything, status report", ".*"), false);
});

Deno.test("routing: dictation is one line, its last full stop dropped", () => {
  assertEquals(dictationText("npm test."), "npm test");
  assertEquals(dictationText("wait..."), "wait...");
  assertEquals(dictationText("echo one\ntwo"), "echo one two");
});

const tile = (
  id: string,
  status: TileInfo["status"],
  extra: Partial<TileInfo> = {},
): TileInfo => ({ id, name: id, status, unread: 0, ...extra });

const ALL = {
  alertFinished: true,
  alertPermission: true,
  alertBuildFailed: true,
};

Deno.test("alerts: finished, needs you, build failed — each behind its toggle", () => {
  const before = [
    tile("claude", "busy"),
    tile("codex-2", "busy"),
    tile("shell-3", "busy"),
  ];
  const after = [
    tile("claude", "idle"),
    tile("codex-2", "waiting"),
    tile("shell-3", "idle", { note: "build failed" }),
  ];
  assertEquals(tileAlerts(before, after, ALL).map((a) => [a.kind, a.text]), [
    ["finished", "claude finished."],
    ["permission", "codex 2 needs you."],
    ["buildFailed", "shell 3: build failed."],
  ]);
  assertEquals(
    tileAlerts(before, after, { ...ALL, alertFinished: false }).map((a) =>
      a.kind
    ),
    ["permission", "buildFailed"],
  );
  // With failures off, the failed build's tile still finished.
  assertEquals(
    tileAlerts(before, after, { ...ALL, alertBuildFailed: false }).map((a) =>
      a.kind
    ),
    ["finished", "permission", "finished"],
  );
  assertEquals(
    tileAlerts(before, after, {
      alertFinished: false,
      alertPermission: false,
      alertBuildFailed: false,
    }),
    [],
  );
});

Deno.test("alerts: no news is no alert", () => {
  // A tile seen for the first time, an unchanged one, and the same failure note again.
  assertEquals(tileAlerts([], [tile("a", "waiting")], ALL), []);
  assertEquals(tileAlerts([tile("a", "idle")], [tile("a", "idle")], ALL), []);
  assertEquals(
    tileAlerts(
      [tile("a", "idle", { note: "build failed" })],
      [tile("a", "idle", { note: "build failed" })],
      ALL,
    ),
    [],
  );
  // A note that is not a failure.
  assertEquals(
    tileAlerts(
      [tile("a", "idle")],
      [tile("a", "idle", { note: "tests pass" })],
      ALL,
    ),
    [],
  );
  assertEquals(isFailureNote("3 tests failing"), true);
  assertEquals(isFailureNote("compile error"), true);
  assertEquals(isFailureNote("all good"), false);
  assertEquals(isFailureNote(undefined), false);
  assertEquals(spokenName({ name: "codex_2" }), "codex 2");
  assertEquals(anyAlertOn({ ...ALL, alertFinished: false }), true);
});

const ROUTING_SWARM_TARGETS: readonly WakeTarget[] = [
  { targetId: "ceo", name: "Elena", roleTitle: "CEO", aliases: ["alina"] },
  { targetId: "cto", name: "Marcus", roleTitle: "CTO" },
  { targetId: "pm", name: "Priya", roleTitle: "PM" },
];

Deno.test("routing: multi-companion swarm addressing, @mentions, and dictate/summarize precedence", () => {
  // Prefixed swarm addressing
  assertEquals(
    routeTranscript("Hey Elena, what's the release status?", {
      dictate: false,
      name: "Qutty",
      swarmTargets: ROUTING_SWARM_TARGETS,
    }),
    {
      kind: "swarm",
      memberId: "ceo",
      memberName: "Elena",
      text: "what's the release status?",
    },
  );

  assertEquals(
    routeTranscript("Okay Marcus, review the auth diff", {
      dictate: false,
      name: "Qutty",
      swarmTargets: ROUTING_SWARM_TARGETS,
    }),
    {
      kind: "swarm",
      memberId: "cto",
      memberName: "Marcus",
      text: "review the auth diff",
    },
  );

  // Direct start-of-utterance bare name addressing
  assertEquals(
    routeTranscript("Priya, draft the roadmap", {
      dictate: false,
      name: "Qutty",
      swarmTargets: ROUTING_SWARM_TARGETS,
    }),
    {
      kind: "swarm",
      memberId: "pm",
      memberName: "Priya",
      text: "draft the roadmap",
    },
  );

  // Role title & phonetic alias addressing
  assertEquals(
    routeTranscript("Hey CTO, check the CI queue", {
      dictate: false,
      name: "Qutty",
      swarmTargets: ROUTING_SWARM_TARGETS,
    }),
    {
      kind: "swarm",
      memberId: "cto",
      memberName: "Marcus",
      text: "check the CI queue",
    },
  );

  assertEquals(
    routeTranscript("Hey Alina, check the launch checklist", {
      dictate: false,
      name: "Qutty",
      swarmTargets: ROUTING_SWARM_TARGETS,
    }),
    {
      kind: "swarm",
      memberId: "ceo",
      memberName: "Elena",
      text: "check the launch checklist",
    },
  );

  // Direct @Name / @role text-style prefix
  assertEquals(
    routeTranscript("@Elena check CI", {
      dictate: false,
      name: "Qutty",
      swarmTargets: ROUTING_SWARM_TARGETS,
    }),
    {
      kind: "swarm",
      memberId: "ceo",
      memberName: "Elena",
      text: "check CI",
    },
  );

  assertEquals(
    routeTranscript("@cto: review PR 295", {
      dictate: false,
      name: "Qutty",
      swarmTargets: ROUTING_SWARM_TARGETS,
    }),
    {
      kind: "swarm",
      memberId: "cto",
      memberName: "Marcus",
      text: "review PR 295",
    },
  );

  // Mid-sentence mention does not hijack into swarm; falls through to default companion
  assertEquals(
    routeTranscript("I talked to Priya yesterday", {
      dictate: false,
      name: "Qutty",
      swarmTargets: ROUTING_SWARM_TARGETS,
    }),
    {
      kind: "companion",
      text: "I talked to Priya yesterday",
    },
  );

  // Dictate mode NEVER hijacks into swarm or LLM
  assertEquals(
    routeTranscript("Hey Elena, check CI.", {
      dictate: true,
      name: "Qutty",
      swarmTargets: ROUTING_SWARM_TARGETS,
    }),
    {
      kind: "dictate",
      text: "Hey Elena, check CI",
    },
  );

  assertEquals(
    routeTranscript("@Marcus review PR 295.", {
      dictate: true,
      name: "Qutty",
      swarmTargets: ROUTING_SWARM_TARGETS,
    }),
    {
      kind: "dictate",
      text: "@Marcus review PR 295",
    },
  );

  // Summarize requests without a swarm companion target still route to summarize
  assertEquals(
    routeTranscript("What's going on?", {
      dictate: false,
      name: "Qutty",
      swarmTargets: ROUTING_SWARM_TARGETS,
    }),
    { kind: "summarize" },
  );

  assertEquals(
    routeTranscript("Hey Qutty, summarize the window", {
      dictate: false,
      name: "Qutty",
      swarmTargets: ROUTING_SWARM_TARGETS,
    }),
    { kind: "summarize" },
  );

  // Sensitivity option is respected
  assertEquals(
    routeTranscript("Markus, review the auth diff", {
      dictate: false,
      name: "Qutty",
      swarmTargets: ROUTING_SWARM_TARGETS,
      sensitivity: "strict",
    }),
    {
      kind: "companion",
      text: "Markus, review the auth diff",
    },
  );
});
