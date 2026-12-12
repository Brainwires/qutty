import { assert, assertEquals } from "@std/assert";
import { vncEncryptChallenge } from "../lib/remote/des.ts";
import {
  domKeyToKeysym,
  RFB_ENC_COPY_RECT,
  RFB_ENC_DESKTOP_SIZE,
  RFB_ENC_RAW,
  RFB_SEC_VNC_AUTH,
  RfbClient,
} from "../lib/remote/rfb.ts";
import {
  parseVncQuickTarget,
  sanitizeRdpConnection,
  sanitizeVncConnection,
  vncExternalUrl,
} from "../lib/remote/store.ts";
import {
  freerdpArgv,
  generateRdpFile,
  parseRdpFile,
} from "../lib/remote/rdp.ts";
import { RemoteService } from "../desktop/remote.ts";
import type { RawTcpConn } from "../desktop/tcp-client.ts";

Deno.test("VNC DES auth: produces deterministic RFC 6143 challenge response with bit-reversed key", () => {
  const challenge = new Uint8Array([
    0x01,
    0x23,
    0x45,
    0x67,
    0x89,
    0xab,
    0xcd,
    0xef,
    0xfe,
    0xdc,
    0xba,
    0x98,
    0x76,
    0x54,
    0x32,
    0x10,
  ]);
  const resp1 = vncEncryptChallenge(challenge, "secret");
  const resp2 = vncEncryptChallenge(challenge, "secret");
  const respDiff = vncEncryptChallenge(challenge, "other");
  assertEquals(resp1.length, 16);
  assertEquals(resp1, resp2);
  assert(resp1.some((b, i) => b !== respDiff[i]));
  // Passwords beyond 8 chars are truncated per RFC 6143
  assertEquals(
    vncEncryptChallenge(challenge, "12345678extra"),
    vncEncryptChallenge(challenge, "12345678"),
  );
});

