import { assert, assertEquals } from "@std/assert";
import {
  decodeZrleRect,
  tryDecodeTightRect,
  ZlibInflateStream,
} from "../lib/remote/rfb-encodings.ts";
import {
  RFB_ENC_TIGHT,
  RFB_ENC_ZRLE,
  RFB_SEC_VENCRYPT,
  RfbClient,
  VENCRYPT_TLS_NONE,
  VENCRYPT_X509_VNC,
} from "../lib/remote/rfb.ts";
import {
  buildRdpClientCoreData,
  buildRdpConnectionRequest,
  parseRdpConnectionConfirm,
  parseRdpQuickTarget,
  RDP_PROTO_HYBRID,
  RDP_PROTO_SSL,
} from "../lib/remote/rdp-protocol.ts";
import { rdpTitle, sanitizeRdpTile } from "../lib/remote/store.ts";
import { RemoteService } from "../desktop/remote.ts";
import type { RawTcpConn } from "../desktop/tcp-client.ts";

async function zlibCompress(raw: Uint8Array): Promise<Uint8Array> {
  const copy = new Uint8Array(raw.byteLength);
  copy.set(raw);
  const stream = new Blob([copy])
    .stream()
    .pipeThrough(new CompressionStream("deflate"));
  const ab = await new Response(stream).arrayBuffer();
  return new Uint8Array(ab);
}

function encodeCompactLen(n: number): number[] {
  const out: number[] = [];
  if (n < 0x80) {
    out.push(n);
  } else if (n < 0x4000) {
    out.push((n & 0x7f) | 0x80, (n >> 7) & 0x7f);
  } else {
    out.push((n & 0x7f) | 0x80, ((n >> 7) & 0x7f) | 0x80, (n >> 14) & 0xff);
  }
  return out;
}

Deno.test("ZlibInflateStream: decompresses real DEFLATE (fixed/dynamic + LZ77) and Z_SYNC_FLUSH chunks", async () => {
  const text = "Qutty VNC ZRLE & Tight stream test! ".repeat(64);
  const raw = new TextEncoder().encode(text);
  const compressed = await zlibCompress(raw);

  const z = new ZlibInflateStream();
  const out = z.inflate(compressed);
  assertEquals(out, raw);

  // Persistent Z_SYNC_FLUSH stored blocks across two rectangles without repeating zlib header
  const z2 = new ZlibInflateStream();
  // Header 0x78 0x01 + non-final stored block "ABC" + empty Z_SYNC_FLUSH block
  const rect1 = new Uint8Array([
    0x78,
    0x01,
    0x00,
    0x03,
    0x00,
    0xfc,
    0xff,
    65,
    66,
    67,
    0x00,
    0x00,
    0x00,
    0xff,
    0xff,
  ]);
  const rect2 = new Uint8Array([
    0x00,
    0x02,
    0x00,
    0xfd,
    0xff,
    68,
    69,
    0x00,
    0x00,
    0x00,
    0xff,
    0xff,
  ]);
  assertEquals(new TextDecoder().decode(z2.inflate(rect1)), "ABC");
  assertEquals(new TextDecoder().decode(z2.inflate(rect2)), "DE");
});

