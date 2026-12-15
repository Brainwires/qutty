// Pure TypeScript MS-RDPBCGR (Windows Remote Desktop Protocol) wire helpers:
//   - TPKT (RFC 1006) + X.224 COTP Connection Request (CR) / Connection Confirm (CC)
//   - RDP Negotiation Request (RDP_NEG_REQ), Response (RDP_NEG_RSP), and Failure (RDP_NEG_FAILURE)
//   - MCS Connect-Initial / GCC Client Core, Security & Network Channel capabilities

import { clampPort, isSafeRemoteHost } from "./store.ts";

const RDP_PROTO_RDP = 0x00000000;
export const RDP_PROTO_SSL = 0x00000001;
export const RDP_PROTO_HYBRID = 0x00000002;
const RDP_PROTO_RDSTLS = 0x00000004;
const RDP_PROTO_HYBRID_EX = 0x00000008;

const TYPE_RDP_NEG_REQ = 0x01;
const TYPE_RDP_NEG_RSP = 0x02;
const TYPE_RDP_NEG_FAILURE = 0x03;

const X224_TPDU_CR = 0xe0;
const X224_TPDU_CC = 0xd0;

export interface RdpNegotiationResult {
  ok: boolean;
  selectedProtocol?: number;
  protocolName: string;
  flags?: number;
  failureCode?: number;
  failureReason?: string;
}

export interface RdpProbeResult {
  reachable: boolean;
  rttMs: number;
  negotiation?: RdpNegotiationResult;
  hasSavedPassword: boolean;
  detectedClients: string[];
  error?: string;
}

const enc = new TextEncoder();

function rdpProtocolName(proto: number): string {
  switch (proto) {
    case RDP_PROTO_HYBRID_EX:
      return "CredSSP / NLA Extended (TLS)";
    case RDP_PROTO_HYBRID:
      return "CredSSP / NLA (TLS)";
    case RDP_PROTO_SSL:
      return "RDP over TLS (SSL)";
    case RDP_PROTO_RDSTLS:
      return "RDSTLS";
    case RDP_PROTO_RDP:
      return "Standard RDP Security";
    default:
      return `RDP Protocol 0x${proto.toString(16)}`;
  }
}

function rdpFailureReason(code: number): string {
  switch (code) {
    case 0x01:
      return "Server requires TLS (SSL_REQUIRED_BY_SERVER)";
    case 0x02:
      return "Server forbids TLS (SSL_NOT_ALLOWED_BY_SERVER)";
    case 0x03:
      return "Server has no TLS certificate configured (SSL_CERT_NOT_ON_SERVER)";
    case 0x04:
      return "Inconsistent RDP negotiation flags (INCONSISTENT_FLAGS)";
    case 0x05:
      return "Server requires CredSSP / NLA (HYBRID_REQUIRED_BY_SERVER)";
    case 0x06:
      return "Server requires TLS user authentication (SSL_WITH_USER_AUTH_REQUIRED_BY_SERVER)";
    default:
      return `RDP negotiation failed (code 0x${code.toString(16)})`;
  }
}

/**
 * Build an MS-RDPBCGR §2.2.1.1 Client X.224 Connection Request PDU wrapped in TPKT.
 * Requests NLA (CredSSP), TLS, and Standard RDP fallback by default.
 */
export function buildRdpConnectionRequest(opts: {
  username?: string;
  requestedProtocols?: number;
} = {}): Uint8Array {
  const requestedProtocols = opts.requestedProtocols ??
    (RDP_PROTO_SSL | RDP_PROTO_HYBRID);
  const cleanUser = opts.username?.replace(/[\r\n\0]/g, "").slice(0, 9);
  const cookieBytes = cleanUser
    ? enc.encode(`Cookie: mstshash=${cleanUser}\r\n`)
    : new Uint8Array(0);

  // X.224 CR fixed header (7 bytes: LI, CR-CDT, DST-REF(2), SRC-REF(2), CLASS)
  // + cookie + RDP_NEG_REQ (8 bytes)
  const x224BodyLen = 6 + cookieBytes.length + 8;
  const totalLen = 4 + 1 + x224BodyLen;
  const pkt = new Uint8Array(totalLen);
  const dv = new DataView(pkt.buffer);

  // TPKT header (RFC 1006)
  pkt[0] = 3; // version
  pkt[1] = 0; // reserved
  dv.setUint16(2, totalLen, false);

  // X.224 COTP Connection Request
  pkt[4] = x224BodyLen; // Length indicator (excludes itself)
  pkt[5] = X224_TPDU_CR; // CR TPDU
  dv.setUint16(6, 0, false); // DST-REF
  dv.setUint16(8, 0x1234, false); // SRC-REF
  pkt[10] = 0; // Class 0

  let off = 11;
  if (cookieBytes.length > 0) {
    pkt.set(cookieBytes, off);
    off += cookieBytes.length;
  }

  // RDP_NEG_REQ (8 bytes, little-endian)
  pkt[off] = TYPE_RDP_NEG_REQ;
  pkt[off + 1] = 0; // flags
  dv.setUint16(off + 2, 8, true); // length
  dv.setUint32(off + 4, requestedProtocols, true);
  return pkt;
}

/**
 * Parse a TPKT-wrapped Server X.224 Connection Confirm PDU (MS-RDPBCGR §2.2.1.2).
 * Returns `undefined` if more bytes are required to complete the TPKT frame.
 */