Deno.test("RfbClient: completes RFB 3.8 VNC Auth handshake, decodes Raw/CopyRect/DesktopSize, and sends input", () => {
  const sent: Uint8Array[] = [];
  let readyInfo: { width: number; height: number; name: string } | undefined;
  let passwordRequested = false;
  let lastRect:
    | { x: number; y: number; w: number; h: number; r: number }
    | undefined;
  let lastCopy:
    | { srcX: number; srcY: number; x: number; y: number }
    | undefined;
  let resized: { w: number; h: number } | undefined;
  let clipboard = "";

  const client = new RfbClient({
    callbacks: {
      send: (b) => sent.push(b),
      onPasswordRequired: () => {
        passwordRequested = true;
      },
      onReady: (info) => {
        readyInfo = info;
      },
      onRawRect: (x, y, w, h, rgba) => {
        lastRect = { x, y, w, h, r: rgba[0] };
      },
      onCopyRect: (srcX, srcY, x, y) => {
        lastCopy = { srcX, srcY, x, y };
      },
      onResize: (w, h) => {
        resized = { w, h };
      },
      onClipboard: (txt) => {
        clipboard = txt;
      },
    },
  });

  // 1. Server version
  client.feed(new TextEncoder().encode("RFB 003.008\n"));
  assertEquals(new TextDecoder().decode(sent.at(-1)), "RFB 003.008\n");

  // 2. Security types: [VNC Auth (2)]
  client.feed(new Uint8Array([1, RFB_SEC_VNC_AUTH]));
  assertEquals(sent.at(-1), new Uint8Array([RFB_SEC_VNC_AUTH]));

  // 3. 16-byte challenge → triggers password prompt
  const challenge = new Uint8Array(16).fill(0x5a);
  client.feed(challenge);
  assertEquals(passwordRequested, true);
  assertEquals(client.phase, "password");

  client.submitPassword("hunter2");
  assertEquals(sent.at(-1)?.length, 16);

  // 4. SecurityResult OK (0) → ClientInit sent
  client.feed(new Uint8Array([0, 0, 0, 0]));
  assertEquals(sent.at(-1), new Uint8Array([1]));

  // 5. ServerInit: 4x4, desktop name "TestVNC"
  const nameBytes = new TextEncoder().encode("TestVNC");
  const init = new Uint8Array(24 + nameBytes.length);
  const idv = new DataView(init.buffer);
  idv.setUint16(0, 4, false);
  idv.setUint16(2, 4, false);
  idv.setUint32(20, nameBytes.length, false);
  init.set(nameBytes, 24);
  client.feed(init);

  assertEquals(readyInfo, { width: 4, height: 4, name: "TestVNC" });
  assertEquals(client.phase, "ready");

  // 6. FramebufferUpdate with 3 rects: Raw 1x1, CopyRect, DesktopSize 8x6
  const fb = new Uint8Array(4 + (12 + 4) + 16 + 12);
  const fdv = new DataView(fb.buffer);
  fb[0] = 0; // FramebufferUpdate
  fdv.setUint16(2, 3, false);
  let off = 4;
  // Raw 1x1 at (1, 2) with RGBA (200, 100, 50, 0)
  fdv.setUint16(off, 1, false);
  fdv.setUint16(off + 2, 2, false);
  fdv.setUint16(off + 4, 1, false);
  fdv.setUint16(off + 6, 1, false);
  fdv.setInt32(off + 8, RFB_ENC_RAW, false);
  fb.set([200, 100, 50, 0], off + 12);
  off += 16;
  // CopyRect
  fdv.setUint16(off, 2, false);
  fdv.setUint16(off + 2, 1, false);
  fdv.setUint16(off + 4, 1, false);
  fdv.setUint16(off + 6, 1, false);
  fdv.setInt32(off + 8, RFB_ENC_COPY_RECT, false);
  fdv.setUint16(off + 12, 0, false);
  fdv.setUint16(off + 14, 0, false);
  off += 16;
  // DesktopSize 8x6
  fdv.setUint16(off + 4, 8, false);
  fdv.setUint16(off + 6, 6, false);
  fdv.setInt32(off + 8, RFB_ENC_DESKTOP_SIZE, false);
  // Feed in 3 chunks to test stream reassembly
  client.feed(fb.subarray(0, 7));
  client.feed(fb.subarray(7, 25));
  client.feed(fb.subarray(25));

  assertEquals(lastRect, { x: 1, y: 2, w: 1, h: 1, r: 200 });
  assertEquals(lastCopy, { srcX: 0, srcY: 0, x: 2, y: 1 });
  assertEquals(resized, { w: 8, h: 6 });

  // 7. ServerCutText clipboard
  const clipBytes = new TextEncoder().encode("copied!");
  const cut = new Uint8Array(8 + clipBytes.length);
  cut[0] = 3;
  new DataView(cut.buffer).setUint32(4, clipBytes.length, false);
  cut.set(clipBytes, 8);
  client.feed(cut);
  assertEquals(clipboard, "copied!");

  // 8. Keysyms & input
  assertEquals(domKeyToKeysym("Enter"), 0xff0d);
  assertEquals(domKeyToKeysym("a"), 0x61);
  assertEquals(domKeyToKeysym("Shift", "ShiftRight"), 0xffe2);
  client.sendCtrlAltDel();
  assert(sent.length > 8);
});

