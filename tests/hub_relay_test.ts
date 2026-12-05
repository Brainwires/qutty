// Where the hub finds the qutty-relay executable on Windows and how it installs it as
// `qutty-mcp.exe` / `qutty-hook.exe` (desktop/hub-relay.ts). Runs on every OS: the copies are
// plain files here (the relay itself is run by tests/relay_test.ts where it is built).

import { assertEquals, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import {
  bundledRelay,
  installRelay,
  linuxRelayCandidates,
  quttyCheckout,
  relayCandidates,
} from "../desktop/hub-relay.ts";
import { windowsOnly } from "./os_helpers.ts";

Deno.test("Linux relay candidates (WSL with interop off): QUTTY_RELAY_LINUX, then the musl build", () => {
  assertEquals(
    linuxRelayCandidates({
      env: "D:\\dev\\qutty-relay",
      moduleUrl: "file:///C:/src/qutty/desktop/hub-relay.ts",
      checkout: "C:\\src\\qutty",
    }),
    [
      "D:\\dev\\qutty-relay",
      "C:/src/qutty/tools/qutty-relay/target/x86_64-unknown-linux-musl/release/qutty-relay",
      "C:\\src\\qutty\\tools\\qutty-relay\\target\\x86_64-unknown-linux-musl\\release\\qutty-relay",
    ],
  );
});

Deno.test("the Linux relay, when built (CI's Windows job builds it), is a static x86-64 ELF", () => {
  const path = linuxRelayCandidates({
    moduleUrl: new URL("../desktop/hub-relay.ts", import.meta.url).href,
  })[0];
  let bytes: Uint8Array;
  try {
    bytes = Deno.readFileSync(path);
  } catch {
    return; // Not built here (`deno task relay:build:linux`).
  }
  // ELF, 64-bit, little-endian; machine x86-64 (0x3e).
  assertEquals([...bytes.subarray(0, 6)], [0x7f, 0x45, 0x4c, 0x46, 2, 1]);
  assertEquals(bytes[18], 0x3e);
  // No dynamic loader named: static, so it runs in any distro.
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, 4096));
  assertEquals(head.includes("ld-linux"), false);
  assertEquals(head.includes("ld-musl"), false);
});

Deno.test("relay candidates: QUTTY_RELAY, then the checkout's cargo output", () => {
  assertEquals(
    relayCandidates({
      env: "D:\\dev\\qutty-relay.exe",
      moduleUrl: "file:///C:/src/qutty/desktop/hub-relay.ts",
    }),
    [
      "D:\\dev\\qutty-relay.exe",
      "C:/src/qutty/tools/qutty-relay/target/release/qutty-relay.exe",
    ],
  );
  assertEquals(
    relayCandidates({ moduleUrl: "file:///src/qutty/desktop/hub-relay.ts" }),
    ["/src/qutty/tools/qutty-relay/target/release/qutty-relay.exe"],
  );
  // A bundled module (not a file) has no checkout beside it.
  assertEquals(
    relayCandidates({ moduleUrl: "https://example.com/desktop/hub-relay.ts" }),
    [],
  );
  // `deno task desktop` runs a compiled bundle in the project folder: the checkout is the cwd.
  assertEquals(
    relayCandidates({
      moduleUrl:
        "file:///C:/Users/me/AppData/Local/Temp/deno-compile-Qutty.exe/desktop/hub-relay.ts",
      checkout: "C:\\src\\qutty",
    }),
    [
      "C:/Users/me/AppData/Local/Temp/deno-compile-Qutty.exe/tools/qutty-relay/target/release/qutty-relay.exe",
      "C:\\src\\qutty\\tools\\qutty-relay\\target\\release\\qutty-relay.exe",
    ],
  );
});

Deno.test("relay candidates: a package's own relay beside its .exe comes first", () => {
  assertEquals(
    bundledRelay("C:\\Users\\me\\Qutty-x64\\Qutty-x64.exe"),
    "C:\\Users\\me\\Qutty-x64\\qutty-relay.exe",
  );
  assertEquals(
    bundledRelay("C:/Program Files/Qutty/Qutty.exe"),
    "C:/Program Files/Qutty/qutty-relay.exe",
  );
  // `deno run` (the tests, a developer's run): the Deno CLI's folder is not Qutty's.
  assertEquals(bundledRelay("C:\\Users\\me\\.deno\\bin\\deno.exe"), undefined);
  assertEquals(bundledRelay("/usr/local/bin/deno"), undefined);
  assertEquals(bundledRelay(undefined), undefined);
  assertEquals(
    relayCandidates({
      bundled: "C:\\Q\\qutty-relay.exe",
      env: "D:\\dev\\qutty-relay.exe",
      moduleUrl: "file:///C:/src/qutty/desktop/hub-relay.ts",
      checkout: "C:\\src\\qutty",
    }),
    [
      "C:\\Q\\qutty-relay.exe",
      "D:\\dev\\qutty-relay.exe",
      "C:/src/qutty/tools/qutty-relay/target/release/qutty-relay.exe",
      "C:\\src\\qutty\\tools\\qutty-relay\\target\\release\\qutty-relay.exe",
    ],
  );
});

