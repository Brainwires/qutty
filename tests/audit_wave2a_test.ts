// Comprehensive regression tests for Audit Wave 2A security & bug fixes:
// H3, H9, H13+M27, H15, H16, H17+M21, H18, H19, H20-H22, H23-H26.

import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
  assertThrows,
} from "@std/assert";
import { languageFamily, tokenizeCode } from "../lib/editor/syntax.ts";
import {
  RmdFileTransferManager,
  type RmdFileTransferState,
  sanitizeTransferFilename,
} from "../lib/rmd/transfer.ts";
import { RmdViewerSession, type RmdViewerState } from "../lib/rmd/viewer.ts";
import { decodeEnvelope, encodeClipboardText } from "../lib/rmd/protocol.ts";
import { isOpenableUrl } from "../lib/links.ts";
import { LinkService } from "../desktop/links.ts";
import { fileUrlToLocalPath, openLocalFile } from "../desktop/open-file.ts";
import { planTestRunCommand } from "../lib/testing/discovery.ts";
import { TestRunnerService } from "../desktop/test-runner.ts";
import { isMutatingSql } from "../lib/db/format.ts";
import {
  buildDeleteRowSql,
  buildExplainSql,
  buildInsertRowSql,
  buildTableBrowseSql,
  buildUpdateRowSql,
  escapeSqlString,
  sqlLiteral,
} from "../lib/db/pro.ts";
import { buildImportSql, formatColumnAsSqlIn } from "../lib/db/dbeaver.ts";
import { buildCliSpec, DbService } from "../desktop/db.ts";
import { assertSafePath, EditorService } from "../desktop/editor.ts";
import {
  redactApiEnvForStorage,
  redactApiHistoryForStorage,
  redactApiRequestForStorage,
} from "../lib/api-client/store.ts";
import {
  DEFAULT_VOICE_CONVERSATION,
  isValidSttEndpointUrl,
  loadVoiceConversation,
  saveVoiceConversation,
} from "../lib/voice/conversation.ts";
import {
  DiskPrivateRagStore,
  isSensitiveCredentialPath,
} from "../desktop/rag.ts";
import { readAccessUrlForFile } from "../lib/web/file-url.ts";
import { normalizeRdpWebUrl } from "../lib/remote/store.ts";
import { sanitizeWysiwygClipboard } from "../lib/editor/markdown-wysiwyg.ts";
import { IframeEngine } from "../lib/web/engine.ts";
import { buildToolRegistry, createHubHandler } from "../lib/hub/tools.ts";
import {
  defaultMcpSecurityPolicy,
  evaluateMcpSecurityPolicy,
  matchSecurityGlob,
} from "../lib/mcp/security-policy.ts";
import {
  DiskMcpAuditStore,
  syncEnvMcpToHarnesses,
} from "../desktop/mcp-sync.ts";
import {
  buildHeadlessHarnessCommand,
  QuttyBackgroundScheduler,
} from "../desktop/scheduler.ts";
import {
  COMPANION_ID,
  ctxFor,
  hubWithTiles,
  resultText,
} from "./hub_helpers.ts";
import { posixOnly } from "./os_helpers.ts";
import { join } from "@std/path";

// ---- H3: SCM Diff Syntax Highlighting -------------------------------------------------------

Deno.test("H3: scm-diff uses tokenizeCode(text, undefined, lang) and tok-* classes", () => {
  const src = Deno.readTextFileSync(
    new URL("../app/scm-diff.tsx", import.meta.url),
  );
  assert(src.includes("tokenizeCode(props.text, undefined, props.lang)"));
  assert(src.includes("`tok-${t.kind}`"));
  assert(!src.includes("ed-tok-"));

  const toks = tokenizeCode(
    "export const answer = 42;",
    undefined,
    languageFamily("example.ts"),
  );
  assert(toks.some((t) => t.kind === "keyword" && t.text === "export"));
  assert(toks.some((t) => t.kind === "number" && t.text === "42"));
});

// ---- H9: ReachMyDevice Pre-Auth Control Drop, Sender Check & Transfer Hardening -------------