Deno.test("ZRLE decoder: handles Solid, Raw, Packed Palette, Plain RLE, and Palette RLE tiles", () => {
  // 1. Solid tile (2x2)
  const solid = decodeZrleRect(new Uint8Array([1, 10, 20, 30]), 2, 2);
  assertEquals([...solid.slice(0, 4)], [10, 20, 30, 255]);
  assertEquals([...solid.slice(12, 16)], [10, 20, 30, 255]);

  // 2. Raw tile (2x1)
  const raw = decodeZrleRect(
    new Uint8Array([0, 1, 2, 3, 4, 5, 6]),
    2,
    1,
  );
  assertEquals([...raw], [1, 2, 3, 255, 4, 5, 6, 255]);

  // 3. Packed 1-bit palette (2 colors, 4x1: indices 0, 1, 1, 0 -> 0b0110_0000 = 0x60)
  const pal = decodeZrleRect(
    new Uint8Array([2, 255, 0, 0, 0, 255, 0, 0x60]),
    4,
    1,
  );
  assertEquals([...pal.slice(0, 4)], [255, 0, 0, 255]);
  assertEquals([...pal.slice(4, 8)], [0, 255, 0, 255]);
  assertEquals([...pal.slice(8, 12)], [0, 255, 0, 255]);
  assertEquals([...pal.slice(12, 16)], [255, 0, 0, 255]);

  // 4. Plain RLE (sub=128): 3 pixels of (9, 8, 7) -> runByte = 2 (run = 1 + 2 = 3)
  const prle = decodeZrleRect(
    new Uint8Array([128, 9, 8, 7, 2]),
    3,
    1,
  );
  assertEquals([...prle.slice(8, 12)], [9, 8, 7, 255]);

  // 5. Palette RLE (sub=130 -> 2 colors): single idx 0, then run of 2 of idx 1 (0x81, 1)
  const palRle = decodeZrleRect(
    new Uint8Array([130, 10, 11, 12, 20, 21, 22, 0x00, 0x81, 1]),
    3,
    1,
  );
  assertEquals([...palRle.slice(0, 4)], [10, 11, 12, 255]);
  assertEquals([...palRle.slice(4, 8)], [20, 21, 22, 255]);
  assertEquals([...palRle.slice(8, 12)], [20, 21, 22, 255]);
});

Deno.test("Tight decoder: handles Fill, JPEG, Basic Copy, Palette, Gradient, and partial chunk buffering", async () => {
  const streams = [
    new ZlibInflateStream(),
    new ZlibInflateStream(),
    new ZlibInflateStream(),
    new ZlibInflateStream(),
  ];

  // 1. Fill (0x80)
  assertEquals(
    tryDecodeTightRect(new Uint8Array([0x80, 11, 22]), 2, 2, streams).kind,
    "need_more",
  );
  const fillRes = tryDecodeTightRect(
    new Uint8Array([0x80, 11, 22, 33]),
    2,
    2,
    streams,
  );
  assertEquals(fillRes.kind, "rgba");
  if (fillRes.kind === "rgba") {
    assertEquals(fillRes.consumed, 4);
    assertEquals([...fillRes.rgba.slice(0, 4)], [11, 22, 33, 255]);
  }

  // 2. JPEG (0x90)
  const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
  const jpegBuf = new Uint8Array([
    0x90,
    ...encodeCompactLen(fakeJpeg.length),
    ...fakeJpeg,
  ]);
  const jpegRes = tryDecodeTightRect(jpegBuf, 16, 16, streams);
  assertEquals(jpegRes.kind, "image");
  if (jpegRes.kind === "image") {
    assertEquals(jpegRes.mime, "image/jpeg");
    assertEquals(jpegRes.bytes, fakeJpeg);
  }

  // 3. Basic Copy (uncompressed < 12 bytes: 2x1 = 6 bytes)
  const copyRes = tryDecodeTightRect(
    new Uint8Array([0x00, 100, 150, 200, 10, 20, 30]),
    2,
    1,
    streams,
  );
  assertEquals(copyRes.kind, "rgba");
  if (copyRes.kind === "rgba") {
    assertEquals([...copyRes.rgba], [100, 150, 200, 255, 10, 20, 30, 255]);
  }

  // 4. Basic Palette (ctl=0x40 explicit filter, filter=1, numColors=2 (byte=1), zlib compressed for 8x12=12 bytes)
  const palRaw = new Uint8Array(12).fill(0xaa); // alternating 1,0,1,0...
  const palZlib = await zlibCompress(palRaw);
  const palPkt = new Uint8Array([
    0x41, // basic stream 0, explicit filter, reset stream 0
    0x01, // palette filter
    0x01, // 2 colors
    0,
    0,
    0, // color 0
    255,
    255,
    255, // color 1
    ...encodeCompactLen(palZlib.length),
    ...palZlib,
  ]);
  // Truncated packet returns need_more without corrupting stream 0
  assertEquals(
    tryDecodeTightRect(palPkt.subarray(0, palPkt.length - 2), 8, 12, streams)
      .kind,
    "need_more",
  );
  const palRes = tryDecodeTightRect(palPkt, 8, 12, streams);
  assertEquals(palRes.kind, "rgba");
  if (palRes.kind === "rgba") {
    assertEquals([...palRes.rgba.slice(0, 4)], [255, 255, 255, 255]); // bit 7 = 1
    assertEquals([...palRes.rgba.slice(4, 8)], [0, 0, 0, 255]); // bit 6 = 0
  }

  // 5. Gradient filter (ctl=0x40, filter=2, 2x1 = 6 bytes uncompressed):
  // pixel(0,0) = (10,20,30); pixel(1,0) delta = (5,10,15) -> (15,30,45)
  const gradRes = tryDecodeTightRect(
    new Uint8Array([0x40, 0x02, 10, 20, 30, 5, 10, 15]),
    2,
    1,
    streams,
  );
  assertEquals(gradRes.kind, "rgba");
  if (gradRes.kind === "rgba") {
    assertEquals([...gradRes.rgba], [10, 20, 30, 255, 15, 30, 45, 255]);
  }
});

