// The CLI version guard (lib/agent/cli-version.ts): `--version` lines parsed, compared with the
// newest version tested, and the unknown-event counter's reporting cadence.

import { assert, assertEquals } from "@std/assert";
import {
  cliVersionInfo,
  compareVersions,
  parseVersion,
  TESTED_CLI,
  UnknownEvents,
  versionNotice,
} from "../lib/agent/cli-version.ts";

Deno.test("parseVersion: Claude Code's and Codex's --version lines", () => {
  assertEquals(parseVersion("2.1.304 (Claude Code)"), "2.1.304");
  assertEquals(parseVersion("codex-cli 0.167.0\n"), "0.167.0");
  assertEquals(parseVersion("no version here"), undefined);
});

Deno.test("compareVersions and cliVersionInfo: newer than the tested range or not", () => {
  assert(compareVersions("2.1.327", "2.1.326") > 0);
  assert(compareVersions("2.1.40", "2.1.326") < 0);
  assertEquals(compareVersions("0.167.0", "0.167.0"), 0);
  assert(compareVersions("1.0.0", "0.999.999") > 0);
  assertEquals(cliVersionInfo("claude", "2.1.304 (Claude Code)"), {
    version: "2.1.304",
    tested: TESTED_CLI.claude.max,
    newer: false,
  });
  assertEquals(cliVersionInfo("codex", "codex-cli 0.170.1"), {
    version: "0.170.1",
    tested: TESTED_CLI.codex.max,
    newer: true,
  });
  assertEquals(cliVersionInfo("codex", "garbage"), undefined);
  assert(
    versionNotice("codex", "0.170.1").startsWith("Codex 0.170.1 is newer"),
  );
});

Deno.test("UnknownEvents: counts each name; reports the first ten, then powers of two", () => {
  const u = new UnknownEvents();
  assertEquals([u.see("a"), u.see("a"), u.see("b")], [1, 2, 1]);
  const reported = Array.from({ length: 70 }, (_, i) => i + 1).filter(
    UnknownEvents.reported,
  );
  assertEquals(reported, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 16, 32, 64]);
});
