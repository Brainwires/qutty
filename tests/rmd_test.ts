import { assert, assertEquals, assertRejects } from "@std/assert";
import {
  consoleUrlFor,
  DEFAULT_RMD_SERVER,
  normalizeServerUrl,
  sanitizeRmdTile,
  wsUrlFor,
} from "../lib/rmd/client.ts";
import {
  CLIPBOARD_KIND_TEXT,
  decodeEnvelope,
  encodeBye,
  encodeClipboardText,
  encodeFileAck,
  encodeFileCancel,
  encodeFileChunk,
  encodeFileComplete,
  encodeFileOffer,
  encodeHello,
  encodeKeyEvent,
  encodeMouseButton,
  encodeMouseMove,
  encodeMouseScroll,
  encodePing,
  encodePong,
  encodeRequestKeyframe,
  encodeSelectDisplay,
  encodeSetZoom,
  encodeViewOnly,
  encodeViewportHint,
  fnv1a64,
  MOUSE_BTN_LEFT,
  PROOF_ALG_ED25519_V3,
  PROTOCOL_MAJOR,
  PROTOCOL_MINOR,
  VIDEO_CODEC_AV1,
  VIDEO_CODEC_H264,
} from "../lib/rmd/protocol.ts";
import {
  mapZoomedPoint,
  RmdFileTransferManager,
  type RmdFileTransferState,
  ViewportTileAssembler,
  zoomRect,
} from "../lib/rmd/transfer.ts";
import {
  RmdViewerSession,
  type RmdViewerState,
  supportedVideoCodecs,
} from "../lib/rmd/viewer.ts";
import { csp as homeCsp } from "../app/page.tsx";
import {
  accessProofMessage,
  deviceIdFromPublicKey,
  fingerprintFromSdp,
  sessionBinding,
  verifyHostAck,
} from "../lib/rmd/proof.ts";
import { codeToHid, domButtonToProto, modifierMask } from "../lib/rmd/input.ts";
import { RmdService } from "../desktop/rmd.ts";
import { createDemoRmd } from "../lib/rmd/demo.ts";

Deno.test("rmd client: normalizes reachmy.dev, custom HTTPS, and localhost URLs", () => {
  assertEquals(normalizeServerUrl(""), DEFAULT_RMD_SERVER);
  assertEquals(normalizeServerUrl("reachmy.dev"), DEFAULT_RMD_SERVER);
  assertEquals(normalizeServerUrl("https://reachmy.dev/"), DEFAULT_RMD_SERVER);
  assertEquals(
    normalizeServerUrl("https://app.reachmy.dev/app/"),
    DEFAULT_RMD_SERVER,
  );
  assertEquals(
    normalizeServerUrl("rmd.example.com/"),
    "https://rmd.example.com",
  );
  assertEquals(
    normalizeServerUrl("http://127.0.0.1:8080/"),
    "http://127.0.0.1:8080",
  );
  assertEquals(normalizeServerUrl("http://evil.example.com"), undefined);

  assertEquals(consoleUrlFor("reachmy.dev"), "https://app.reachmy.dev/app/");
  assertEquals(
    wsUrlFor("https://app.reachmy.dev", "tk_123"),
    "wss://app.reachmy.dev/ws?ticket=tk_123",
  );
  assertEquals(
    wsUrlFor("http://localhost:8080", "tk/a"),
    "ws://localhost:8080/ws?ticket=tk%2Fa",
  );

  assertEquals(
    sanitizeRmdTile({
      serverUrl: "reachmy.dev",
      hostId: "abc123",
      hostName: "mac-mini",
    }),
    {
      serverUrl: DEFAULT_RMD_SERVER,
      hostId: "abc123",
      hostName: "mac-mini",
    },
  );
  assertEquals(
    sanitizeRmdTile({ serverUrl: "http://insecure.test", hostId: "abc" }),
    undefined,
  );
});

