import { assert, assertEquals, assertMatch } from "@std/assert";
import {
  compileTriggerRegex,
  createTriggerEvalState,
  DEFAULT_TRIGGER_COOLDOWN_MS,
  escapeRegexLiteral,
  evaluateTriggers,
  formatTriggerForAgent,
  loadTerminalTriggers,
  MAX_TRIGGER_PATTERN_LENGTH,
  onTerminalTriggers,
  sanitizeTerminalTriggers,
  saveTerminalTriggers,
  stripTerminalAnsi,
  TERMINAL_TRIGGERS_STORAGE_KEY,
  type TerminalTrigger,
  terminalTriggersStore,
  validateTriggerPattern,
} from "../lib/terminal-triggers.ts";

function memoryStorage() {
  const mem = new Map<string, string>();
  return {
    mem,
    storage: {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => void mem.set(k, v),
    },
  };
}

function makeTrigger(
  overrides: Partial<TerminalTrigger> = {},
): TerminalTrigger {
  return {
    id: "t1",
    name: "Error Watch",
    pattern: "ERROR:",
    ignoreCase: false,
    enabled: true,
    action: "highlight",
    color: "#f59e0b",
    cooldownMs: DEFAULT_TRIGGER_COOLDOWN_MS,
    ...overrides,
  };
}

Deno.test("stripTerminalAnsi removes CSI, OSC, DCS, and stray control sequences", () => {
  const raw =
    "\x1b[31mERROR:\x1b[0m build failed\x1b]0;title\x07\r\n\x1b]8;;https://example.com\x1b\\link\x1b]8;;\x1b\\\x1bPignored\x1b\\";
  assertEquals(stripTerminalAnsi(raw), "ERROR: build failed\r\nlink");
  assertEquals(stripTerminalAnsi(""), "");
});

Deno.test("escapeRegexLiteral escapes every regex metacharacter", () => {
  const literal = "foo.bar[0]+(baz)?$^*\\|{}";
  const escaped = escapeRegexLiteral(literal);
  const re = compileTriggerRegex(escaped);
  assert(re !== null);
  assertMatch(literal, re);
  assertEquals(re.test("fooXbar0baz"), false);
});

Deno.test("compileTriggerRegex and validateTriggerPattern guard syntax and length", () => {
  assertEquals(compileTriggerRegex(""), null);
  assert(validateTriggerPattern("") !== null);

  assertEquals(compileTriggerRegex("[unclosed"), null);
  assert(validateTriggerPattern("[unclosed") !== null);

  const tooLong = "a".repeat(MAX_TRIGGER_PATTERN_LENGTH + 1);
  assertEquals(compileTriggerRegex(tooLong), null);
  assert(validateTriggerPattern(tooLong) !== null);

  const exactMax = "a".repeat(MAX_TRIGGER_PATTERN_LENGTH);
  assert(compileTriggerRegex(exactMax) !== null);
  assertEquals(validateTriggerPattern(exactMax), null);

  const ci = compileTriggerRegex("deploy done", true);
  assert(ci !== null);
  assert(ci.test("DEPLOY DONE!"));
  assertEquals(
    compileTriggerRegex("deploy done", false)!.test("DEPLOY DONE!"),
    false,
  );
});