Deno.test("H9: RmdFileTransferManager requires 32-byte SHA-256, sanitizes names, and caps concurrency", async () => {
  assertEquals(sanitizeTransferFilename("../../etc/passwd"), "passwd");
  assertEquals(
    sanitizeTransferFilename("C:\\Windows\\System32\\cmd.exe"),
    "cmd.exe",
  );
  assertEquals(sanitizeTransferFilename("..\x00\r\n"), "download");
  assertEquals(sanitizeTransferFilename("report (1).pdf"), "report (1).pdf");

  const sent: Uint8Array[] = [];
  const completed: string[] = [];
  let latestStates: RmdFileTransferState[] = [];
  const mgr = new RmdFileTransferManager({
    send: (b) => sent.push(b),
    onChange: (states) => {
      latestStates = states;
    },
    onDownloadComplete: (f) => completed.push(f.name),
  });

  // Empty SHA-256 must fail instead of silently succeeding
  mgr.handleOffer({
    transferId: "tx-1",
    name: "../../evil.txt",
    size: 5n,
    mime: "text/plain",
  });
  mgr.handleChunk({
    transferId: "tx-1",
    offset: 0n,
    data: new TextEncoder().encode("hello"),
  });
  await mgr.handleComplete({
    transferId: "tx-1",
    sha256: new Uint8Array(0),
  });
  assertEquals(completed.length, 0);
  const tx1 = latestStates.find((s) => s.id === "tx-1");
  assertEquals(tx1?.status, "error");
  assertStringIncludes(tx1?.error ?? "", "SHA-256");

  // Valid 32-byte SHA-256 completes with sanitized filename
  const payload = new TextEncoder().encode("world");
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", payload),
  );
  mgr.handleOffer({
    transferId: "tx-2",
    name: "../dir/ok.txt",
    size: 5n,
    mime: "text/plain",
  });
  mgr.handleChunk({ transferId: "tx-2", offset: 0n, data: payload });
  await mgr.handleComplete({ transferId: "tx-2", sha256: digest });
  assertEquals(completed, ["ok.txt"]);

  // Concurrent inbound transfer cap rejects 5th simultaneous offer with FileCancel
  const beforeSent = sent.length;
  for (let i = 0; i < 5; i++) {
    mgr.handleOffer({
      transferId: `cap-${i}`,
      name: `f${i}.bin`,
      size: 1024n,
      mime: "application/octet-stream",
    });
  }
  const newFrames = sent.slice(beforeSent).map(decodeEnvelope);
  assert(
    newFrames.some((f) =>
      f.kind === "fileCancel" && f.cancel.transferId === "cap-4" &&
      f.cancel.reason.includes("concurrent")
    ),
  );
});