Deno.test("VNC & RDP store helpers + .rdp generate/parse + freerdpArgv", () => {
  assertEquals(parseVncQuickTarget("10.0.0.5:1"), {
    host: "10.0.0.5",
    port: 5901,
  });
  assertEquals(parseVncQuickTarget("box::5905"), { host: "box", port: 5905 });
  assertEquals(
    parseVncQuickTarget("wss://vnc.example.com/ws")?.wsUrl,
    "wss://vnc.example.com/ws",
  );
  assertEquals(
    vncExternalUrl({ host: "mac.local", port: 5900, username: "alice" }),
    "vnc://alice@mac.local",
  );

  const rdp = sanitizeRdpConnection({
    id: "r1",
    name: "Build PC",
    host: "win.local",
    port: 3390,
    username: "dev",
    domain: "CORP",
    width: 2560,
    height: 1440,
    fullscreen: false,
    clipboard: true,
    driveRedirect: true,
    gateway: "gw.corp.local",
    ignoreCert: false,
  })!;
  const rdpText = generateRdpFile(rdp);
  assert(rdpText.includes("full address:s:win.local:3390"));
  assert(rdpText.includes("domain:s:CORP"));
  const reparsed = parseRdpFile(rdpText, "Build PC")!;
  assertEquals(reparsed.host, "win.local");
  assertEquals(reparsed.port, 3390);
  assertEquals(reparsed.username, "dev");
  assertEquals(reparsed.domain, "CORP");
  assertEquals(reparsed.width, 2560);
  assertEquals(reparsed.gateway, "gw.corp.local");

  const argv = freerdpArgv(rdp);
  assert(argv.includes("/v:win.local:3390"));
  assert(argv.includes("/u:dev"));
  assert(argv.includes("/d:CORP"));
  assert(argv.includes("+clipboard"));
  assert(argv.includes("/cert:tofu"));

  assertEquals(sanitizeVncConnection({ id: "v1", host: "-evil" }), undefined);
});

Deno.test("RemoteService: persists VNC/RDP connections, uses secure store, and bridges TCP VNC", async () => {
  const dir = Deno.makeTempDirSync({ prefix: "qutty-remote-test-" });
  const secrets = new Map<string, string>();
  const emitted: unknown[] = [];
  const written: Uint8Array[] = [];

  let readOnce = false;
  const fakeTcp: RawTcpConn = {
    read() {
      if (!readOnce) {
        readOnce = true;
        return Promise.resolve(new TextEncoder().encode("RFB 003.008\n"));
      }
      return Promise.resolve(null);
    },
    write(b) {
      written.push(b);
      return Promise.resolve();
    },
    close() {},
  };

  try {
    const svc = new RemoteService({
      dir,
      runner: {
        run: () => Promise.resolve({ code: 0, out: "" }),
      },
      find: (name) =>
        Promise.resolve(
          name === "xfreerdp3" ? "/usr/bin/xfreerdp3" : undefined,
        ),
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
      connectTcp: () => Promise.resolve(fakeTcp),
      emit: (ev) => emitted.push(ev),
    });

    const savedVnc = await svc.saveVnc(
      {
        id: "v1",
        name: "Lab",
        host: "127.0.0.1",
        port: 5900,
        viewOnly: false,
        shared: true,
      },
      "my-vnc-pw",
    );
    assertEquals(savedVnc.hasPassword, true);
    assertEquals(secrets.get("vnc:v1"), "my-vnc-pw");

    const savedRdp = await svc.saveRdp(
      {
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
      },
      "my-rdp-pw",
    );
    assertEquals(savedRdp.hasPassword, true);

    const list = svc.list();
    assertEquals(list.vnc.length, 1);
    assertEquals(list.rdp.length, 1);

    const launched = await svc.launchRdp("r1");
    assertEquals(launched.launcher, "xfreerdp3");

    const { sessionId, hasSavedPassword } = await svc.vncConnect({
      host: "127.0.0.1",
      port: 5900,
      connectionId: "v1",
    });
    assertEquals(hasSavedPassword, true);
    await svc.vncSend(sessionId, btoa("RFB 003.008\n"));
    assertEquals(new TextDecoder().decode(written[0]), "RFB 003.008\n");
    svc.vncDisconnect(sessionId);

    await svc.deleteVnc("v1");
    await svc.deleteRdp("r1");
    assertEquals(secrets.size, 0);
  } finally {
    Deno.removeSync(dir, { recursive: true });
  }
});