Deno.test("installRelay: a package's relay wins over a checkout's", async () => {
  const dir = await Deno.makeTempDir({ prefix: "qutty-relay-bundled-" });
  try {
    const bundled = join(dir, "qutty-relay.exe");
    const checkout = join(dir, "checkout.exe");
    Deno.writeFileSync(bundled, new Uint8Array([77, 90, 9]));
    Deno.writeFileSync(checkout, new Uint8Array([77, 90, 1]));
    const mcp = join(dir, "qutty-mcp.exe");
    const result = installRelay(
      [mcp],
      relayCandidates({ bundled, env: checkout }),
    );
    assertEquals(result, { ok: true, from: bundled });
    assertEquals([...Deno.readFileSync(mcp)], [77, 90, 9]);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("quttyCheckout: only a folder with Qutty's deno.json and the relay's sources", async () => {
  const dir = await Deno.makeTempDir({ prefix: "qutty-checkout-" });
  try {
    assertEquals(quttyCheckout(dir), undefined);
    Deno.writeTextFileSync(
      join(dir, "deno.json"),
      JSON.stringify({ desktop: { app: { identifier: "org.qutty.Qutty" } } }),
    );
    assertEquals(quttyCheckout(dir), undefined, "no relay sources");
    Deno.mkdirSync(join(dir, "tools", "qutty-relay"), { recursive: true });
    Deno.writeTextFileSync(join(dir, "tools", "qutty-relay", "Cargo.toml"), "");
    assertEquals(quttyCheckout(dir), dir);
    Deno.writeTextFileSync(
      join(dir, "deno.json"),
      JSON.stringify({ desktop: { app: { identifier: "com.example.Other" } } }),
    );
    assertEquals(quttyCheckout(dir), undefined, "another app");
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("installRelay: copies the first relay found to each shim, once; none found says how to build one", async () => {
  const dir = await Deno.makeTempDir({ prefix: "qutty-relay-install-" });
  try {
    const built = join(dir, "built.exe");
    Deno.writeFileSync(built, new Uint8Array([77, 90, 1, 2, 3]));
    const mcp = join(dir, "qutty-mcp.exe");
    const hook = join(dir, "qutty-hook.exe");
    const first = installRelay([mcp, hook], [join(dir, "missing"), built]);
    assertEquals(first, { ok: true, from: built });
    assertEquals([...Deno.readFileSync(mcp)], [77, 90, 1, 2, 3]);
    assertEquals([...Deno.readFileSync(hook)], [77, 90, 1, 2, 3]);
    // Up to date: left as it is.
    const before = Deno.statSync(mcp).mtime;
    assertEquals(installRelay([mcp, hook], [built]), { ok: true, from: built });
    assertEquals(Deno.statSync(mcp).mtime, before);
    // A newer build replaces the copies.
    Deno.writeFileSync(built, new Uint8Array([77, 90, 9]));
    installRelay([mcp, hook], [built]);
    assertEquals([...Deno.readFileSync(hook)], [77, 90, 9]);

    const none = installRelay([mcp], [join(dir, "nope.exe")]);
    assertEquals(none.ok, false);
    assertStringIncludes(
      none.ok ? "" : none.reason,
      "deno task relay:build",
    );
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

// Windows will not overwrite or delete an executable that runs, but it renames one: a relay an
// agent still runs (its MCP server lives as long as its session) is moved aside, the new copy takes
// its name, and the copy moved aside is removed by a later start once it has ended. A copy of
// PING.EXE, kept running, stands in for the agent's qutty-mcp.exe.
Deno.test(
  "installRelay: a copy that runs is renamed aside and replaced, then swept",
  {
    ignore: windowsOnly,
  },
  async () => {
    const dir = await Deno.makeTempDir({ prefix: "qutty-relay-inuse-" });
    let child: Deno.ChildProcess | undefined;
    try {
      const system = Deno.env.get("SystemRoot") ?? "C:\\Windows";
      const mcp = join(dir, "qutty-mcp.exe");
      Deno.copyFileSync(join(system, "System32", "PING.EXE"), mcp);
      child = new Deno.Command(mcp, {
        args: ["-n", "60", "127.0.0.1"],
        stdout: "null",
        stderr: "null",
      }).spawn();
      // Running: an overwrite is refused (what installRelay used to give up on).
      await new Promise((r) => setTimeout(r, 300));
      const built = join(dir, "built.exe");
      Deno.writeFileSync(built, new Uint8Array([77, 90, 4, 2]));

      assertEquals(installRelay([mcp], [built]), { ok: true, from: built });
      assertEquals([...Deno.readFileSync(mcp)], [77, 90, 4, 2]);
      const aside = [...Deno.readDirSync(dir)].map((e) => e.name)
        .filter((n) => n.startsWith("qutty-mcp.exe.old-"));
      assertEquals(aside.length, 1, "the running copy moved aside");

      // Still running: a later start leaves it; once it has ended, the next one removes it.
      installRelay([mcp], [built]);
      assertEquals(
        [...Deno.readDirSync(dir)].some((e) => e.name === aside[0]),
        true,
      );
      child.kill();
      await child.status;
      child = undefined;
      installRelay([mcp], [built]);
      assertEquals(
        [...Deno.readDirSync(dir)].some((e) => e.name.includes(".old-")),
        false,
      );
    } finally {
      if (child) {
        child.kill();
        await child.status;
      }
      await Deno.remove(dir, { recursive: true });
    }
  },
);
