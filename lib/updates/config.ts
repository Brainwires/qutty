// Signed update feed configuration for Qutty (Denext desktop full-app updater + UI OTA + Mobile OTA).
//
// Manifests are served from `https://updates.qutty.org` (GitHub Pages `gh-pages` branch with CNAME
// + `.nojekyll`), while large signed full-app archives (`.tar.gz`) live on GitHub Releases.
// Every manifest MUST be signed with the ECDSA P-256 private key stored in GitHub Actions secret
// `DENEXT_OTA_SIGNING_KEY`; the matching public key below is embedded into every packaged binary.

/** Public half (base64 SPKI, ECDSA P-256) of Qutty's release/OTA signing key. */
export const QUTTY_UPDATE_PUBLIC_KEY =
  "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAElBRb+NOLWRKoR3j+8Nu+jYmiug/sRujnhqB0NrzMo+eNQxp+AI9ao73iwU1nO3x8Y4YUbqBO3EwB8asP6gV3Jw==";

/** HTTPS origin serving signed Qutty update manifests and UI OTA overlays. */
const QUTTY_UPDATE_BASE_URL = "https://updates.qutty.org";

/** Signed full-app update manifest (`denext desktop publish-update`). */
export const QUTTY_APP_UPDATE_MANIFEST_URL =
  `${QUTTY_UPDATE_BASE_URL}/app-update.json`;

/** Signed Desktop UI OTA overlay feed root (`${feedUrl}/_denext/ota.json`). */
export const QUTTY_UI_OTA_FEED_URL = `${QUTTY_UPDATE_BASE_URL}/ui`;

/** Signed Mobile (iOS/Android Capacitor) UI OTA feed root. */
export const QUTTY_MOBILE_OTA_FEED_URL = `${QUTTY_UPDATE_BASE_URL}/mobile`;

/** Hosts allowed for downloading signed full-app archives referenced by `app-update.json`. */
export const QUTTY_UPDATE_ARCHIVE_HOSTS = [
  "github.com",
  "release-assets.githubusercontent.com",
  "objects.githubusercontent.com",
] as const;

const APP_UPDATE_SIGNATURE_DOMAIN = "denext-app-update-v1\n";
const DAY_MS = 24 * 60 * 60 * 1000;
const encoder = new TextEncoder();

export interface AppUpdatePlatformEntry {
  readonly url: string;
  readonly sha256: string;
  readonly size: number;
  readonly kind: "bundle";
}

export interface AppUpdatePayload {
  readonly schema: 1;
  readonly app: string;
  readonly version: string;
  readonly minVersion?: string;
  readonly platforms: Readonly<Record<string, AppUpdatePlatformEntry>>;
  readonly releaseNotes?: string;
  readonly publishedAt: string;
  readonly expiresAt: string;
  readonly sequence: number;
}

export interface AppUpdateEnvelope {
  readonly signed: string;
  readonly signature: string;
}

function stripPem(pem: string): string {
  return pem
    .replace(/-----BEGIN [A-Z0-9 ]+-----/g, "")
    .replace(/-----END [A-Z0-9 ]+-----/g, "")
    .replace(/\s+/g, "");
}

function decodeB64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function encodeB64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

/** Import an ECDSA P-256 PKCS#8 private key (PEM or raw base64) for manifest signing. */
async function importSigningPrivateKey(
  pemOrBase64: string,
): Promise<CryptoKey> {
  const der = decodeB64(stripPem(pemOrBase64));
  return await crypto.subtle.importKey(
    "pkcs8",
    der as BufferSource,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
}

/** Import an ECDSA P-256 SPKI public key (PEM or raw base64) for manifest verification. */
async function importSigningPublicKey(
  pemOrBase64: string,
): Promise<CryptoKey> {
  const der = decodeB64(stripPem(pemOrBase64));
  return await crypto.subtle.importKey(
    "spki",
    der as BufferSource,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["verify"],
  );
}

/** Verify a Denext `app-update.json` envelope against `publicKey` and return its payload. */
export async function verifyAppUpdateEnvelope(
  envelope: unknown,
  publicKey: string = QUTTY_UPDATE_PUBLIC_KEY,
): Promise<AppUpdatePayload> {
  const e = envelope as Partial<AppUpdateEnvelope> | null;
  if (
    !e || typeof e !== "object" || typeof e.signed !== "string" ||
    typeof e.signature !== "string"
  ) {
    throw new Error("Invalid app-update envelope");
  }
  const key = await importSigningPublicKey(publicKey);
  const ok = await crypto.subtle.verify(
    { name: "ECDSA", hash: "SHA-256" },
    key,
    decodeB64(e.signature) as BufferSource,
    encoder.encode(APP_UPDATE_SIGNATURE_DOMAIN + e.signed) as BufferSource,
  );
  if (!ok) throw new Error("App-update manifest signature did not verify");
  return JSON.parse(e.signed) as AppUpdatePayload;
}

/** Sign an `AppUpdatePayload` into Denext's `{ signed, signature }` envelope format. */
export async function signAppUpdateEnvelope(
  payload: AppUpdatePayload,
  privateKeyPem: string,
): Promise<AppUpdateEnvelope> {
  const signed = JSON.stringify(payload);
  const key = await importSigningPrivateKey(privateKeyPem);
  const sig = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    key,
    encoder.encode(APP_UPDATE_SIGNATURE_DOMAIN + signed) as BufferSource,
  );
  return { signed, signature: encodeB64(new Uint8Array(sig)) };
}

/**
 * Merge multiple per-platform `app-update.json` payloads (from parallel CI release jobs) into one
 * multi-platform signed manifest, keeping `sequence` strictly above `previousSequence`.
 */
export async function mergeAndSignAppUpdates(opts: {
  partials: readonly AppUpdatePayload[];
  privateKeyPem: string;
  publicKey?: string;
  previousSequence?: number;
  releaseNotes?: string;
  expiresInDays?: number;
  now?: Date;
}): Promise<{ envelope: AppUpdateEnvelope; payload: AppUpdatePayload }> {
  if (opts.partials.length === 0) {
    throw new Error("No platform manifests to merge");
  }
  const first = opts.partials[0];
  const platforms: Record<string, AppUpdatePlatformEntry> = {};
  let maxSeq = opts.previousSequence ?? 0;
  for (const p of opts.partials) {
    if (p.app !== first.app || p.version !== first.version) {
      throw new Error(
        `Manifest mismatch: expected ${first.app}@${first.version}, got ${p.app}@${p.version}`,
      );
    }
    if (p.sequence > maxSeq) maxSeq = p.sequence;
    for (const [k, v] of Object.entries(p.platforms)) {
      platforms[k] = v;
    }
  }
  const now = opts.now ?? new Date();
  const days = opts.expiresInDays ?? 90;
  const sequence = Math.max(Math.floor(now.getTime() / 1000), maxSeq + 1);
  const notes = opts.releaseNotes?.trim();
  const payload: AppUpdatePayload = {
    schema: 1,
    app: first.app,
    version: first.version,
    ...(first.minVersion ? { minVersion: first.minVersion } : {}),
    platforms,
    ...(notes ? { releaseNotes: notes } : {}),
    publishedAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + days * DAY_MS).toISOString(),
    sequence,
  };
  const envelope = await signAppUpdateEnvelope(payload, opts.privateKeyPem);
  await verifyAppUpdateEnvelope(
    envelope,
    opts.publicKey ?? QUTTY_UPDATE_PUBLIC_KEY,
  );
  return { envelope, payload };
}
