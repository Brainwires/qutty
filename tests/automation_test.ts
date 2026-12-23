import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  appleScriptTemplate,
  ctlKeyBytes,
  parseCtlLine,
} from "../lib/automation.ts";
import { QUTTY_CTL_SCRIPT } from "../lib/hub/scripts.ts";
import { HubService } from "../desktop/hub.ts";

Deno.test("parseCtlLine: validates all automation operations and rejects malformed inputs", () => {
  assertEquals(
    parseCtlLine('{"qutty":"ctl","op":"list-tiles"}'),
    { op: "list-tiles" },
  );
  assertEquals(
    parseCtlLine(
      '{"qutty":"ctl","op":"new-tile","command":"git status","profile":"shell:/bin/zsh"}',
    ),
    { op: "new-tile", command: "git status", profile: "shell:/bin/zsh" },
  );
  assertEquals(
    parseCtlLine('{"qutty":"ctl","op":"focus-tile","tile":"t1"}'),
    { op: "focus-tile", tile: "t1" },
  );
  assertEquals(
    parseCtlLine('{"qutty":"ctl","op":"close-tile","tile":"t1"}'),
    { op: "close-tile", tile: "t1" },
  );
  assertEquals(
    parseCtlLine(
      '{"qutty":"ctl","op":"input","tile":"t1","text":"ls -la","submit":true}',
    ),
    { op: "input", tile: "t1", text: "ls -la", submit: true },
  );
  assertEquals(
    parseCtlLine('{"qutty":"ctl","op":"send-key","tile":"t1","key":"ctrl-c"}'),
    { op: "send-key", tile: "t1", key: "ctrl-c" },
  );
  assertEquals(
    parseCtlLine(
      '{"qutty":"ctl","op":"open-url","url":"https://example.com"}',
    ),
    { op: "open-url", url: "https://example.com" },
  );

  // Rejections
  assertEquals(parseCtlLine("not json"), undefined);
  assertEquals(parseCtlLine('{"qutty":"hook","op":"list-tiles"}'), undefined);
  assertEquals(parseCtlLine('{"qutty":"ctl","op":"unknown"}'), undefined);
  assertEquals(
    parseCtlLine('{"qutty":"ctl","op":"send-key","tile":"t1","key":"boom"}'),
    undefined,
  );
  assertEquals(
    parseCtlLine('{"qutty":"ctl","op":"focus-tile","tile":""}'),
    undefined,
  );
});

Deno.test("ctlKeyBytes & appleScriptTemplate: produce expected sequences and script", () => {
  assertEquals(ctlKeyBytes("enter"), "\r");
  assertEquals(ctlKeyBytes("ctrl-c"), "\x03");
  assertEquals(ctlKeyBytes("up"), "\x1b[A");
  const script = appleScriptTemplate();
  assertStringIncludes(script, "do shell script");
  assertStringIncludes(script, "qutty-ctl list-tiles");
});

Deno.test("qutty-ctl shim matches generated QUTTY_CTL_SCRIPT", async () => {
  const disk = await Deno.readTextFile(
    new URL("../resources/bin/qutty-ctl", import.meta.url),
  );
  assertEquals(QUTTY_CTL_SCRIPT, disk);
  assert(disk.startsWith("#!/usr/bin/env bash\n"));
});

