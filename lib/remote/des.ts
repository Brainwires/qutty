// Pure TypeScript DES-ECB with RFB bit-reversed key bytes (RFC 6143 §7.2.2 VNC Authentication).
// Used solely for standard VNC Security Type 2 challenge-response interoperability with all RFB
// servers (TigerVNC, TightVNC, RealVNC, Apple Screen Sharing, x11vnc, WayVNC, QEMU/KVM).

// deno-fmt-ignore
const IP = [
  58,50,42,34,26,18,10,2, 60,52,44,36,28,20,12,4,
  62,54,46,38,30,22,14,6, 64,56,48,40,32,24,16,8,
  57,49,41,33,25,17,9,1,  59,51,43,35,27,19,11,3,
  61,53,45,37,29,21,13,5, 63,55,47,39,31,23,15,7,
];

// deno-fmt-ignore
const FP = [
  40,8,48,16,56,24,64,32, 39,7,47,15,55,23,63,31,
  38,6,46,14,54,22,62,30, 37,5,45,13,53,21,61,29,
  36,4,44,12,52,20,60,28, 35,3,43,11,51,19,59,27,
  34,2,42,10,50,18,58,26, 33,1,41,9,49,17,57,25,
];

// deno-fmt-ignore
const PC1 = [
  57,49,41,33,25,17,9,  1,58,50,42,34,26,18,
  10,2,59,51,43,35,27,  19,11,3,60,52,44,36,
  63,55,47,39,31,23,15, 7,62,54,46,38,30,22,
  14,6,61,53,45,37,29,  21,13,5,28,20,12,4,
];

// deno-fmt-ignore
const PC2 = [
  14,17,11,24,1,5,  3,28,15,6,21,10,
  23,19,12,4,26,8,  16,7,27,20,13,2,
  41,52,31,37,47,55, 30,40,51,45,33,48,
  44,49,39,56,34,53, 46,42,50,36,29,32,
];

// deno-fmt-ignore
const E = [
  32,1,2,3,4,5,    4,5,6,7,8,9,
  8,9,10,11,12,13, 12,13,14,15,16,17,
  16,17,18,19,20,21, 20,21,22,23,24,25,
  24,25,26,27,28,29, 28,29,30,31,32,1,
];

// deno-fmt-ignore
const P = [
  16,7,20,21,29,12,28,17, 1,15,23,26,5,18,31,10,
  2,8,24,14,32,27,3,9,    19,13,30,6,22,11,4,25,
];

const SHIFTS = [1, 1, 2, 2, 2, 2, 2, 2, 1, 2, 2, 2, 2, 2, 2, 1];

// deno-fmt-ignore
const SBOX = [
  [14,4,13,1,2,15,11,8,3,10,6,12,5,9,0,7,0,15,7,4,14,2,13,1,10,6,12,11,9,5,3,8,4,1,14,8,13,6,2,11,15,12,9,7,3,10,5,0,15,12,8,2,4,9,1,7,5,11,3,14,10,0,6,13],
  [15,1,8,14,6,11,3,4,9,7,2,13,12,0,5,10,3,13,4,7,15,2,8,14,12,0,1,10,6,9,11,5,0,14,7,11,10,4,13,1,5,8,12,6,9,3,2,15,13,8,10,1,3,15,4,2,11,6,7,12,0,5,14,9],
  [10,0,9,14,6,3,15,5,1,13,12,7,11,4,2,8,13,7,0,9,3,4,6,10,2,8,5,14,12,11,15,1,13,6,4,9,8,15,3,0,11,1,2,12,5,10,14,7,1,10,13,0,6,9,8,7,4,15,14,3,11,5,2,12],
  [7,13,14,3,0,6,9,10,1,2,8,5,11,12,4,15,13,8,11,5,6,15,0,3,4,7,2,12,1,10,14,9,10,6,9,0,12,11,7,13,15,1,3,14,5,2,8,4,3,15,0,6,10,1,13,8,9,4,5,11,12,7,2,14],
  [2,12,4,1,7,10,11,6,8,5,3,15,13,0,14,9,14,11,2,12,4,7,13,1,5,0,15,10,3,9,8,6,4,2,1,11,10,13,7,8,15,9,12,5,6,3,0,14,11,8,12,7,1,14,2,13,6,15,0,9,10,4,5,3],
  [12,1,10,15,9,2,6,8,0,13,3,4,14,7,5,11,10,15,4,2,7,12,9,5,6,1,13,14,0,11,3,8,9,14,15,5,2,8,12,3,7,0,4,10,1,13,11,6,4,3,2,12,9,5,15,10,11,14,1,7,6,0,8,13],
  [4,11,2,14,15,0,8,13,3,12,9,7,5,10,6,1,13,0,11,7,4,9,1,10,14,3,5,12,2,15,8,6,1,4,11,13,12,3,7,14,10,15,6,8,0,5,9,2,6,11,13,8,1,4,10,7,9,5,0,15,14,2,3,12],
  [13,2,8,4,6,15,11,1,10,9,3,14,5,0,12,7,1,15,13,8,10,3,7,4,12,5,6,11,0,14,9,2,7,11,4,1,9,12,14,2,0,6,10,13,15,3,5,8,2,1,14,7,4,10,8,13,15,12,9,0,3,5,6,11],
];