Deno.test("RfbClient: negotiates VeNCrypt 0.2 TLS and decodes ZRLE & Tight rectangles end-to-end", async () => {
  const sent: Uint8Array[] = [];
  let tlsStarted = "";
  let tlsActive = "";
  const encodingsSeen: string[] = [];
  const rects: Array<
    { x: number; y: number; r: number; g: number; b: number }
  > = [];

  const client = new RfbClient({
    callbacks: {
      send: (b) => sent.push(b),
      onStartTls: (_sub, label) => {
        tlsStarted = label;
        client.completeTlsUpgrade();
      },
      onTlsActive: (label) => {
        tlsActive = label;
      },
      onEncodingUsed: (name) => {
        encodingsSeen.push(name);
      },
      onRawRect: (x, y, _w, _h, rgba) => {
        rects.push({ x, y, r: rgba[0], g: rgba[1], b: rgba[2] });
      },
    },
  });

  // RFB 3.8 + VeNCrypt 0.2 + TLSNone (257)
  client.feed(new TextEncoder().encode("RFB 003.008\n"));
  client.feed(new Uint8Array([1, RFB_SEC_VENCRYPT]));
  assertEquals(sent.at(-1), new Uint8Array([RFB_SEC_VENCRYPT]));

  // VeNCrypt server version 0.2
  client.feed(new Uint8Array([0, 2]));
  assertEquals(sent.at(-1), new Uint8Array([0, 2]));

  // VeNCrypt status=0, count=2: [X509_VNC, TLS_NONE]
  const subBuf = new Uint8Array(2 + 8);
  const sdv = new DataView(subBuf.buffer);
  subBuf[0] = 0;
  subBuf[1] = 2;
  sdv.setUint32(2, VENCRYPT_X509_VNC, false);
  sdv.setUint32(6, VENCRYPT_TLS_NONE, false);
  client.feed(subBuf);

  // Client selects X509_VNC (higher preference than TLS_NONE)
  const chosenSub = new DataView(sent.at(-1)!.buffer).getUint32(0, false);
  assertEquals(chosenSub, VENCRYPT_X509_VNC);

  // Ack=1 -> triggers onStartTls -> completeTlsUpgrade -> enters sec_challenge
  client.feed(new Uint8Array([1]));
  assert(tlsStarted.includes("X509"));
  assert(tlsActive.includes("X509"));
  assertEquals(client.tlsActive, true);

  // VNC auth challenge over TLS
  client.feed(new Uint8Array(16).fill(0x22));
  assertEquals(client.phase, "password");
  client.submitPassword("tls-secret");
  // SecurityResult OK
  client.feed(new Uint8Array([0, 0, 0, 0]));

  // ServerInit 4x4 "TlsBox"
  const nameBytes = new TextEncoder().encode("TlsBox");
  const init = new Uint8Array(24 + nameBytes.length);
  const idv = new DataView(init.buffer);
  idv.setUint16(0, 4, false);
  idv.setUint16(2, 4, false);
  idv.setUint32(20, nameBytes.length, false);
  init.set(nameBytes, 24);
  client.feed(init);
  assertEquals(client.phase, "ready");

  // Send FramebufferUpdate with 2 rects: ZRLE solid (0,0,2x2) + Tight fill (2,0,2x2)
  const zrleCompressed = await zlibCompress(new Uint8Array([1, 44, 55, 66]));
  const totalLen = 4 + (12 + 4 + zrleCompressed.length) + (12 + 4);
  const fbu = new Uint8Array(totalLen);
  const fdv = new DataView(fbu.buffer);
  fbu[0] = 0;
  fdv.setUint16(2, 2, false);
  let off = 4;
  // ZRLE rect
  fdv.setUint16(off, 0, false);
  fdv.setUint16(off + 2, 0, false);
  fdv.setUint16(off + 4, 2, false);
  fdv.setUint16(off + 6, 2, false);
  fdv.setInt32(off + 8, RFB_ENC_ZRLE, false);
  fdv.setUint32(off + 12, zrleCompressed.length, false);
  fbu.set(zrleCompressed, off + 16);
  off += 16 + zrleCompressed.length;
  // Tight fill rect
  fdv.setUint16(off, 2, false);
  fdv.setUint16(off + 2, 0, false);
  fdv.setUint16(off + 4, 2, false);
  fdv.setUint16(off + 6, 2, false);
  fdv.setInt32(off + 8, RFB_ENC_TIGHT, false);
  fbu.set([0x80, 77, 88, 99], off + 12);

  client.feed(fbu);
  assertEquals(encodingsSeen, ["ZRLE", "Tight"]);
  assertEquals(rects, [
    { x: 0, y: 0, r: 44, g: 55, b: 66 },
    { x: 2, y: 0, r: 77, g: 88, b: 99 },
  ]);

  // Dynamic quality profile change sends SetEncodings
  const before = sent.length;
  client.setQualityProfile("low");
  assertEquals(sent.length, before + 1);
  assertEquals(sent.at(-1)![0], 2);
});