Deno.test("evaluateTriggers strips ANSI, splits lines, and respects enabled/cooldown/tileId", () => {
  const triggers: TerminalTrigger[] = [
    makeTrigger({
      id: "err",
      name: "Errors",
      pattern: "ERROR:\\s+\\w+",
      ignoreCase: true,
      action: "notify",
      cooldownMs: 5000,
    }),
    makeTrigger({
      id: "disabled",
      name: "Off",
      pattern: "ERROR",
      enabled: false,
    }),
    makeTrigger({
      id: "bad",
      name: "Broken",
      pattern: "(unclosed",
      enabled: true,
    }),
  ];

  const state = createTriggerEvalState();
  const chunk = "ok line\n\x1b[1;31merror: timeout\x1b[0m\nerror: second\n";

  // First hit fires for tile-a; second line in same chunk is suppressed by cooldown.
  const first = evaluateTriggers(chunk, triggers, state, 10_000, "tile-a");
  assertEquals(first.length, 1);
  assertEquals(first[0].trigger.id, "err");
  assertEquals(first[0].matchText, "error: timeout");
  assertEquals(first[0].line, "error: timeout");

  // Within cooldown on same tile -> suppressed.
  assertEquals(
    evaluateTriggers("ERROR: again\n", triggers, state, 14_999, "tile-a"),
    [],
  );

  // Different tile at same time -> independent cooldown, so it fires!
  const otherTile = evaluateTriggers(
    "ERROR: other\n",
    triggers,
    state,
    14_999,
    "tile-b",
  );
  assertEquals(otherTile.length, 1);
  assertEquals(otherTile[0].matchText, "ERROR: other");

  // Once cooldown elapses on tile-a -> fires again.
  const afterCooldown = evaluateTriggers(
    "ERROR: recovered\n",
    triggers,
    state,
    15_000,
    "tile-a",
  );
  assertEquals(afterCooldown.length, 1);
  assertEquals(afterCooldown[0].matchText, "ERROR: recovered");
});

Deno.test("evaluateTriggers with cooldownMs 0 fires on every matching line", () => {
  const state = createTriggerEvalState();
  const trig = makeTrigger({ id: "zero", pattern: "WARN", cooldownMs: 0 });
  const hits = evaluateTriggers("WARN 1\nWARN 2\n", [trig], state, 100, "t1");
  assertEquals(hits.length, 2);
});

Deno.test("formatTriggerForAgent includes trigger, tile title, prompt, and fenced line", () => {
  const out = formatTriggerForAgent({
    triggerName: "Panic Watch",
    tileTitle: "zsh — ~/app",
    line: "panic: nil pointer dereference",
    matchText: "panic:",
    prompt: "Diagnose this crash",
  });
  assert(out.includes("Diagnose this crash"));
  assert(
    out.includes('Terminal trigger "Panic Watch" matched in "zsh — ~/app"'),
  );
  assert(out.includes("`panic:`"));
  assert(out.includes("panic: nil pointer dereference"));
});

Deno.test("persistence sanitizes and round-trips triggers under qutty.terminal.triggers.v1", () => {
  assertEquals(TERMINAL_TRIGGERS_STORAGE_KEY, "qutty.terminal.triggers.v1");
  const { mem, storage } = memoryStorage();

  const dirty = sanitizeTerminalTriggers([
    {
      id: "a",
      name: "  Build Failed  ",
      pattern: "FAIL",
      ignoreCase: true,
      enabled: true,
      action: "agent",
      prompt: "Fix test",
      color: "not-a-hex",
      cooldownMs: -50,
    },
    { id: "a", name: "Duplicate", pattern: "DUP" },
    { id: "", pattern: "NO_ID" },
    { id: "b", pattern: "OK", action: "unknown", color: "#10b981" },
  ]);

  assertEquals(dirty.length, 2);
  assertEquals(dirty[0].name, "Build Failed");
  assertEquals(dirty[0].cooldownMs, 0);
  assertEquals(dirty[0].color, undefined);
  assertEquals(dirty[0].prompt, "Fix test");
  assertEquals(dirty[1].action, "highlight");
  assertEquals(dirty[1].color, "#10b981");
  assertEquals(dirty[1].cooldownMs, DEFAULT_TRIGGER_COOLDOWN_MS);

  saveTerminalTriggers(dirty, storage);
  assert(mem.has(TERMINAL_TRIGGERS_STORAGE_KEY));
  assertEquals(loadTerminalTriggers(storage), dirty);

  // Synced store subscriber notifications
  const seen: number[] = [];
  const off = onTerminalTriggers((list) => seen.push(list.length));
  try {
    saveTerminalTriggers([makeTrigger({ id: "sub-1" })]);
    assertEquals(terminalTriggersStore.get().length, 1);
    assertEquals(seen, [1]);
    saveTerminalTriggers([]);
    assertEquals(seen, [1, 0]);
  } finally {
    off();
  }
});