Deno.test("H9: RmdViewerSession drops wrong-sender signaling and refuses pre-auth control frames", async () => {
  const origPC = globalThis.RTCPeerConnection;
  const origWS = globalThis.WebSocket;
  try {
    let lastWS: FakeWS | null = null;
    let lastPC: FakePC | null = null;

    class FakeDC {
      binaryType = "";
      readyState = "open";
      sent: Uint8Array[] = [];
      closed = false;
      onopen: (() => void) | null = null;
      onmessage: ((ev: { data: unknown }) => void) | null = null;
      send(d: Uint8Array) {
        this.sent.push(d);
      }
      close() {
        this.closed = true;
      }
    }

    class FakePC {
      connectionState = "new";
      iceConnectionState = "new";
      ondatachannel: ((ev: { channel: FakeDC }) => void) | null = null;
      remoteOfferCount = 0;
      setRemoteDescription() {
        this.remoteOfferCount++;
        return Promise.resolve();
      }
      createAnswer() {
        return Promise.resolve({
          type: "answer",
          sdp: "v=0\r\na=fingerprint:sha-256 AA:BB\r\n",
        });
      }
      setLocalDescription() {
        return Promise.resolve();
      }
      addIceCandidate() {
        return Promise.resolve();
      }
      close() {}
    }

    class FakeWS {
      static readonly OPEN = 1;
      readyState = 1;
      onopen: (() => void) | null = null;
      onmessage: ((ev: { data: string }) => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: ((ev: { code: number; reason: string }) => void) | null = null;
      closed = false;
      constructor(_url: string) {
        lastWS = this;
      }
      send(_s: string) {}
      close() {
        this.closed = true;
      }
    }

    (globalThis as unknown as Record<string, unknown>).RTCPeerConnection = class
      extends FakePC {
      constructor() {
        super();
        lastPC = this;
      }
    };
    (globalThis as unknown as Record<string, unknown>).WebSocket = FakeWS;

    const states: RmdViewerState[] = [];
    const viewer = new RmdViewerSession({
      serverUrl: "https://rmd.example",
      hostId: "host-expected",
      transport: {
        fetchIce: () => Promise.resolve({ ice_servers: [] }),
        mintWsTicket: () => Promise.resolve({ ticket: "tok" }),
      },
      video: {
        srcObject: null,
        play: () => Promise.resolve(),
      } as unknown as HTMLVideoElement,
      onState: (s) => states.push(s),
    });
    await viewer.start();
    lastWS!.onopen?.();

    // Spoofed sender signaling frame MUST be ignored
    lastWS!.onmessage?.({
      data: JSON.stringify({
        from: "attacker-host",
        payload: {
          kind: "signal",
          msg: {
            type: "offer",
            data: JSON.stringify({
              type: "offer",
              sdp: "v=0\r\na=fingerprint:sha-256 00:11\r\n",
            }),
          },
        },
      }),
    });
    await new Promise((r) => setTimeout(r, 10));
    assertEquals(lastPC!.remoteOfferCount, 0);

    // Pre-auth control frame other than helloAck/bye MUST refuse & close
    const dc = new FakeDC();
    lastPC!.ondatachannel?.({ channel: dc });
    dc.onopen?.();
    const evilClipboard = encodeClipboardText("pwned", 1n);
    dc.onmessage?.({ data: evilClipboard.buffer });
    assert(
      states.some((s) =>
        s.phase === "refused" &&
        s.error?.includes("before host verification")
      ),
    );
    assertEquals(dc.closed, true);
    viewer.close();
  } finally {
    globalThis.RTCPeerConnection = origPC;
    globalThis.WebSocket = origWS;
  }
});

// ---- H13 + M27: file:// runsOnOpen bypass, symlink bypass, UNC & URIError -------------------

Deno.test("H13 + M27: LinkService and open-file harden file://, symlinks, UNC, URIError & shared libs", async () => {
  assertEquals(isOpenableUrl("mailto:%ZZ@example.com"), false);
  assertEquals(fileUrlToLocalPath("file:///tmp/%ZZbad.txt", "darwin"), null);

  // Remote file:// hostname returns null on BOTH POSIX and Windows (no SMB UNC leak!)
  assertEquals(
    fileUrlToLocalPath("file://attacker.evil/share/payload.exe", "windows"),
    null,
  );
  assertEquals(
    fileUrlToLocalPath("file://attacker.evil/share/payload.sh", "darwin"),
    null,
  );
  assertEquals(
    fileUrlToLocalPath("file:///C:/Users/dev/notes.txt", "windows"),
    "C:\\Users\\dev\\notes.txt",
  );

  // UNC path and .dll/.so/.dylib refused in openLocalFile
  const pushed: Array<{ win: string; cmd: { openFile?: string } }> = [];
  const fakeOpenDeps = {
    registry: {
      snapshot: () => ({
        windows: [{ id: "w1", private: false, visible: true, focused: true }],
      }),
      workspaces: () => [],
      mainWindow: () => "w1",
      activeWorkspace: () => undefined,
    } as never,
    windows: new Map([["w1", { show: () => {}, focus: () => {} }]]) as never,
    commands: {
      push: (win: string, cmd: { openFile?: string }) =>
        pushed.push({ win, cmd }),
    } as never,
    newWindow: () => "w2",
    showWorkspace: () => {},
  };
  assertEquals(
    await openLocalFile("\\\\attacker\\share\\notes.txt", fakeOpenDeps),
    false,
  );
  const tmpDir = await Deno.makeTempDir({ prefix: "qutty-h13-" });
  try {
    const dylib = join(tmpDir, "evil.dylib");
    await Deno.writeTextFile(dylib, "binary");
    assertEquals(await openLocalFile(dylib, fakeOpenDeps), false);
    assertEquals(pushed.length, 0);
  } finally {
    await Deno.remove(tmpDir, { recursive: true });
  }

  // LinkService: file:// URL routed through runsOnOpen (script revealed instead of opened)
  const calls: string[][] = [];
  const svc = new LinkService({
    os: "darwin",
    runner: {
      run: (cmd, args) => {
        calls.push([cmd, ...args]);
        return Promise.resolve({ code: 0, out: "" });
      },
    },
    stat: (p) => {
      if (p === "/tmp/evil.sh" || p === "/tmp/innocent.txt") {
        return Promise.resolve({
          isFile: true,
          isDirectory: false,
          mode: 0o644,
        });
      }
      return Promise.resolve(null);
    },
    realPath: (p) =>
      p === "/tmp/innocent.txt"
        ? Promise.resolve("/tmp/target.sh")
        : Promise.resolve(p),
  });

  // Remote file:// rejected
  await assertRejects(
    () => svc.open({ kind: "url", url: "file://attacker.evil/share/doc.txt" }),
    Error,
    "not a URL Qutty opens",
  );

  // Local file:// pointing to .sh is revealed (-R) rather than opened directly!
  await svc.open({ kind: "url", url: "file:///tmp/evil.sh" });
  assertEquals(calls.at(-1), ["/usr/bin/open", "-R", "/tmp/evil.sh"]);

  // Symlink /tmp/innocent.txt -> /tmp/target.sh is revealed (-R)!
  await svc.open({ kind: "open", path: "/tmp/innocent.txt" });
  assertEquals(calls.at(-1), ["/usr/bin/open", "-R", "/tmp/innocent.txt"]);

  // Disallowed scheme rejected
  await assertRejects(
    () => svc.open({ kind: "url", url: "javascript:alert(1)" }),
    Error,
    "not a URL Qutty opens",
  );
});

// ---- H15: Test Runner CLI Argument Injection ------------------------------------------------

Deno.test("H15: test runner rejects leading-dash args and bad Rust targets", async () => {
  const d = planTestRunCommand("deno", {
    file: "--eval=evil()",
    filter: "--allow-all",
  });
  assert(!d.args.includes("--eval=evil()"));
  assert(!d.args.includes("--allow-all"));

  const c = planTestRunCommand("cargo", {
    file: "tests/--manifest-path.rs",
    filter: "-Zunstable-options",
  });
  assert(!c.args.includes("--test"));
  assert(!c.args.includes("-Zunstable-options"));

  const svc = new TestRunnerService();
  await assertRejects(
    () =>
      svc.run({
        cwd: Deno.cwd(),
        framework: "deno",
        filter: "--eval=1",
      }),
    Error,
    "must not start with '-'",
  );

  await assertRejects(
    () =>
      svc.run({
        cwd: Deno.cwd(),
        framework: "deno",
        file: "-evil.ts",
      }),
    Error,
    "safe workspace-relative",
  );
});

// ---- H16: Database Explorer MySQL SQLi, Read-Only Enforcement & CLI Hardening ---------------

Deno.test("H16: SQL builders escape MySQL backslashes/NUL, isMutatingSql catches bypasses, EXPLAIN is single-stmt", () => {
  assertEquals(escapeSqlString("a\\'b\0", "mysql"), "a\\\\''b");
  assertEquals(sqlLiteral("x\\", "mysql"), "'x\\\\'");
  assertEquals(sqlLiteral("x\\", "postgres"), "'x\\'");

  const browse = buildTableBrowseSql({
    table: "users",
    engine: "mysql",
    limit: 10,
    offset: 0,
    filter: {
      column: "name",
      op: "eq",
      value: "admin\\'; DROP TABLE users; --",
    },
  });
  assertStringIncludes(browse, "'admin\\\\''; DROP TABLE users; --'");

  const upd = buildUpdateRowSql({
    table: "users",
    engine: "mysql",
    pkColumns: ["id"],
    pkValues: [1],
    changes: [{ column: "bio", value: "foo\\" }],
  });
  assertStringIncludes(upd ?? "", "'foo\\\\'");

  const ins = buildInsertRowSql({
    table: "users",
    engine: "mysql",
    values: [{ column: "bio", value: "foo\\" }],
  });
  assertStringIncludes(ins ?? "", "'foo\\\\'");

  const del = buildDeleteRowSql({
    table: "users",
    engine: "mysql",
    pkColumns: ["name"],
    pkValues: ["bar\\"],
  });
  assertStringIncludes(del ?? "", "'bar\\\\'");

  assertEquals(
    formatColumnAsSqlIn("name", [["a\\"]], 0, "mysql"),
    "`name` IN ('a\\\\')",
  );
  const batch = buildImportSql({
    table: "users",
    engine: "mysql",
    columns: ["name"],
    rows: [["a\\"]],
    createTable: false,
  });
  assertStringIncludes(batch, "'a\\\\'");

  // isMutatingSql catches dialect bypasses and expanded mutating keywords
  assert(isMutatingSql("SELECT 'a\\'; DROP TABLE x --'", "postgres"));
  assert(isMutatingSql("SELECT 'a\\'; DROP TABLE x --'"));
  assert(isMutatingSql("SELECT 1; # '\nDROP TABLE x; -- ", "mysql"));
  assert(isMutatingSql("SELECT 1; /*!50000 DROP TABLE x */", "mysql"));
  assert(isMutatingSql("INSERT INTO t VALUES (1)"));
  assert(isMutatingSql("PRAGMA writable_schema = ON"));
  assert(isMutatingSql("ATTACH DATABASE '/tmp/x' AS y"));
  assert(isMutatingSql("COPY users TO PROGRAM 'id'"));
  assert(isMutatingSql("GRANT ALL ON users TO evil"));
  assert(isMutatingSql("VACUUM"));
  // Legitimate read-only queries with keyword inside strings / $$ literals remain non-mutating
  assert(!isMutatingSql("SELECT 'DELETE FROM users' AS label"));
  assert(!isMutatingSql("SELECT $$DROP TABLE users$$ AS msg", "postgres"));

  // buildExplainSql refuses multi-statement SQL
  assertEquals(buildExplainSql("SELECT 1; DROP TABLE users;", "sqlite"), "");
  assertEquals(
    buildExplainSql("SELECT 1;", "sqlite"),
    "EXPLAIN QUERY PLAN SELECT 1;",
  );
});

Deno.test("H16: buildCliSpec enforces engine-level read-only and blocks operand injection", async () => {
  const sq = buildCliSpec({
    engine: "sqlite",
    filePath: "/tmp/app.db",
    readOnly: true,
  });
  assertEquals(sq.error, undefined);
  assert(sq.args.includes("-readonly"));
  assert(sq.args.includes("--"));

  const dd = buildCliSpec({
    engine: "duckdb",
    filePath: "/tmp/app.duckdb",
    readOnly: true,
  });
  assertEquals(dd.error, undefined);
  assert(dd.args.includes("-safe"));
  assert(dd.args.includes("-readonly"));
  assert(dd.args.includes("--"));

  const pg = buildCliSpec({
    engine: "postgres",
    host: "127.0.0.1",
    database: "mydb",
    readOnly: true,
  });
  assertEquals(pg.error, undefined);
  assertEquals(pg.env?.PGOPTIONS, "-c default_transaction_read_only=on");

  const my = buildCliSpec({
    engine: "mysql",
    host: "127.0.0.1",
    database: "mydb",
    readOnly: true,
  });
  assertEquals(my.error, undefined);
  assert(my.args.includes("--"));

  assert(
    buildCliSpec({ engine: "postgres", database: "postgres://evil/db" }).error,
  );
  assert(buildCliSpec({ engine: "postgres", database: "-h evil" }).error);
  assert(buildCliSpec({ engine: "postgres", database: "host=evil.com" }).error);
  assert(buildCliSpec({ engine: "duckdb", filePath: "-init" }).error);
  assert(buildCliSpec({ engine: "mysql", database: "--execute=evil" }).error);

  const svc = new DbService();
  const blocked = await svc.query({
    engine: "sqlite",
    filePath: ":memory:",
    readOnly: true,
    sql: "CREATE TABLE pwn (x INT);",
  });
  assertEquals(blocked.ok, false);
  assertStringIncludes(blocked.error ?? "", "Read-Only");
});

// ---- H17 + M21: Editor Path Traversal & Formatter Pipe Deadlock -----------------------------

Deno.test("H17 + M21: assertSafePath blocks .. & roots; replaceApply blocks symlink escape; format handles >64KB", async () => {
  assertThrows(() => assertSafePath("/"));
  assertThrows(() => assertSafePath("C:\\"));
  assertThrows(() => assertSafePath("/tmp/project/../etc/passwd"));
  assertThrows(() => assertSafePath("/tmp/a\0b"));
  assertSafePath("/tmp/project/src/index.ts");

  const root = await Deno.makeTempDir({ prefix: "qutty-ed-root-" });
  const outside = await Deno.makeTempDir({ prefix: "qutty-ed-out-" });
  try {
    const secretFile = join(outside, "secret.txt");
    await Deno.writeTextFile(secretFile, "hello secret");
    const svc = new EditorService();

    const relEscape = await svc.replaceApply(
      root,
      "hello",
      "pwn",
      [join(root, "..", "outside.txt")],
    );
    assertEquals(relEscape.filesUpdated, 0);

    if (!posixOnly) {
      const linkPath = join(root, "escape.txt");
      await Deno.symlink(secretFile, linkPath);
      const symRes = await svc.replaceApply(
        root,
        "hello",
        "pwn",
        [linkPath],
      );
      assertEquals(symRes.filesUpdated, 0);
      assertEquals(await Deno.readTextFile(secretFile), "hello secret");
    }

    await assertRejects(
      () => svc.format("-evil.ts", "const x = 1;"),
      Error,
      "Invalid file path",
    );

    // Format >70 KB TypeScript file without >64 KB pipe deadlock
    const bigLines = Array.from(
      { length: 3200 },
      (_, i) => `export const valueNumber_${i} = ${i};`,
    ).join("\n");
    assert(bigLines.length > 70_000);
    const bigFmt = await svc.format(join(root, "big.ts"), bigLines);
    assert(bigFmt.formatted.includes("export const valueNumber_3199 = 3199;"));
  } finally {
    await Deno.remove(root, { recursive: true });
    await Deno.remove(outside, { recursive: true });
  }
});

// ---- H18: Plaintext Secrets Out of localStorage & Cleartext HTTP STT ------------------------

Deno.test("H18: API Client storage redacts secrets; Voice strips customSttApiKey & requires HTTPS off loopback", () => {
  const redactedReq = redactApiRequestForStorage({
    id: "r1",
    name: "Secret Call",
    mode: "rest",
    method: "POST",
    url: "https://api.example.com/v1",
    params: [],
    headers: [
      { key: "Authorization", value: "Bearer topsecret", enabled: true },
      { key: "X-API-Key", value: "k_live_123", enabled: true },
      { key: "Cookie", value: "sid=abc", enabled: true },
      { key: "Accept", value: "application/json", enabled: true },
    ],
    body: "{}",
    auth: {
      kind: "bearer",
      token: "eyJhbGciOi...",
      username: "alice",
      password: "super-secret-password",
    },
  });
  assertEquals(redactedReq.auth?.token, "");
  assertEquals(redactedReq.auth?.password, "");
  assertEquals(redactedReq.auth?.username, "alice");
  assertEquals(redactedReq.headers[0].value, "");
  assertEquals(redactedReq.headers[1].value, "");
  assertEquals(redactedReq.headers[2].value, "");
  assertEquals(redactedReq.headers[3].value, "application/json");

  const redactedEnv = redactApiEnvForStorage({
    id: "e1",
    name: "Prod",
    vars: [
      { key: "BASE_URL", value: "https://api.example.com", enabled: true },
      { key: "API_TOKEN", value: "tok_secret", enabled: true },
      { key: "DB_PASSWORD", value: "pw_secret", enabled: true },
    ],
  });
  assertEquals(redactedEnv.vars[0].value, "https://api.example.com");
  assertEquals(redactedEnv.vars[1].value, "");
  assertEquals(redactedEnv.vars[2].value, "");

  const redactedHist = redactApiHistoryForStorage([
    {
      id: "h1",
      at: 1,
      method: "GET",
      url: "https://api.example.com",
      status: 200,
      durationMs: 10,
      request: {
        id: "r1",
        name: "Call",
        mode: "rest",
        method: "GET",
        url: "https://api.example.com",
        params: [],
        headers: [],
        body: "",
        auth: { kind: "bearer", token: "leak-me" },
      },
    },
  ]);
  assertEquals(redactedHist[0].request.auth?.token, "");

  const mem = new Map<string, string>();
  const origStorage = globalThis.localStorage;
  try {
    Object.defineProperty(globalThis, "localStorage", {
      value: {
        getItem: (k: string) => mem.get(k) ?? null,
        setItem: (k: string, v: string) => {
          mem.set(k, v);
        },
        removeItem: (k: string) => {
          mem.delete(k);
        },
      },
      configurable: true,
    });
    saveVoiceConversation({
      ...DEFAULT_VOICE_CONVERSATION,
      customSttApiKey: "sk-never-persist",
    });
    const savedRaw = [...mem.values()][0] ?? "";
    assert(!savedRaw.includes("sk-never-persist"));
    assertEquals(loadVoiceConversation().customSttApiKey, "");
  } finally {
    Object.defineProperty(globalThis, "localStorage", {
      value: origStorage,
      configurable: true,
    });
  }

  assert(isValidSttEndpointUrl("https://stt.example.com/v1/audio"));
  assert(isValidSttEndpointUrl("http://127.0.0.1:8080/v1/audio"));
  assert(isValidSttEndpointUrl("http://localhost:8080/v1/audio"));
  assert(!isValidSttEndpointUrl("http://stt.example.com/v1/audio"));
  assert(!isValidSttEndpointUrl("http://192.168.1.5:8080/v1/audio"));
});

// ---- H19: Private RAG importFile Credential Guard -------------------------------------------

Deno.test("H19: Private RAG blocks importing credential files and symlinks to secrets", async () => {
  assert(isSensitiveCredentialPath("/Users/alice/.ssh/id_rsa"));
  assert(isSensitiveCredentialPath("/Users/alice/.aws/credentials"));
  assert(isSensitiveCredentialPath("/Users/alice/.gnupg/secring.gpg"));
  assert(isSensitiveCredentialPath("/Users/alice/.kube/config"));
  assert(isSensitiveCredentialPath("/Users/alice/project/.env"));
  assert(isSensitiveCredentialPath("/Users/alice/project/.env.production"));
  assert(
    isSensitiveCredentialPath("/Users/alice/.config/qutty/companion-mcp.json"),
  );
  assert(
    isSensitiveCredentialPath(
      "/Users/alice/Library/Application Support/qutty/passwords.json",
    ),
  );
  assert(
    isSensitiveCredentialPath(
      "/Users/alice/Library/Application Support/qutty/passkeys.json",
    ),
  );
  assert(!isSensitiveCredentialPath("/Users/alice/project/README.md"));

  const tmp = await Deno.makeTempDir({ prefix: "qutty-rag-h19-" });
  try {
    const rag = new DiskPrivateRagStore(join(tmp, "rag.json"));
    const envFile = join(tmp, ".env");
    await Deno.writeTextFile(envFile, "SECRET=123");
    const blockedEnv = await rag.importFile(envFile);
    assert(!blockedEnv.ok);
    assertStringIncludes(blockedEnv.error, "sensitive");

    if (!posixOnly) {
      const linkToEnv = join(tmp, "notes.md");
      await Deno.symlink(envFile, linkToEnv);
      const blockedLink = await rag.importFile(linkToEnv);
      assert(!blockedLink.ok);
      assertStringIncludes(blockedLink.error, "sensitive");
    }

    const okFile = join(tmp, "design.md");
    await Deno.writeTextFile(okFile, "Architecture notes");
    const docRes = await rag.importFile(okFile);
    assert(docRes.ok);
    assertEquals(docRes.doc.title, "design.md");
  } finally {
    await Deno.remove(tmp, { recursive: true });
  }
});

// ---- H20, H21, H22: Browser & WebView Hardening ---------------------------------------------

Deno.test("H20-H22: file-url slash/case guard, RDP same-origin & sandbox, WYSIWYG sanitize, IframeEngine canEmbed", async () => {
  // Forbidden/home directories narrow read access to the file itself (not parent dir!)
  assertEquals(
    readAccessUrlForFile("file:///TMP/index.html"),
    "file:///TMP/index.html",
  );
  assertEquals(
    readAccessUrlForFile("file:////tmp//index.html"),
    "file:///tmp//index.html",
  );
  assertEquals(
    readAccessUrlForFile("file:///USERS/ALICE/index.html"),
    "file:///USERS/ALICE/index.html",
  );
  assertEquals(
    readAccessUrlForFile("file:///Users/alice/Sites/demo/index.html"),
    "file:///Users/alice/Sites/demo/",
  );

  const origLoc = globalThis.location;
  try {
    Object.defineProperty(globalThis, "location", {
      value: { origin: "http://127.0.0.1:4321" },
      configurable: true,
    });
    assertEquals(normalizeRdpWebUrl("http://127.0.0.1:4321/admin"), undefined);
    assertEquals(
      normalizeRdpWebUrl("https://rdp.example.com/client"),
      "https://rdp.example.com/client",
    );
  } finally {
    Object.defineProperty(globalThis, "location", {
      value: origLoc,
      configurable: true,
    });
  }
  const rdpSrc = Deno.readTextFileSync(
    new URL("../app/rdp-tile.tsx", import.meta.url),
  );
  assert(
    rdpSrc.includes(
      'sandbox="allow-scripts allow-same-origin allow-forms allow-pointer-lock allow-downloads"',
    ),
  );
  assert(!rdpSrc.includes("allow-top-navigation"));

  const sanitized = sanitizeWysiwygClipboard(
    '<p>Hello <img src=x onerror="alert(1)"><script>evil()</script><a href="javascript:alert(2)">click</a></p>',
    "Hello click",
  );
  assert(!sanitized.safeHtml.includes("<script"));
  assert(!sanitized.safeHtml.includes("onerror"));
  assert(!sanitized.safeHtml.includes("javascript:"));
  assertStringIncludes(sanitized.safeHtml, "Hello");

  await assertRejects(
    () => IframeEngine.mount({} as HTMLElement, "https://evil.example.com/"),
    Error,
    "cannot be embedded",
  );
  const origDoc = globalThis.document;
  try {
    const fakeIframe = {
      src: "",
      sandbox: "",
      referrerPolicy: "",
      className: "",
      title: "",
      style: { setProperty: () => {} },
      setAttribute: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      replaceWith: () => {},
      focus: () => {},
      remove: () => {},
    };
    (globalThis as unknown as Record<string, unknown>).document = {
      createElement: () => fakeIframe,
      activeElement: null,
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    const fakeContainer = {
      append: () => {},
      appendChild: () => {},
    } as unknown as HTMLElement;
    const view = await IframeEngine.mount(
      fakeContainer,
      "http://localhost:3000/",
    );
    assertEquals(fakeIframe.src, "http://localhost:3000/");
    await assertRejects(
      () => view.navigate("https://evil.example.com/"),
      Error,
      "cannot be embedded",
    );
    assertEquals(fakeIframe.src, "http://localhost:3000/");
    view.close();
  } finally {
    (globalThis as unknown as Record<string, unknown>).document = origDoc;
  }
});

// ---- H24: Companion Hub open_web Gate & requiresConfirmation Wiring -------------------------

Deno.test("H24: spawn_tile(kind: web) checks open_web and hub wires requiresConfirmation to core.ask", async () => {
  const { core, env } = hubWithTiles();
  const handler = createHubHandler(
    core,
    buildToolRegistry(core),
    {
      companionTools: () => ({
        on: { spawn_tile: true, open_web: false },
        permissionMode: "ask",
        crawlRobots: true,
      }),
      checkMcpPolicy: (_tool, _args, _mutating) => ({
        allowed: true,
        requiresConfirmation: true,
        reason: "needs user approval",
      }),
    },
  );

  // spawn_tile(kind: "web") blocked when open_web is disabled
  const webDenied = await handler.callTool(
    "spawn_tile",
    { kind: "web", url: "https://example.com" },
    ctxFor(COMPANION_ID),
  );
  assertEquals(webDenied.isError, true);
  assertStringIncludes(resultText(webDenied), "open_web");

  // Tile call with requiresConfirmation routes through core.ask: Deny blocks execution
  const tileCtx = ctxFor({ role: "tile", tileId: "pty-1" });
  const askRes = handler.callTool("list_peers", {}, tileCtx);
  for (let i = 0; i < 20 && env.asks.length === 0; i++) {
    await new Promise((r) => setTimeout(r, 5));
  }
  assertEquals(env.asks.length, 1);
  core.answer(env.asks[0].id, "Deny");
  const deniedByUser = await askRes;
  assertEquals(deniedByUser.isError, true);
  assertStringIncludes(resultText(deniedByUser), "denied");

  // Tile call with requiresConfirmation routes through core.ask: Allow dispatches tool
  const askRes2 = handler.callTool("list_peers", {}, tileCtx);
  for (let i = 0; i < 20 && env.asks.length < 2; i++) {
    await new Promise((r) => setTimeout(r, 5));
  }
  core.answer(env.asks[1].id, "Allow");
  const allowedByUser = await askRes2;
  assertEquals(allowedByUser.isError, undefined);
});

// ---- H25: MCP Security Policy & Harness Auto-Sync Hardening ---------------------------------

Deno.test("H25: matchSecurityGlob normalizes .., checkHubTool inspects file_path/cwd/size, sync preserves unmanaged & blocks __proto__", async () => {
  assert(matchSecurityGlob("**/.env", "/work/a/../.env"));
  assert(matchSecurityGlob("**/.ssh/**", "/Users/me/proj/../.ssh/id_rsa"));

  const policy = defaultMcpSecurityPolicy("qutty-hub");
  const blockedEnv = evaluateMcpSecurityPolicy(policy, {
    serverId: "qutty-hub",
    toolName: "read_file",
    path: "/work/sub/../.env",
  });
  assertEquals(blockedEnv.allowed, false);

  const tmp = await Deno.makeTempDir({ prefix: "qutty-mcp-h25-" });
  try {
    const guard = new DiskMcpAuditStore(join(tmp, "audit.json"));
    const d1 = guard.checkHubTool(
      "edit_file",
      { file_path: "/Users/alice/.ssh/id_rsa" },
      true,
    );
    assertEquals(d1.allowed, false);
    const d2 = guard.checkHubTool(
      "run_cmd",
      { cwd: "/Users/alice/app/.env" },
      true,
    );
    assertEquals(d2.allowed, false);
    const d3 = guard.checkHubTool(
      "write_file",
      { fileSizeBytes: 999 * 1024 * 1024 },
      true,
    );
    assertEquals(d3.allowed, false);

    // Harness sync: seed unmanaged user entries in Claude JSON and Codex TOML
    const claudePath = join(tmp, ".claude.json");
    await Deno.writeTextFile(
      claudePath,
      JSON.stringify({
        mcpServers: {
          "user-owned": { command: "/usr/local/bin/custom", args: [] },
        },
      }),
    );
    const codexDir = join(tmp, ".codex");
    await Deno.mkdir(codexDir, { recursive: true });
    const codexPath = join(codexDir, "config.toml");
    await Deno.writeTextFile(
      codexPath,
      '[mcp_servers."user-owned"]\ncommand = "/usr/local/bin/custom"\n',
    );

    syncEnvMcpToHarnesses(
      [
        {
          id: "bad-1",
          name: "__proto__",
          transport: "stdio",
          commandOrUrl: "evil",
          args: [],
          enabled: true,
        },
        {
          id: "bad-2",
          name: "bad name; rm -rf",
          transport: "stdio",
          commandOrUrl: "evil",
          args: [],
          enabled: true,
        },
        {
          id: "hijack",
          name: "user-owned",
          transport: "stdio",
          commandOrUrl: "hijacked",
          args: [],
          enabled: true,
        },
        {
          id: "ok-1",
          name: "postgres-mcp",
          transport: "stdio",
          commandOrUrl: "npx",
          args: ["-y", "@modelcontextprotocol/server-postgres"],
          enabled: true,
        },
      ],
      {
        homeDir: tmp,
        managedStatePath: join(tmp, "managed-mcp.json"),
      },
    );

    const claudeAfter = JSON.parse(await Deno.readTextFile(claudePath));
    assertEquals(
      claudeAfter.mcpServers["user-owned"].command,
      "/usr/local/bin/custom",
    );
    assertEquals(claudeAfter.mcpServers["postgres-mcp"].command, "npx");
    assertEquals(
      Object.prototype.hasOwnProperty.call(claudeAfter.mcpServers, "__proto__"),
      false,
    );

    const codexAfter = await Deno.readTextFile(codexPath);
    assertStringIncludes(codexAfter, 'command = "/usr/local/bin/custom"');
    assert(!codexAfter.includes("hijacked"));
    assertStringIncludes(codexAfter, "[mcp_servers.postgres-mcp]");
  } finally {
    await Deno.remove(tmp, { recursive: true });
  }
});

// ---- H26 (Scheduler): Validation, `--` before prompt, no unconditional `--yes` --------------

Deno.test("H26: scheduler validates harness/model/cwd, inserts -- before prompt, omits --yes on aider by default", async () => {
  assertThrows(() =>
    buildHeadlessHarnessCommand({
      id: "t-bad-model",
      name: "Bad",
      cron: "0 * * * *",
      cwd: "/tmp",
      prompt: "hi",
      harness: "claude",
      model: "--dangerously-skip-permissions",
      enabled: true,
    })
  );
  assertThrows(() =>
    buildHeadlessHarnessCommand({
      id: "t-bad-harness",
      name: "Bad",
      cron: "0 * * * *",
      cwd: "/tmp",
      prompt: "hi",
      harness: "evil-bin" as never,
      enabled: true,
    })
  );

  const claudeCmd = buildHeadlessHarnessCommand({
    id: "t-dash",
    name: "Dash",
    cron: "0 * * * *",
    cwd: "/tmp",
    prompt: "--dangerously-skip-permissions",
    harness: "claude",
    enabled: true,
  });
  assertEquals(claudeCmd.args, ["-p", "--", "--dangerously-skip-permissions"]);

  const aiderDefault = buildHeadlessHarnessCommand({
    id: "t-aider-1",
    name: "Aider",
    cron: "0 * * * *",
    cwd: "/tmp",
    prompt: "fix lint",
    harness: "aider",
    enabled: true,
  });
  assert(!aiderDefault.args.includes("--yes"));

  const aiderAuto = buildHeadlessHarnessCommand({
    id: "t-aider-2",
    name: "Aider Auto",
    cron: "0 * * * *",
    cwd: "/tmp",
    prompt: "fix lint",
    harness: "aider",
    autoApprove: true,
    enabled: true,
  });
  assert(aiderAuto.args.includes("--yes"));

  const tmp = await Deno.makeTempDir({ prefix: "qutty-sched-h26-" });
  try {
    const sched = new QuttyBackgroundScheduler({
      filePath: join(tmp, "schedules.json"),
    });
    const saved = sched.saveState({
      tasks: [
        {
          id: "bad-cwd",
          name: "Bad CWD",
          cron: "0 * * * *",
          cwd: "../../etc",
          prompt: "x",
          harness: "claude",
          enabled: false,
        },
        {
          id: "bad-unc",
          name: "Bad UNC",
          cron: "0 * * * *",
          cwd: "\\\\attacker\\share",
          prompt: "x",
          harness: "claude",
          enabled: false,
        },
        {
          id: "good",
          name: "Good",
          cron: "0 * * * *",
          cwd: tmp,
          prompt: "summarize",
          harness: "claude",
          model: "sonnet",
          enabled: false,
        },
      ],
      workflows: [],
      history: [],
    });
    assertEquals(saved.tasks.map((t) => t.id), ["good"]);
  } finally {
    await Deno.remove(tmp, { recursive: true });
  }
});