Deno.test("rmd protocol: encodes envelopes cleanly and round-trips Pong, Bye, Clipboard", () => {
  const hello = encodeHello({ deviceName: "Qutty", password: "pw" });
  assert(hello.length > 8);
  assert(encodeMouseMove(0.5, 0.25).length > 8);
  assert(encodeMouseButton(MOUSE_BTN_LEFT, true, 0.2, 0.8).length > 8);
  assert(encodeMouseScroll(0, -1).length > 8);
  assert(encodeKeyEvent(0x04, true, 1).length > 8);
  assert(encodeSelectDisplay(1).length > 4);
  assert(encodeRequestKeyframe().length > 4);
  assert(encodeViewOnly(true).length > 4);

  const pong = decodeEnvelope(encodePong(123456n));
  assertEquals(pong.protocolMajor, PROTOCOL_MAJOR);
  assertEquals(pong.protocolMinor, PROTOCOL_MINOR);
  assertEquals(pong.kind, "pong");
  if (pong.kind === "pong") assertEquals(pong.tMicros, 123456n);

  const bye = decodeEnvelope(encodeBye("done"));
  assertEquals(bye.kind, "bye");
  if (bye.kind === "bye") assertEquals(bye.reason, "done");

  const clip = decodeEnvelope(encodeClipboardText("hello world", 7n, 42n));
  assertEquals(clip.kind, "clipboard");
  if (clip.kind === "clipboard") {
    assertEquals(clip.clipboardKind, CLIPBOARD_KIND_TEXT);
    assertEquals(new TextDecoder().decode(clip.data), "hello world");
    assertEquals(clip.seq, 7n);
    assertEquals(clip.originHash, 42n);
  }
});

Deno.test("rmd proof: verifies Ed25519 v3 host proof bound to DTLS fingerprints and rejects mismatches", async () => {
  const hostFp = fingerprintFromSdp(
    "v=0\r\na=fingerprint:sha-256 aa:bb:cc:dd\r\n",
  );
  const viewerFp = fingerprintFromSdp(
    "v=0\r\na=fingerprint:sha-256 11:22:33:44\r\n",
  );
  assertEquals(hostFp, "SHA-256 AA:BB:CC:DD");
  assertEquals(viewerFp, "SHA-256 11:22:33:44");
  const binding = await sessionBinding(viewerFp!, hostFp!);
  assertEquals(binding.length, 32);

  const kp = await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
    "sign",
    "verify",
  ]) as CryptoKeyPair;
  const pubKey = new Uint8Array(
    await crypto.subtle.exportKey("raw", kp.publicKey),
  );
  const deviceId = await deviceIdFromPublicKey(pubKey);
  const msg = accessProofMessage(pubKey, 2, binding);
  const sig = new Uint8Array(
    await crypto.subtle.sign(
      { name: "Ed25519" },
      kp.privateKey,
      msg as BufferSource,
    ),
  );

  const ack = {
    accepted: true,
    reason: "",
    deviceName: "studio-mac",
    features: 1n,
    hostPublicKey: pubKey,
    hostProof: sig,
    videoCodec: 1,
    passwordRequired: false,
    hostProofAlg: PROOF_ALG_ED25519_V3,
  };

  // First use verifies and pins
  const ok1 = await verifyHostAck({
    ack,
    binding,
    expectedDeviceId: deviceId,
  });
  assertEquals(ok1.ok, true);
  if (ok1.ok) {
    assertEquals(ok1.firstUse, true);
    assertEquals(ok1.deviceId, deviceId);
    assertEquals(ok1.sas.length, 6);

    // Matching pin succeeds without firstUse
    const ok2 = await verifyHostAck({
      ack,
      binding,
      expectedDeviceId: deviceId,
      pinnedPublicKeyHex: ok1.publicKeyHex,
    });
    assertEquals(ok2.ok, true);
    if (ok2.ok) assertEquals(ok2.firstUse, false);
  }

  // Wrong pin is refused
  const badPin = await verifyHostAck({
    ack,
    binding,
    expectedDeviceId: deviceId,
    pinnedPublicKeyHex: "00".repeat(32),
  });
  assertEquals(badPin.ok, false);

  // Wrong expected device_id is refused
  const badId = await verifyHostAck({
    ack,
    binding,
    expectedDeviceId: "deadbeef".repeat(4),
  });
  assertEquals(badId.ok, false);

  // Tampered proof is refused
  const badSig = sig.slice();
  badSig[0] ^= 0xff;
  const badVerify = await verifyHostAck({
    ack: { ...ack, hostProof: badSig },
    binding,
    expectedDeviceId: deviceId,
  });
  assertEquals(badVerify.ok, false);
});

