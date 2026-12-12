// Terminal I/O inspector, shader filter sanitization, and crash reporter unit tests.

import { assert, assertEquals } from "@std/assert";
import {
  decodeVtStream,
  IoInspectorLog,
  resolveTerminalFilter,
  sanitizeCustomFilter,
  sanitizeShaderConfig,
} from "../lib/terminal-inspector.ts";
import { CrashReportRing } from "../lib/crash-report.ts";

Deno.test("decodeVtStream: annotates CSI, OSC, APC, C0 controls, and printable text", () => {
  const tokens = decodeVtStream(
    "\x1b[32mOK\x1b[0m\r\n\x1b]0;my-title\x07\x1b_Gi=1;OK\x1b\\",
  );
  assertEquals(
    tokens.map((t) => [t.kind, t.display]),
    [
      ["CSI", "CSI 32m"],
      ["TEXT", "OK"],
      ["CSI", "CSI 0m"],
      ["C0", "<CR>"],
      ["C0", "<LF>"],
      ["OSC", "OSC 0;my-title"],
      ["APC", "APC Gi=1;OK"],
    ],
  );
});

Deno.test("IoInspectorLog: records entries, honors pause and password redaction, and exports JSONL", () => {
  const log = new IoInspectorLog();
  log.record("t1", "out", "hello\r\n");
  log.record("t1", "in", "my-secret-pw", { suppressed: true });
  log.setPaused(true);
  log.record("t1", "out", "ignored while paused");
  log.setPaused(false);

  const items = log.entries("t1");
  assertEquals(items.length, 2);
  assertEquals(items[1].summary, "[redacted: password prompt]");
  const lines = log.exportJsonl("t1").split("\n");
  assertEquals(lines.length, 2);
  assertEquals(JSON.parse(lines[0]).dir, "out");
  log.clear();
  assertEquals(log.entries().length, 0);
});

Deno.test("terminal shaders: sanitizes presets & allowlisted CSS filters, rejecting unsafe strings", () => {
  assertEquals(
    sanitizeCustomFilter("contrast(1.1) saturate(1.2)"),
    "contrast(1.1) saturate(1.2)",
  );
  assertEquals(sanitizeCustomFilter("url(https://evil.test/x.svg)"), "");
  assertEquals(sanitizeCustomFilter("contrast(1.1); background: red"), "");
  const cfg = sanitizeShaderConfig({
    preset: "amber-crt",
    customFilter: "brightness(1.05)",
  });
  assert(resolveTerminalFilter(cfg).includes("sepia("));
  assert(resolveTerminalFilter(cfg).includes("brightness(1.05)"));
});

Deno.test("CrashReportRing: captures errors, scrubs secrets, and builds JSON diagnostic bundle", () => {
  const ring = new CrashReportRing();
  ring.capture(
    "error",
    new Error("failed with token sk-ant-1234567890abcdef12345"),
    1000,
  );
  const report = JSON.parse(
    ring.buildReport({ platform: "mac", tileCount: 3, theme: "sea-glass" }),
  );
  assertEquals(report.tileCount, 3);
  assertEquals(report.entries.length, 1);
  assert(!report.entries[0].message.includes("sk-ant-"));
  assert(report.entries[0].message.includes("[redacted]"));
});