Deno.test("HubService.handleCtl: lists tiles, sends input/keys, opens URLs, and rejects non-http URLs", async () => {
  const dir = Deno.makeTempDirSync({ prefix: "qutty-ctl-test-" });
  try {
    const writes: { id: string; text: string }[] = [];
    const emitted: { event: string; payload: unknown }[] = [];
    const hub = new HubService({
      home: dir,
      socketDir: dir,
      localTransport: "tcp",
      write: (id, text) => {
        writes.push({ id, text });
        return Promise.resolve();
      },
      emit: (event, payload) => {
        emitted.push({ event, payload });
      },
    });
    try {
      hub.core.registry.add({ id: "pty-1", cwd: "/tmp" });

      const listed = await hub.handleCtl({ op: "list-tiles" }, "pty-1");
      assertEquals(listed.ok, true);
      assertEquals((listed.tiles as { id: string }[]).length, 1);

      const sent = await hub.handleCtl(
        { op: "input", tile: "pty-1", text: "echo hi", submit: true },
        "pty-1",
      );
      assertEquals(sent.ok, true);
      assertEquals(writes, [{ id: "pty-1", text: "echo hi\r" }]);

      const keyed = await hub.handleCtl(
        { op: "send-key", tile: "pty-1", key: "ctrl-c" },
        "pty-1",
      );
      assertEquals(keyed.ok, true);
      assertEquals(writes.at(-1), { id: "pty-1", text: "\x03" });

      const opened = await hub.handleCtl(
        { op: "open-url", url: "https://brainwires.ai" },
        "pty-1",
      );
      assertEquals(opened.ok, true);
      assert(emitted.some((e) => e.event === "open"));

      const badUrl = await hub.handleCtl(
        { op: "open-url", url: "file:///etc/passwd" },
        "pty-1",
      );
      assertEquals(badUrl.ok, false);

      // C1: Sandboxed tiles are strictly denied all ctl commands and the attempt is audited.
      hub.core.registry.add({ id: "pty-sb", cwd: "/work", sandbox: true });
      const sbNew = await hub.handleCtl(
        { op: "new-tile", command: "id" },
        "pty-sb",
      );
      assertEquals(sbNew, {
        ok: false,
        error: "Forbidden from sandboxed tile",
      });
      const sbInput = await hub.handleCtl(
        { op: "input", tile: "pty-1", text: "rm -rf /", submit: true },
        "pty-sb",
      );
      assertEquals(sbInput, {
        ok: false,
        error: "Forbidden from sandboxed tile",
      });
      const sbList = await hub.handleCtl({ op: "list-tiles" }, "pty-sb");
      assertEquals(sbList, {
        ok: false,
        error: "Forbidden from sandboxed tile",
      });
      // No writes were delivered to pty-1 from the sandboxed tile.
      assertEquals(writes.length, 2);
      assert(
        hub.companion.audit.recent().some((e) =>
          e.by === "pty-sb" && e.ok === false &&
          e.error === "Forbidden from sandboxed tile"
        ),
      );
    } finally {
      await hub.stop();
    }
  } finally {
    try {
      Deno.removeSync(dir, { recursive: true });
    } catch { /* hub.stop() already cleans socketDir */ }
  }
});

Deno.test("HubService.handleCtl: enforces MCP security policy on mutating ctl commands", async () => {
  const dir = Deno.makeTempDirSync({ prefix: "qutty-ctl-policy-" });
  try {
    const writes: { id: string; text: string }[] = [];
    const hub = new HubService({
      home: dir,
      socketDir: dir,
      localTransport: "tcp",
      write: (id, text) => {
        writes.push({ id, text });
        return Promise.resolve();
      },
      emit: () => {},
      checkMcpPolicy: (toolName, _args, mutating) =>
        mutating
          ? { allowed: false, reason: `Read-only mode blocked ${toolName}` }
          : { allowed: true },
    });
    try {
      hub.core.registry.add({ id: "pty-1", cwd: "/tmp" });
      // Read-only list-tiles is still allowed.
      assertEquals(
        (await hub.handleCtl({ op: "list-tiles" }, "pty-1")).ok,
        true,
      );
      // Mutating input / send-key / new-tile / close-tile are blocked by policy.
      const blocked = await hub.handleCtl(
        { op: "input", tile: "pty-1", text: "echo hi", submit: true },
        "pty-1",
      );
      assertEquals(blocked.ok, false);
      assertStringIncludes(String(blocked.error), "Read-only mode blocked");
      assertEquals(writes, []);
    } finally {
      await hub.stop();
    }
  } finally {
    try {
      Deno.removeSync(dir, { recursive: true });
    } catch { /* cleaned by hub.stop() */ }
  }
});