Deno.test("rmd input: maps browser keys, modifiers, and mouse buttons to HID/protocol values", () => {
  assertEquals(codeToHid("KeyA"), 0x04);
  assertEquals(codeToHid("Enter"), 0x28);
  assertEquals(codeToHid("MetaLeft"), 0xE3);
  assertEquals(codeToHid("UnknownKey"), undefined);
  assertEquals(domButtonToProto(0), 1);
  assertEquals(domButtonToProto(2), 2);
  assertEquals(
    modifierMask({
      shiftKey: true,
      ctrlKey: true,
      altKey: false,
      metaKey: true,
      capsLock: false,
    }),
    1 | 2 | 8,
  );
});

Deno.test("RmdService: authenticates via curl config file (no creds in argv) and calls devices/ice/ws-ticket", async () => {
  const tmp = Deno.makeTempDirSync({ prefix: "qutty-rmd-test-" });
  const seenArgvs: string[][] = [];
  const fakeRunner = {
    run(_program: string, args: string[]) {
      seenArgvs.push(args);
      const cfgIdx = args.indexOf("--config");
      const cfg = cfgIdx >= 0 ? Deno.readTextFileSync(args[cfgIdx + 1]) : "";
      if (cfg.includes("/api/login")) {
        return Promise.resolve({
          code: 0,
          out:
            '{"session":"sess_secret","username":"alice"}\n__QUTTY_HTTP_STATUS__:200',
        });
      }
      if (cfg.includes("/api/devices")) {
        assert(cfg.includes("Authorization: Bearer sess_secret"));
        return Promise.resolve({
          code: 0,
          out:
            '[{"device_id":"abc123","name":"mac","public_key":"pk","role":"host","created_at":1,"last_seen":2,"key_bound":true}]\n__QUTTY_HTTP_STATUS__:200',
        });
      }
      if (cfg.includes("/api/ice")) {
        return Promise.resolve({
          code: 0,
          out:
            '{"ice_servers":[{"urls":"stun:stun.example:3478"}]}\n__QUTTY_HTTP_STATUS__:200',
        });
      }
      if (cfg.includes("/api/ws-ticket")) {
        return Promise.resolve({
          code: 0,
          out: '{"ticket":"ws_tok_1"}\n__QUTTY_HTTP_STATUS__:200',
        });
      }
      return Promise.resolve({ code: 0, out: "{}\n__QUTTY_HTTP_STATUS__:200" });
    },
  };

  try {
    const svc = new RmdService({
      runner: fakeRunner,
      find: () => Promise.resolve("/usr/bin/curl"),
      tempDir: tmp,
    });
    assertEquals((await svc.session()).signedIn, false);
    const st = await svc.login({
      username: "alice",
      password: "secret-password",
    });
    assertEquals(st, {
      serverUrl: DEFAULT_RMD_SERVER,
      signedIn: true,
      username: "alice",
    });
    // Ensure password and session token never appeared in curl argv
    for (const argv of seenArgvs) {
      assert(!argv.join(" ").includes("secret-password"));
      assert(!argv.join(" ").includes("sess_secret"));
    }
    const devices = await svc.devices();
    assertEquals(devices.length, 1);
    assertEquals(devices[0].name, "mac");

    const ice = await svc.ice();
    assertEquals(ice.ice_servers.length, 1);

    const ticket = await svc.wsTicket();
    assertEquals(ticket.ticket, "ws_tok_1");

    await svc.logout();
    assertEquals((await svc.session()).signedIn, false);
    await assertRejects(() => svc.devices(), Error, "Not signed in");
  } finally {
    Deno.removeSync(tmp, { recursive: true });
  }
});