Deno.test("MS-RDPBCGR TPKT/X.224 handshake builder, parser, client core data & quick target", () => {
  const req = buildRdpConnectionRequest({
    username: "alice",
    requestedProtocols: RDP_PROTO_SSL | RDP_PROTO_HYBRID,
  });
  // TPKT version 3, X.224 CR (0xE0)
  assertEquals(req[0], 3);
  assertEquals(req[5], 0xe0);
  const text = new TextDecoder().decode(req);
  assert(text.includes("Cookie: mstshash=alice\r\n"));

  // Server X.224 CC + RDP_NEG_RSP selecting Hybrid/NLA (0x02)
  const cc = new Uint8Array(19);
  const dv = new DataView(cc.buffer);
  cc[0] = 3;
  dv.setUint16(2, 19, false);
  cc[4] = 14;
  cc[5] = 0xd0; // CC
  cc[11] = 0x02; // TYPE_RDP_NEG_RSP
  dv.setUint16(13, 8, true);
  dv.setUint32(15, RDP_PROTO_HYBRID, true);

  assertEquals(parseRdpConnectionConfirm(cc.subarray(0, 10)), undefined);
  const parsed = parseRdpConnectionConfirm(cc)!;
  assertEquals(parsed.ok, true);
  assertEquals(parsed.selectedProtocol, RDP_PROTO_HYBRID);
  assert(parsed.protocolName.includes("NLA"));

  // Negotiation failure (0x03, HYBRID_REQUIRED_BY_SERVER = 5)
  const failCc = cc.slice();
  failCc[11] = 0x03;
  new DataView(failCc.buffer).setUint32(15, 5, true);
  const failParsed = parseRdpConnectionConfirm(failCc)!;
  assertEquals(failParsed.ok, false);
  assert(failParsed.failureReason?.includes("HYBRID_REQUIRED_BY_SERVER"));

  const core = buildRdpClientCoreData({
    width: 1920,
    height: 1080,
    clipboard: true,
    driveRedirect: true,
  });
  assertEquals(core.coreBytes.length, 136);
  assertEquals(core.channels, ["cliprdr", "drdynvc", "rdpsnd", "rdpdr"]);

  assertEquals(parseRdpQuickTarget("CORP\\admin@win-box.local:3390"), {
    host: "win-box.local",
    port: 3390,
    username: "admin",
    domain: "CORP",
  });

  const tile = sanitizeRdpTile({
    name: "Build Box",
    host: "10.0.0.8",
    port: 3389,
    width: 1920,
    height: 1080,
    fullscreen: false,
    clipboard: true,
    driveRedirect: false,
    ignoreCert: false,
  })!;
  assertEquals(rdpTitle(tile), "RDP — Build Box");
});

