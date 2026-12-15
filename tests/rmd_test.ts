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
  encodeHello,
  encodeKeyEvent,
  encodeMouseButton,
  encodeMouseMove,
  encodeMouseScroll,
  encodePong,
  encodeRequestKeyframe,
  encodeSelectDisplay,
  encodeViewOnly,
  MOUSE_BTN_LEFT,
  PROOF_ALG_ED25519_V3,
  PROTOCOL_MAJOR,
  PROTOCOL_MINOR,
  VIDEO_CODEC_AV1,
  VIDEO_CODEC_H264,
} from "../lib/rmd/protocol.ts";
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
    assertEquals(svc.session().signedIn, false);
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

    svc.logout();
    assertEquals(svc.session().signedIn, false);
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