function reverseByteBits(b: number): number {
  let out = 0;
  for (let i = 0; i < 8; i++) {
    out = (out << 1) | ((b >>> i) & 1);
  }
  return out;
}

function getBit(bytes: Uint8Array, pos1: number): number {
  const idx = pos1 - 1;
  return (bytes[idx >>> 3] >>> (7 - (idx & 7))) & 1;
}

function permute(src: Uint8Array, table: readonly number[]): Uint8Array {
  const out = new Uint8Array(table.length >>> 3);
  for (let i = 0; i < table.length; i++) {
    if (getBit(src, table[i])) {
      out[i >>> 3] |= 1 << (7 - (i & 7));
    }
  }
  return out;
}

function rotLeft28(v: number, n: number): number {
  return (((v << n) | (v >>> (28 - n))) & 0x0fffffff) >>> 0;
}

function makeSubkeys(key8: Uint8Array): Uint8Array[] {
  const cd = permute(key8, PC1); // 56 bits = 7 bytes
  let c = (((cd[0] << 20) | (cd[1] << 12) | (cd[2] << 4) | (cd[3] >>> 4)) &
    0x0fffffff) >>> 0;
  let d = ((((cd[3] & 0x0f) << 24) | (cd[4] << 16) | (cd[5] << 8) | cd[6]) &
    0x0fffffff) >>> 0;
  const subkeys: Uint8Array[] = [];
  const merged = new Uint8Array(7);
  for (let round = 0; round < 16; round++) {
    c = rotLeft28(c, SHIFTS[round]);
    d = rotLeft28(d, SHIFTS[round]);
    merged[0] = (c >>> 20) & 0xff;
    merged[1] = (c >>> 12) & 0xff;
    merged[2] = (c >>> 4) & 0xff;
    merged[3] = ((c & 0x0f) << 4) | ((d >>> 24) & 0x0f);
    merged[4] = (d >>> 16) & 0xff;
    merged[5] = (d >>> 8) & 0xff;
    merged[6] = d & 0xff;
    subkeys.push(permute(merged, PC2));
  }
  return subkeys;
}

function feistel(r: number, subkey6: Uint8Array): number {
  const rBytes = new Uint8Array([
    (r >>> 24) & 0xff,
    (r >>> 16) & 0xff,
    (r >>> 8) & 0xff,
    r & 0xff,
  ]);
  const exp = permute(rBytes, E); // 48 bits = 6 bytes
  for (let i = 0; i < 6; i++) exp[i] ^= subkey6[i];

  let sOut = 0;
  for (let i = 0; i < 8; i++) {
    const bitOff = i * 6;
    let six = 0;
    for (let b = 0; b < 6; b++) {
      six = (six << 1) | getBit(exp, bitOff + b + 1);
    }
    const row = ((six & 0x20) >>> 4) | (six & 1);
    const col = (six >>> 1) & 0x0f;
    sOut = ((sOut << 4) | SBOX[i][row * 16 + col]) >>> 0;
  }

  const sBytes = new Uint8Array([
    (sOut >>> 24) & 0xff,
    (sOut >>> 16) & 0xff,
    (sOut >>> 8) & 0xff,
    sOut & 0xff,
  ]);
  const pBytes = permute(sBytes, P);
  return (
    ((pBytes[0] << 24) | (pBytes[1] << 16) | (pBytes[2] << 8) | pBytes[3]) >>> 0
  );
}

function desEncryptBlock(
  block8: Uint8Array,
  subkeys: Uint8Array[],
): Uint8Array {
  const ip = permute(block8, IP);
  let l = ((ip[0] << 24) | (ip[1] << 16) | (ip[2] << 8) | ip[3]) >>> 0;
  let r = ((ip[4] << 24) | (ip[5] << 16) | (ip[6] << 8) | ip[7]) >>> 0;
  for (let round = 0; round < 16; round++) {
    const nextR = (l ^ feistel(r, subkeys[round])) >>> 0;
    l = r;
    r = nextR;
  }
  const pre = new Uint8Array([
    (r >>> 24) & 0xff,
    (r >>> 16) & 0xff,
    (r >>> 8) & 0xff,
    r & 0xff,
    (l >>> 24) & 0xff,
    (l >>> 16) & 0xff,
    (l >>> 8) & 0xff,
    l & 0xff,
  ]);
  return permute(pre, FP);
}

/**
 * Encrypt a 16-byte RFB Security Type 2 challenge using `password` per RFC 6143 §7.2.2
 * (password padded/truncated to 8 bytes with each byte's bit order reversed).
 */
export function vncEncryptChallenge(
  challenge16: Uint8Array,
  password: string,
): Uint8Array {
  if (challenge16.length !== 16) {
    throw new Error("VNC challenge must be exactly 16 bytes");
  }
  const key = new Uint8Array(8);
  const pwBytes = new TextEncoder().encode(password);
  for (let i = 0; i < Math.min(8, pwBytes.length); i++) {
    key[i] = reverseByteBits(pwBytes[i]);
  }
  const subkeys = makeSubkeys(key);
  const out = new Uint8Array(16);
  out.set(desEncryptBlock(challenge16.subarray(0, 8), subkeys), 0);
  out.set(desEncryptBlock(challenge16.subarray(8, 16), subkeys), 8);
  return out;
}