Deno.test("RemoteService: probes RDP over TCP, upgrades VNC TLS, and saves Keychain passwords", async () => {
  const dir = Deno.makeTempDirSync({ prefix: "qutty-remote-v2-test-" });
  const secrets = new Map<string, string>();
  let tlsUpgradedFor = "";

  // Fake RDP server returning X.224 Connection Confirm + NLA
  const cc = new Uint8Array(19);
  const dv = new DataView(cc.buffer);
  cc[0] = 3;
  dv.setUint16(2, 19, false);
  cc[4] = 14;
  cc[5] = 0xd0;
  cc[11] = 0x02;
  dv.setUint16(13, 8, true);
  dv.setUint32(15, RDP_PROTO_HYBRID, true);

  try {
    const svc = new RemoteService({
      dir,
      runner: { run: () => Promise.resolve({ code: 0, out: "" }) },
      find: (n) =>
        Promise.resolve(n === "xfreerdp3" ? "/usr/bin/xfreerdp3" : undefined),
      os: "linux",
      secrets: {
        get: (k) => Promise.resolve(secrets.get(k)),
        set: (k, v) => {
          secrets.set(k, v);
          return Promise.resolve();
        },
        delete: (k) => {
          secrets.delete(k);
          return Promise.resolve();
        },
      },
      connectTcp: (_host, port): Promise<RawTcpConn> => {
        if (port === 3389) {
          let sentCc = false;
          return Promise.resolve({
            read: () => {
              if (!sentCc) {
                sentCc = true;
                return Promise.resolve(cc);
              }
              return Promise.resolve(null);
            },
            write: () => Promise.resolve(),
            close: () => {},
          });
        }
        return Promise.resolve({
          read: () => new Promise(() => {}),
          write: () => Promise.resolve(),
          close: () => {},
          startTls: (h) => {
            tlsUpgradedFor = h;
            return Promise.resolve({
              read: () => Promise.resolve(null),
              write: () => Promise.resolve(),
              close: () => {},
            });
          },
        });
      },
      emit: () => {},
    });

    await svc.saveRdp({
      id: "r1",
      name: "WinPC",
      host: "10.0.0.9",
      port: 3389,
      width: 1920,
      height: 1080,
      fullscreen: false,
      clipboard: true,
      driveRedirect: false,
      ignoreCert: false,
    });
    await svc.rdpSavePassword("r1", "rdp-secret");
    assertEquals(secrets.get("rdp:r1"), "rdp-secret");

    const probe = await svc.rdpProbe({
      host: "10.0.0.9",
      port: 3389,
      username: "admin",
      connectionId: "r1",
    });
    assertEquals(probe.reachable, true);
    assertEquals(probe.hasSavedPassword, true);
    assertEquals(probe.negotiation?.selectedProtocol, RDP_PROTO_HYBRID);

    const launched = await svc.launchRdpTile({
      connectionId: "r1",
      name: "WinPC",
      host: "10.0.0.9",
      port: 3389,
      width: 1920,
      height: 1080,
      fullscreen: false,
      clipboard: true,
      driveRedirect: false,
      ignoreCert: false,
    });
    assertEquals(launched.launcher, "xfreerdp3");

    const vnc = await svc.vncConnect({
      host: "vnc.local",
      port: 5900,
      tls: true,
    });
    const tlsRes = await svc.vncStartTls(vnc.sessionId, "vnc.local");
    assertEquals(tlsRes.ok, true);
    assertEquals(tlsUpgradedFor, "vnc.local");
    svc.vncDisconnect(vnc.sessionId);
  } finally {
    Deno.removeSync(dir, { recursive: true });
  }
});