export function parseRdpConnectionConfirm(
  buf: Uint8Array,
): RdpNegotiationResult | undefined {
  if (buf.length < 4) return undefined;
  if (buf[0] !== 3) {
    return {
      ok: false,
      protocolName: "Invalid TPKT",
      failureReason: `Not an RDP/TPKT server (got version byte 0x${
        buf[0].toString(16)
      })`,
    };
  }
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const tpktLen = dv.getUint16(2, false);
  if (tpktLen < 11) {
    return {
      ok: false,
      protocolName: "Invalid TPKT",
      failureReason: `Malformed TPKT length ${tpktLen}`,
    };
  }
  if (buf.length < tpktLen) return undefined;

  const tpduType = buf[5] & 0xf0;
  if (tpduType !== X224_TPDU_CC) {
    return {
      ok: false,
      protocolName: "Unexpected TPDU",
      failureReason: `Expected X.224 Connection Confirm (0xD0), got 0x${
        buf[5].toString(16)
      }`,
    };
  }

  // Optional 8-byte RDP_NEG_RSP / RDP_NEG_FAILURE starts at offset 11
  if (tpktLen < 19) {
    return {
      ok: true,
      selectedProtocol: RDP_PROTO_RDP,
      protocolName: rdpProtocolName(RDP_PROTO_RDP),
    };
  }

  const negType = buf[11];
  const flags = buf[12];
  const value = dv.getUint32(15, true);

  if (negType === TYPE_RDP_NEG_RSP) {
    return {
      ok: true,
      selectedProtocol: value,
      protocolName: rdpProtocolName(value),
      flags,
    };
  }
  if (negType === TYPE_RDP_NEG_FAILURE) {
    return {
      ok: false,
      failureCode: value,
      protocolName: "Negotiation Failed",
      failureReason: rdpFailureReason(value),
    };
  }
  return {
    ok: true,
    selectedProtocol: RDP_PROTO_RDP,
    protocolName: rdpProtocolName(RDP_PROTO_RDP),
  };
}

/**
 * Build a Client Core + Security + Network Channel descriptor payload (MS-RDPBCGR §2.2.1.3)
 * advertising Qutty desktop dimensions, 32-bit color depth, and virtual channels
 * (`cliprdr`, `rdpdr`, `rdpsnd`, `drdynvc`).
 */
export function buildRdpClientCoreData(opts: {
  width: number;
  height: number;
  clientName?: string;
  selectedProtocol?: number;
  clipboard?: boolean;
  driveRedirect?: boolean;
}): {
  coreBytes: Uint8Array;
  channels: string[];
} {
  // CS_CORE header (4) + body (132) = 136 bytes
  const core = new Uint8Array(136);
  const dv = new DataView(core.buffer);
  dv.setUint16(0, 0xc001, true); // CS_CORE
  dv.setUint16(2, core.length, true);
  dv.setUint32(4, 0x00080004, true); // RDP 5.0+ version
  dv.setUint16(8, Math.max(640, Math.min(7680, opts.width)), true);
  dv.setUint16(10, Math.max(480, Math.min(4320, opts.height)), true);
  dv.setUint16(12, 0xca01, true); // RNS_UD_COLOR_8BPP legacy field
  dv.setUint16(14, 0xaa03, true); // SASSequence
  dv.setUint32(16, 0x0409, true); // US English keyboard layout
  dv.setUint32(20, 2600, true); // clientBuild

  // clientName: 32 bytes UTF-16LE null-terminated
  const name = (opts.clientName ?? "Qutty").slice(0, 15);
  for (let i = 0; i < name.length; i++) {
    dv.setUint16(24 + i * 2, name.charCodeAt(i), true);
  }
  dv.setUint32(56, 4, true); // IBM enhanced 101/102 keyboard
  dv.setUint32(64, 12, true); // 12 function keys
  dv.setUint16(128, 0x000f, true); // supportedColorDepths (24+16+15+32bpp)
  dv.setUint16(130, 0x0001, true); // earlyCapabilityFlags (SUPPORT_ERRINFO_PDU)
  dv.setUint32(132, opts.selectedProtocol ?? RDP_PROTO_HYBRID, true);

  const channels: string[] = ["drdynvc", "rdpsnd"];
  if (opts.clipboard !== false) channels.unshift("cliprdr");
  if (opts.driveRedirect) channels.push("rdpdr");
  return { coreBytes: core, channels };
}

/**
 * Parse a quick-connect RDP target such as:
 *   `win-box.local`
 *   `10.0.0.5:3390`
 *   `admin@win-box.local`
 *   `CORP\admin@10.0.0.5:3389`
 *   `rdp://admin@win-box.local:3389`
 */
export function parseRdpQuickTarget(
  raw: string,
):
  | { host: string; port: number; username?: string; domain?: string }
  | undefined {
  const s = raw.trim().replace(/^rdp:\/\//i, "");
  if (!s) return undefined;

  let domain: string | undefined;
  let username: string | undefined;
  let hostPort = s;

  const at = s.lastIndexOf("@");
  if (at > 0) {
    const auth = s.slice(0, at);
    hostPort = s.slice(at + 1);
    const slash = auth.indexOf("\\");
    if (slash > 0) {
      domain = auth.slice(0, slash).trim() || undefined;
      username = auth.slice(slash + 1).trim() || undefined;
    } else {
      username = auth.trim() || undefined;
    }
  }

  let host = hostPort;
  let port = 3389;
  const colon = hostPort.lastIndexOf(":");
  if (colon > 0 && !hostPort.endsWith("]")) {
    host = hostPort.slice(0, colon);
    port = clampPort(hostPort.slice(colon + 1), 3389);
  }
  if (!isSafeRemoteHost(host)) return undefined;
  return {
    host,
    port,
    ...(username ? { username } : {}),
    ...(domain ? { domain } : {}),
  };
}