Deno.test("createDemoRmd: supports login, device management, ice, and ws-ticket", async () => {
  const demo = createDemoRmd();
  assertEquals((await demo.rmdSession()).signedIn, false);
  await demo.rmdLogin({ username: "dev", password: "pw" });
  const list = await demo.rmdDevices();
  assert(list.length >= 2);
  await demo.rmdRenameDevice({
    deviceId: list[0].device_id,
    name: "renamed-mac",
  });
  const after = await demo.rmdDevices();
  assertEquals(after[0].name, "renamed-mac");
  assert((await demo.rmdIce()).ice_servers.length >= 1);
  assertEquals((await demo.rmdWsTicket()).ticket, "demo-ws-ticket");
});

Deno.test("rmd viewer: home page CSP allows wss: and loopback ws: for signaling", () => {
  assert(
    homeCsp.connectSrc.includes("wss:"),
    "home CSP connectSrc must include wss: for ReachMyDevice signaling",
  );
  assert(homeCsp.connectSrc.includes("ws://localhost:*"));
  assert(homeCsp.connectSrc.includes("ws://127.0.0.1:*"));
});

Deno.test("rmd viewer: advertises AV1 only when WebRTC receiver reports video/av1", () => {
  assertEquals(supportedVideoCodecs([]), [VIDEO_CODEC_H264]);
  assertEquals(supportedVideoCodecs([{ mimeType: "video/H264" }]), [
    VIDEO_CODEC_H264,
  ]);
  assertEquals(
    supportedVideoCodecs([{ mimeType: "video/H264" }, {
      mimeType: "video/AV1",
    }]),
    [VIDEO_CODEC_AV1, VIDEO_CODEC_H264],
  );
});

Deno.test("rmd viewer: buffers early ICE candidates, handles pre-open data channels, and surfaces WebSocket errors", async () => {
  const origPC = globalThis.RTCPeerConnection;
  const origWS = globalThis.WebSocket;

  try {
    // 1. Synchronous WebSocket throw (e.g. CSP) transitions to disconnected instead of rejecting.
    class FakePC {
      connectionState = "new";
      iceConnectionState = "new";
      localDescription: { type: string; sdp: string } | null = null;
      ontrack: unknown;
      onicecandidate: unknown;
      ondatachannel: ((ev: { channel: FakeDC }) => void) | null = null;
      onconnectionstatechange: (() => void) | null = null;
      oniceconnectionstatechange: (() => void) | null = null;
      remoteSet = false;
      addedCandidates: string[] = [];
      #resolveRemote?: () => void;
      remoteGate = new Promise<void>((r) => this.#resolveRemote = r);
      releaseRemote() {
        this.#resolveRemote?.();
      }
      async setRemoteDescription() {
        await this.remoteGate;
        this.remoteSet = true;
      }
      createAnswer() {
        return Promise.resolve({
          type: "answer",
          sdp: "v=0\r\na=fingerprint:sha-256 11:22:33:44\r\n",
        });
      }
      setLocalDescription(d: { type: string; sdp: string }) {
        this.localDescription = d;
        return Promise.resolve();
      }
      addIceCandidate(c: { candidate: string }) {
        if (!this.remoteSet) {
          return Promise.reject(new Error("InvalidStateError"));
        }
        this.addedCandidates.push(c.candidate);
        return Promise.resolve();
      }
      close() {}
    }

    class FakeDC {
      binaryType = "";
      readyState = "open";
      sent: Uint8Array[] = [];
      onopen: (() => void) | null = null;
      onmessage: ((ev: { data: unknown }) => void) | null = null;
      send(data: Uint8Array) {
        this.sent.push(data);
      }
      close() {}
    }

    let lastPC: FakePC | null = null;
    let lastWS: FakeWS | null = null;

    class FakeWS {
      static readonly OPEN = 1;
      readyState = 1;
      onopen: (() => void) | null = null;
      onmessage: ((ev: { data: string }) => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: ((ev: { code: number; reason: string }) => void) | null = null;
      sent: string[] = [];
      constructor(_url: string) {
        lastWS = this;
      }
      send(s: string) {
        this.sent.push(s);
      }
      close() {}
    }

    (globalThis as unknown as Record<string, unknown>).RTCPeerConnection = class
      extends FakePC {
      constructor() {
        super();
        lastPC = this;
      }
    };
    (globalThis as unknown as Record<string, unknown>).WebSocket = class {
      constructor() {
        throw new Error("Blocked by CSP");
      }
    };

    const states1: RmdViewerState[] = [];
    const video = {
      srcObject: null,
      play: () => Promise.resolve(),
    } as unknown as HTMLVideoElement;
    const transport = {
      fetchIce: () =>
        Promise.resolve({ ice_servers: [{ urls: "stun:stun.test:3478" }] }),
      mintWsTicket: () => Promise.resolve({ ticket: "tk1" }),
    };

    const s1 = new RmdViewerSession({
      serverUrl: DEFAULT_RMD_SERVER,
      hostId: "host1",
      transport,
      video,
      onState: (st) => states1.push(st),
    });
    await s1.start();
    assertEquals(states1.at(-1)?.phase, "disconnected");
    assert(states1.at(-1)?.error?.includes("Blocked by CSP"));

    // 2. Early candidate buffered until setRemoteDescription resolves, and pre-open DC sends Hello.
    (globalThis as unknown as Record<string, unknown>).WebSocket = FakeWS;
    const states2: RmdViewerState[] = [];
    const s2 = new RmdViewerSession({
      serverUrl: DEFAULT_RMD_SERVER,
      hostId: "host1",
      transport,
      video,
      onState: (st) => states2.push(st),
    });
    await s2.start();
    assert(lastWS !== null && lastPC !== null);
    const ws = lastWS as FakeWS;
    const pc = lastPC as FakePC;

    ws.onopen?.();
    // Send offer (which blocks on remoteGate) AND an ICE candidate right behind it.
    ws.onmessage?.({
      data: JSON.stringify({
        from: "host1",
        payload: {
          kind: "signal",
          msg: {
            type: "offer",
            data: JSON.stringify({
              type: "offer",
              sdp: "v=0\r\na=fingerprint:sha-256 aa:bb:cc:dd\r\n",
            }),
          },
        },
      }),
    });
    ws.onmessage?.({
      data: JSON.stringify({
        from: "host1",
        payload: {
          kind: "signal",
          msg: {
            type: "candidate",
            data: "candidate:1 1 udp 1 1.2.3.4 9 typ host",
          },
        },
      }),
    });

    // Candidate must not fail before setRemoteDescription resolves; once released, it flushes.
    pc.releaseRemote();
    await new Promise((r) => setTimeout(r, 30));
    assertEquals(pc.addedCandidates, [
      "candidate:1 1 udp 1 1.2.3.4 9 typ host",
    ]);

    // Pre-open data channel (WKWebView behavior) immediately sends Hello without needing onopen.
    const dc = new FakeDC();
    pc.ondatachannel?.({ channel: dc });
    assertEquals(dc.sent.length, 1);
    assertEquals(states2.at(-1)?.phase, "verifying");

    // Socket close before connected surfaces an error.
    ws.onclose?.({ code: 1006, reason: "" });
    assertEquals(states2.at(-1)?.phase, "disconnected");
    assert(states2.at(-1)?.error?.includes("1006"));
    s2.close();
  } finally {
    (globalThis as unknown as Record<string, unknown>).RTCPeerConnection =
      origPC;
    (globalThis as unknown as Record<string, unknown>).WebSocket = origWS;
  }
});

Deno.test("rmd v1.9 protocol: encodes/decodes Ping, FileTransfer, SetZoom, ViewportHint, and fnv1a64", () => {
  assertEquals(PROTOCOL_MINOR, 9);
  const ping = decodeEnvelope(encodePing(987654n));
  assertEquals(ping.kind, "ping");
  if (ping.kind === "ping") assertEquals(ping.tMicros, 987654n);

  const offer = decodeEnvelope(encodeFileOffer({
    transferId: "tx-1",
    name: "report.pdf",
    size: 4096n,
    mime: "application/pdf",
  }));
  assertEquals(offer.kind, "fileOffer");
  if (offer.kind === "fileOffer") {
    assertEquals(offer.offer.transferId, "tx-1");
    assertEquals(offer.offer.name, "report.pdf");
    assertEquals(offer.offer.size, 4096n);
  }

  const chunk = decodeEnvelope(encodeFileChunk({
    transferId: "tx-1",
    offset: 16n,
    data: new Uint8Array([1, 2, 3, 4]),
  }));
  assertEquals(chunk.kind, "fileChunk");
  if (chunk.kind === "fileChunk") {
    assertEquals(chunk.chunk.offset, 16n);
    assertEquals(chunk.chunk.data, new Uint8Array([1, 2, 3, 4]));
  }

  const ack = decodeEnvelope(
    encodeFileAck({ transferId: "tx-1", offset: 20n }),
  );
  assertEquals(ack.kind, "fileAck");
  if (ack.kind === "fileAck") assertEquals(ack.ack.offset, 20n);

  const complete = decodeEnvelope(encodeFileComplete({
    transferId: "tx-1",
    sha256: new Uint8Array(32).fill(0xab),
  }));
  assertEquals(complete.kind, "fileComplete");
  if (complete.kind === "fileComplete") {
    assertEquals(complete.complete.sha256.length, 32);
  }

  const cancel = decodeEnvelope(encodeFileCancel({
    transferId: "tx-1",
    reason: "user cancelled",
  }));
  assertEquals(cancel.kind, "fileCancel");
  if (cancel.kind === "fileCancel") {
    assertEquals(cancel.cancel.reason, "user cancelled");
  }

  assert(encodeSetZoom({ x: 0.25, y: 0.25, w: 0.5, h: 0.5 }).length > 10);
  assert(
    encodeViewportHint({
      x: 0.1,
      y: 0.2,
      w: 0.5,
      h: 0.5,
      maxWidth: 1200,
      maxHeight: 800,
      seq: 3n,
    }).length > 10,
  );
  assert(fnv1a64(new TextEncoder().encode("abc")) !== 0n);
});

Deno.test("rmd v1.9 transfer: ViewportTileAssembler, zoom math, and SHA-256 E2E file transfer", async () => {
  const rect = zoomRect(2, 0.5, 0.5);
  assertEquals(rect, { x: 0.25, y: 0.25, w: 0.5, h: 0.5 });
  assertEquals(mapZoomedPoint({ x: 0.5, y: 0.5 }, rect), { x: 0.5, y: 0.5 });
  assertEquals(mapZoomedPoint({ x: 0, y: 1 }, rect), { x: 0.25, y: 0.75 });

  // Multi-chunk PNG viewport tile assembly + CLEAR signal.
  const assembler = new ViewportTileAssembler();
  const r1 = assembler.push({
    x: 0.25,
    y: 0.25,
    w: 0.5,
    h: 0.5,
    width: 800,
    height: 600,
    seq: 2n,
    tileId: 1,
    chunkIndex: 1,
    totalChunks: 2,
    data: new Uint8Array([3, 4]),
  });
  assertEquals(r1.kind, "pending");
  const r2 = assembler.push({
    x: 0.25,
    y: 0.25,
    w: 0.5,
    h: 0.5,
    width: 800,
    height: 600,
    seq: 2n,
    tileId: 1,
    chunkIndex: 0,
    totalChunks: 2,
    data: new Uint8Array([1, 2]),
  });
  assertEquals(r2.kind, "tile");
  if (r2.kind === "tile") {
    assertEquals(r2.tile.png, new Uint8Array([1, 2, 3, 4]));
  }
  const cleared = assembler.push({
    x: 0,
    y: 0,
    w: 0,
    h: 0,
    width: 0,
    height: 0,
    seq: 3n,
    tileId: 0,
    chunkIndex: 0,
    totalChunks: 0,
    data: new Uint8Array(0),
  });
  assertEquals(cleared.kind, "clear");

  // Full E2E upload <-> download loopback with SHA-256 verification.
  const payload = new TextEncoder().encode(
    "Hello ReachMyDevice v1.9 E2E file!",
  );
  let downloaded: { name: string; data: Uint8Array } | undefined;
  let senderStates: RmdFileTransferState[] = [];
  let receiverStates: RmdFileTransferState[] = [];

  const queue: { to: "sender" | "receiver"; bytes: Uint8Array }[] = [];
  const sender = new RmdFileTransferManager({
    send: (bytes) => queue.push({ to: "receiver", bytes }),
    onChange: (s) => senderStates = s,
  });
  const receiver = new RmdFileTransferManager({
    send: (bytes) => queue.push({ to: "sender", bytes }),
    onChange: (s) => receiverStates = s,
    onDownloadComplete: (f) => downloaded = f,
  });

  await sender.startUpload({
    name: "hello.txt",
    mime: "text/plain",
    data: payload,
  });

  while (queue.length > 0) {
    const frame = queue.shift()!;
    const env = decodeEnvelope(frame.bytes);
    const target = frame.to === "receiver" ? receiver : sender;
    if (env.kind === "fileOffer") target.handleOffer(env.offer);
    else if (env.kind === "fileAck") target.handleAck(env.ack);
    else if (env.kind === "fileChunk") target.handleChunk(env.chunk);
    else if (env.kind === "fileComplete") {
      await target.handleComplete(env.complete);
    }
  }

  assertEquals(downloaded?.name, "hello.txt");
  assertEquals(downloaded?.data, payload);
  assertEquals(senderStates.at(-1)?.status, "done");
  assertEquals(receiverStates.at(-1)?.status, "done");
});

Deno.test("RmdService: persists sessions and host passwords across restarts via OS Keychain", async () => {
  const bag = new Map<string, string>();
  const secrets = {
    get: (k: string) => Promise.resolve(bag.get(k) ?? null),
    set: (k: string, v: string) => {
      bag.set(k, v);
      return Promise.resolve();
    },
    delete: (k: string) => {
      bag.delete(k);
      return Promise.resolve();
    },
  };
  const tmp = Deno.makeTempDirSync({ prefix: "qutty-rmd-kc-" });
  const fakeRunner = {
    run() {
      return Promise.resolve({
        code: 0,
        out:
          '{"session":"persisted_tok","username":"bob"}\n__QUTTY_HTTP_STATUS__:200',
      });
    },
  };
  try {
    const svc1 = new RmdService({
      runner: fakeRunner,
      find: () => Promise.resolve("/usr/bin/curl"),
      tempDir: tmp,
      secrets,
    });
    await svc1.login({ username: "bob", password: "pw" });
    await svc1.saveHostPassword({
      deviceId: "host-99",
      password: "host-secret",
    });

    // Simulate app restart with a fresh RmdService sharing the same OS Keychain.
    const svc2 = new RmdService({
      runner: fakeRunner,
      find: () => Promise.resolve("/usr/bin/curl"),
      tempDir: tmp,
      secrets,
    });
    const restored = await svc2.session();
    assertEquals(restored, {
      serverUrl: DEFAULT_RMD_SERVER,
      signedIn: true,
      username: "bob",
    });
    assertEquals(
      await svc2.getHostPassword({ deviceId: "host-99" }),
      "host-secret",
    );

    await svc2.clearHostPassword({ deviceId: "host-99" });
    assertEquals(await svc2.getHostPassword({ deviceId: "host-99" }), null);

    await svc2.logout();
    assertEquals((await svc2.session()).signedIn, false);
  } finally {
    Deno.removeSync(tmp, { recursive: true });
  }
});

Deno.test("C8 RmdService security: blocks curl --config newline injection, validates session tokens, disables redirects, uses private temp dir", async () => {
  const tmp = Deno.makeTempDirSync({ prefix: "qutty-rmd-sec-" });
  const seenArgvs: string[][] = [];
  let nextResponse =
    '{"session":"bad\\"\\noutput = /tmp/pwned","username":"evil"}\n__QUTTY_HTTP_STATUS__:200';
  const fakeRunner = {
    run(_program: string, args: string[]) {
      seenArgvs.push(args);
      return Promise.resolve({ code: 0, out: nextResponse });
    },
  };
  try {
    // 1. Login rejects malicious server session token containing newlines/quotes.
    const svc = new RmdService({
      runner: fakeRunner,
      find: () => Promise.resolve("/usr/bin/curl"),
      tempDir: tmp,
    });
    await assertRejects(
      () => svc.login({ username: "alice", password: "pw" }),
      Error,
      "invalid session token",
    );
    // Remote HTTPS call uses --proto =https and --max-redirs 0 (never -L).
    assertEquals(seenArgvs[0].includes("-L"), false);
    assertEquals(seenArgvs[0][seenArgvs[0].indexOf("--proto") + 1], "=https");
    assertEquals(
      seenArgvs[0][seenArgvs[0].indexOf("--max-redirs") + 1],
      "0",
    );

    // 2. Loopback dev server allows =http,https while still disabling redirects.
    nextResponse =
      '{"session":"good_tok-1.2+3/4=","username":"alice"}\n__QUTTY_HTTP_STATUS__:200';
    await svc.login({
      serverUrl: "http://127.0.0.1:8080",
      username: "alice",
      password: "pw",
    });
    assertEquals(seenArgvs[1].includes("-L"), false);
    assertEquals(
      seenArgvs[1][seenArgvs[1].indexOf("--proto") + 1],
      "=http,https",
    );
    assertEquals(
      seenArgvs[1][seenArgvs[1].indexOf("--max-redirs") + 1],
      "0",
    );

    // 3. Poisoned keychain session containing newlines is ignored by #loadSession().
    const poisonedBag = new Map<string, string>([
      [
        `rmd:session:${DEFAULT_RMD_SERVER}`,
        JSON.stringify({
          token: 'tok"\nurl = "file:///etc/passwd',
          username: "mallory",
        }),
      ],
    ]);
    const svcPoison = new RmdService({
      runner: fakeRunner,
      find: () => Promise.resolve("/usr/bin/curl"),
      tempDir: tmp,
      secrets: {
        get: (k) => Promise.resolve(poisonedBag.get(k) ?? null),
        set: () => Promise.resolve(),
        delete: () => Promise.resolve(),
      },
    });
    assertEquals((await svcPoison.session()).signedIn, false);
    await assertRejects(() => svcPoison.devices(), Error, "Not signed in");

    // 4. curlQuote itself rejects newlines/NULs (e.g. malicious tempDir/bodyPath).
    const svcBadDir = new RmdService({
      runner: fakeRunner,
      find: () => Promise.resolve("/usr/bin/curl"),
      tempDir: `${tmp}\noutput = /tmp/pwned`,
    });
    await assertRejects(
      () => svcBadDir.login({ username: "alice", password: "pw" }),
      Error,
      "newlines",
    );

    // 5. Default tempDir (omitted) uses privateUserDir() (not bare /tmp).
    let seenCfgPath = "";
    const svcDefaultDir = new RmdService({
      runner: {
        run(_p, args) {
          seenCfgPath = args[args.indexOf("--config") + 1] ?? "";
          return Promise.resolve({
            code: 0,
            out:
              '{"session":"clean_token","username":"bob"}\n__QUTTY_HTTP_STATUS__:200',
          });
        },
      },
      find: () => Promise.resolve("/usr/bin/curl"),
    });
    await svcDefaultDir.login({ username: "bob", password: "pw" });
    assert(
      seenCfgPath.includes("qutty-"),
      `expected config in private user dir, got ${seenCfgPath}`,
    );
  } finally {
    Deno.removeSync(tmp, { recursive: true });
  }
});
