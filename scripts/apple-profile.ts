// Fetches (or makes) Qutty's Developer ID provisioning profile from the App Store Connect API and
// writes the entitlements the release signs with. CI only (.github/actions/macos-signing): the
// profile is what lets a Developer ID app carry a keychain access group, which macOS needs before
// it makes Secure Enclave keys (Qutty's passkeys, desktop/passkeys-platform.ts). docs/signing.md.
//
//   ASC_KEY_ID=… ASC_ISSUER_ID=… ASC_KEY_P8=<base64 of the .p8> SIGNING_CERT_SERIAL=<hex> \
//     deno run --allow-net=api.appstoreconnect.apple.com --allow-env --allow-read --allow-write \
//       --allow-run=security scripts/apple-profile.ts [--regenerate]
//
// 1. A JWT (ES256) signed with the API key authenticates each call.
// 2. The bundle ID resource of org.qutty.Qutty, and the Developer ID Application certificate whose
//    serial number is SIGNING_CERT_SERIAL (the one the release imported from MACOS_CERT_P12).
// 3. The MAC_APP_DIRECT profile named "Qutty Developer ID" for both, if one is ACTIVE and not
//    expiring within 30 days; otherwise (or with --regenerate) the profiles of that name are
//    deleted and a new one is made. A capability added to the App ID (the web browser passkey
//    entitlement, once Apple grants it) turns its profiles INVALID, so the next run makes a new
//    one that grants it.
// 4. The profile goes to $RUNNER_TEMP/qutty.provisionprofile (DENEXT_PROVISIONING_PROFILE) and the
//    entitlements to $RUNNER_TEMP/qutty-entitlements.plist (DENEXT_ENTITLEMENTS): the keychain
//    access group, plus the web browser passkey entitlement only when the profile grants it.
//    Denext merges the microphone's and V8's entitlements over these and checks the profile.
//
// It prints only facts that are not secret: the profile's name, UUID, expiry and entitlements.
// A 403 means the API key's role cannot manage profiles: it stops with exit code 3.

import { decodeBase64, encodeBase64Url } from "@std/encoding";
import { join } from "@std/path";

const API = "https://api.appstoreconnect.apple.com/v1";
const BUNDLE_ID = "org.qutty.Qutty";
export const PROFILE_NAME = "Qutty Developer ID";
const PROFILE_TYPE = "MAC_APP_DIRECT";
const MIN_DAYS_LEFT = 30;
/** The entitlement Apple grants on request (HPNSZQ83U8): signed only when the profile has it. */
export const WEB_BROWSER_PASSKEYS =
  "com.apple.developer.web-browser.public-key-credential";

/** The API refused the key (401, 403), or another call failed. */
export class AscError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

/** A certificate serial as hex without leading zeros, upper case (openssl and the API differ). */
export function normalizeSerial(serial: string): string {
  return serial.replace(/^serial=/i, "").replace(/[^0-9a-f]/gi, "")
    .toUpperCase().replace(/^0+(?=.)/, "");
}

/** One `profiles` resource, as the API lists it with its bundleId and certificates included. */
export interface ProfileResource {
  id: string;
  attributes: {
    name: string;
    profileType: string;
    profileState: string;
    expirationDate: string;
    uuid: string;
    profileContent?: string;
  };
  relationships?: {
    bundleId?: { data?: { id: string } | null };
    certificates?: { data?: { id: string }[] };
  };
}

/** Whether `p` can sign this release: ours, active, for the bundle and certificate, not expiring. */
export function profileUsable(
  p: ProfileResource,
  bundleIdId: string,
  certId: string,
  now: Date,
): boolean {
  const a = p.attributes;
  const left = Date.parse(a.expirationDate) - now.getTime();
  return a.name === PROFILE_NAME && a.profileType === PROFILE_TYPE &&
    a.profileState === "ACTIVE" && left > MIN_DAYS_LEFT * 86_400_000 &&
    p.relationships?.bundleId?.data?.id === bundleIdId &&
    (p.relationships?.certificates?.data ?? []).some((c) => c.id === certId);
}

/** The profile to keep (the latest-expiring usable one), else undefined. */
export function pickProfile(
  profiles: ProfileResource[],
  bundleIdId: string,
  certId: string,
  now: Date,
): ProfileResource | undefined {
  return profiles.filter((p) => profileUsable(p, bundleIdId, certId, now))
    .sort((a, b) =>
      Date.parse(b.attributes.expirationDate) -
      Date.parse(a.attributes.expirationDate)
    )[0];
}

type Entitlement = boolean | string | string[];

/**
 * The entitlements to sign with, given what the profile grants: the app's keychain access group,
 * and the web browser passkey entitlement when (and as) the profile grants it.
 */
export function signingEntitlements(
  teamId: string,
  granted: Record<string, unknown>,
): Record<string, Entitlement> {
  const out: Record<string, Entitlement> = {
    "keychain-access-groups": [`${teamId}.${BUNDLE_ID}`],
  };
  const web = granted[WEB_BROWSER_PASSKEYS];
  if (
    web === true || typeof web === "string" ||
    (Array.isArray(web) && web.every((v) => typeof v === "string"))
  ) {
    out[WEB_BROWSER_PASSKEYS] = web as Entitlement;
  }
  return out;
}

function xmlEscape(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function plistValue(v: Entitlement): string {
  if (typeof v === "boolean") return v ? "<true/>" : "<false/>";
  if (typeof v === "string") return `<string>${xmlEscape(v)}</string>`;
  return `<array>${
    v.map((s) => `<string>${xmlEscape(s)}</string>`).join("")
  }</array>`;
}

/** An entitlements plist (XML) of `ents`. */
export function renderEntitlements(ents: Record<string, Entitlement>): string {
  const body = Object.entries(ents)
    .map(([k, v]) => `  <key>${xmlEscape(k)}</key>\n  ${plistValue(v)}\n`)
    .join("");
  return '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" ' +
    '"http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n' +
    `<plist version="1.0">\n<dict>\n${body}</dict>\n</plist>\n`;
}

/** What to say for a failed call: the API's own error titles, never a request's headers. */
export function apiFailure(
  status: number,
  what: string,
  body: unknown,
  keyId: string,
): string {
  const errors = (body as { errors?: { code?: string; detail?: string }[] })
    ?.errors ?? [];
  const detail = errors.map((e) => `${e.code ?? ""}: ${e.detail ?? ""}`)
    .join("; ");
  if (status === 403) {
    return `App Store Connect API key ${keyId} may not ${what} (403 FORBIDDEN). Its role ` +
      "cannot manage certificates, identifiers and profiles: raise the key's role to Admin " +
      "(or App Manager with access to Certificates, Identifiers & Profiles) in App Store " +
      `Connect → Users and Access → Integrations. ${detail}`;
  }
  if (status === 401) {
    return `App Store Connect refused API key ${keyId} (401): check NOTARY_KEY_ID, ` +
      `NOTARY_ISSUER and NOTARY_KEY_P8. ${detail}`;
  }
  return `App Store Connect: could not ${what} (HTTP ${status}). ${detail}`;
}

function need(name: string): string {
  const v = Deno.env.get(name)?.trim();
  if (!v) throw new Error(`${name} is not set`);
  return v;
}

/** The .p8 key, from base64 of its PEM (the secret's form) or the PEM itself. */
async function signingKey(p8: string): Promise<CryptoKey> {
  const pem = p8.startsWith("-----BEGIN")
    ? p8
    : new TextDecoder().decode(decodeBase64(p8.replace(/\s+/g, "")));
  const der = decodeBase64(
    pem.replace(/-----[^-]+-----/g, "").replace(/\s+/g, ""),
  );
  return await crypto.subtle.importKey(
    "pkcs8",
    der,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
}

async function jwt(
  key: CryptoKey,
  keyId: string,
  issuer: string,
): Promise<string> {
  const enc = (o: unknown) =>
    encodeBase64Url(new TextEncoder().encode(JSON.stringify(o)));
  const now = Math.floor(Date.now() / 1000);
  const input = `${enc({ alg: "ES256", kid: keyId, typ: "JWT" })}.${
    enc({
      iss: issuer,
      iat: now,
      exp: now + 15 * 60,
      aud: "appstoreconnect-v1",
    })
  }`;
  const sig = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    key,
    new TextEncoder().encode(input),
  );
  return `${input}.${encodeBase64Url(new Uint8Array(sig))}`;
}

class Asc {
  constructor(readonly token: string, readonly keyId: string) {}

  async call(
    method: string,
    url: string,
    what: string,
    body?: unknown,
  ): Promise<unknown> {
    const res = await fetch(url.startsWith("http") ? url : API + url, {
      method,
      headers: {
        authorization: `Bearer ${this.token}`,
        ...(body ? { "content-type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json: unknown;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      json = undefined; // an HTML error page: the status says enough
    }
    if (!res.ok) {
      throw new AscError(
        apiFailure(res.status, what, json, this.keyId),
        res.status,
      );
    }
    return json;
  }

  /** Every page of a list. */
  async list<T>(url: string, what: string): Promise<T[]> {
    const out: T[] = [];
    let next: string | undefined = url;
    while (next) {
      const page = await this.call("GET", next, what) as {
        data: T[];
        links?: { next?: string };
      };
      out.push(...page.data);
      next = page.links?.next;
    }
    return out;
  }
}

async function bundleIdOf(asc: Asc): Promise<string> {
  const ids = await asc.list<
    { id: string; attributes: { identifier: string } }
  >(
    `/bundleIds?filter[identifier]=${BUNDLE_ID}&limit=200`,
    "read bundle IDs",
  );
  const found = ids.find((b) => b.attributes.identifier === BUNDLE_ID);
  if (!found) {
    throw new Error(`no bundle ID ${BUNDLE_ID} in the developer account`);
  }
  return found.id;
}

async function certificateOf(asc: Asc, serial: string): Promise<string> {
  const certs = await asc.list<{
    id: string;
    attributes: {
      serialNumber: string;
      certificateType: string;
      displayName?: string;
    };
  }>("/certificates?limit=200", "read certificates");
  const found = certs.find((c) =>
    c.attributes.certificateType.startsWith("DEVELOPER_ID_APPLICATION") &&
    normalizeSerial(c.attributes.serialNumber) === normalizeSerial(serial)
  );
  if (!found) {
    throw new Error(
      `no Developer ID Application certificate with serial ${
        normalizeSerial(serial)
      } ` +
        "(the one in MACOS_CERT_P12) in the developer account",
    );
  }
  console.log(
    `Certificate: ${found.attributes.certificateType} ${
      found.attributes.displayName ?? ""
    } (serial ${normalizeSerial(serial)})`,
  );
  return found.id;
}

async function profileOf(
  asc: Asc,
  bundleIdId: string,
  certId: string,
  regenerate: boolean,
): Promise<ProfileResource> {
  const named = await asc.list<ProfileResource>(
    `/profiles?filter[name]=${encodeURIComponent(PROFILE_NAME)}` +
      "&include=bundleId,certificates&limit[certificates]=50&limit=200",
    "read profiles",
  );
  const keep = regenerate
    ? undefined
    : pickProfile(named, bundleIdId, certId, new Date());
  if (keep) {
    console.log(`Reusing the profile ${keep.attributes.uuid}`);
    return keep;
  }
  for (const stale of named.filter((p) => p.attributes.name === PROFILE_NAME)) {
    console.log(
      `Deleting the stale profile ${stale.attributes.uuid} (${stale.attributes.profileState}, ` +
        `expires ${stale.attributes.expirationDate})`,
    );
    await asc.call("DELETE", `/profiles/${stale.id}`, "delete profiles");
  }
  const made = await asc.call("POST", "/profiles", "create profiles", {
    data: {
      type: "profiles",
      attributes: { name: PROFILE_NAME, profileType: PROFILE_TYPE },
      relationships: {
        bundleId: { data: { type: "bundleIds", id: bundleIdId } },
        certificates: { data: [{ type: "certificates", id: certId }] },
      },
    },
  }) as { data: ProfileResource };
  console.log(`Created the profile ${made.data.attributes.uuid}`);
  return made.data;
}

async function tool(cmd: string, args: string[]): Promise<string> {
  const out = await new Deno.Command(cmd, {
    args,
    stdout: "piped",
    stderr: "piped",
  }).output();
  if (!out.success) {
    throw new Error(
      `${cmd} ${args[0]}: ${new TextDecoder().decode(out.stderr).trim()}`,
    );
  }
  return new TextDecoder().decode(out.stdout).trim();
}

/** A value of an XML property list, as {@linkcode parsePlist} reads it. */
export type PlistValue =
  | string
  | number
  | boolean
  | PlistValue[]
  | { [key: string]: PlistValue };

const XML_ENTITIES: Record<string, string> = {
  "&lt;": "<",
  "&gt;": ">",
  "&amp;": "&",
  "&quot;": '"',
  "&apos;": "'",
};
const unescapeXml = (s: string) =>
  s.replace(/&(lt|gt|amp|quot|apos);/g, (e) => XML_ENTITIES[e]);

/**
 * The root value of an XML property list (`security cms -D`'s output): dicts, arrays, strings,
 * dates (as their ISO text), data (as its base64 text), integers, reals and booleans. Read here
 * rather than with plutil, whose `-extract … raw` differs between macOS versions (macOS 15 failed
 * on the profile GitHub's image decoded).
 */
export function parsePlist(xml: string): PlistValue {
  const tokens =
    xml.replace(/<\?xml[^>]*>|<!DOCTYPE[^>]*>|<!--[\s\S]*?-->/g, "")
      .match(/<[^>]+>|[^<]+/g) ?? [];
  let i = 0;
  const skipSpace = () => {
    while (
      i < tokens.length && !tokens[i].startsWith("<") && !tokens[i].trim()
    ) i++;
  };
  const text = (tag: string): string => {
    let out = "";
    while (i < tokens.length && tokens[i] !== `</${tag}>`) out += tokens[i++];
    if (tokens[i] !== `</${tag}>`) throw new Error(`plist: no </${tag}>`);
    i++;
    return unescapeXml(out);
  };
  const value = (): PlistValue => {
    skipSpace();
    const t = tokens[i++];
    if (t === undefined) throw new Error("plist: ended early");
    if (t === "<dict/>") return {};
    if (t === "<array/>") return [];
    if (t === "<string/>" || t === "<data/>") return "";
    if (t === "<true/>") return true;
    if (t === "<false/>") return false;
    if (t === "<plist>" || t.startsWith("<plist ")) {
      const v = value();
      skipSpace();
      return v;
    }
    if (t === "<dict>") {
      const out: { [key: string]: PlistValue } = {};
      for (;;) {
        skipSpace();
        if (tokens[i] === "</dict>") {
          i++;
          return out;
        }
        if (tokens[i++] !== "<key>") {
          throw new Error("plist: dict without <key>");
        }
        const key = text("key");
        out[key] = value();
      }
    }
    if (t === "<array>") {
      const out: PlistValue[] = [];
      for (;;) {
        skipSpace();
        if (tokens[i] === "</array>") {
          i++;
          return out;
        }
        out.push(value());
      }
    }
    const m = t.match(/^<(string|date|data|integer|real)>$/);
    if (m) {
      const raw = text(m[1]);
      if (m[1] === "integer" || m[1] === "real") return Number(raw.trim());
      if (m[1] === "data") return raw.replace(/\s+/g, "");
      return m[1] === "date" ? raw.trim() : raw;
    }
    throw new Error(`plist: unexpected ${t}`);
  };
  return value();
}

/** The facts the release needs from a decoded profile's property list. */
export function profileFactsOf(plist: PlistValue) {
  if (typeof plist !== "object" || plist === null || Array.isArray(plist)) {
    throw new Error("the profile's property list is not a dict");
  }
  const str = (k: string) => {
    const v = plist[k];
    if (typeof v !== "string" || !v) throw new Error(`the profile has no ${k}`);
    return v;
  };
  const team = plist.TeamIdentifier;
  const ents = plist.Entitlements;
  if (!Array.isArray(team) || typeof team[0] !== "string") {
    throw new Error("the profile has no TeamIdentifier");
  }
  if (typeof ents !== "object" || ents === null || Array.isArray(ents)) {
    throw new Error("the profile has no Entitlements");
  }
  return {
    name: str("Name"),
    uuid: str("UUID"),
    teamId: team[0],
    expires: str("ExpirationDate"),
    entitlements: ents as Record<string, unknown>,
  };
}

/** The decoded profile's facts (`security cms -D`, read by {@linkcode parsePlist}). */
async function profileFacts(profile: string, dir: string) {
  const plist = join(dir, "qutty-profile.plist");
  try {
    await tool("security", ["cms", "-D", "-i", profile, "-o", plist]);
    return profileFactsOf(parsePlist(await Deno.readTextFile(plist)));
  } finally {
    await Deno.remove(plist).catch(() => {});
  }
}

async function main(): Promise<void> {
  const dir = need("RUNNER_TEMP");
  const keyId = need("ASC_KEY_ID");
  const token = await jwt(
    await signingKey(need("ASC_KEY_P8")),
    keyId,
    need("ASC_ISSUER_ID"),
  );
  const asc = new Asc(token, keyId);
  const bundleIdId = await bundleIdOf(asc);
  const certId = await certificateOf(asc, need("SIGNING_CERT_SERIAL"));
  const regenerate = Deno.args.includes("--regenerate") ||
    Deno.env.get("APPLE_PROFILE_REGENERATE") === "true";
  const resource = await profileOf(asc, bundleIdId, certId, regenerate);
  const content = resource.attributes.profileContent;
  if (!content) {
    throw new Error("the API returned the profile without its content");
  }

  const profile = join(dir, "qutty.provisionprofile");
  await Deno.writeFile(profile, decodeBase64(content));
  const facts = await profileFacts(profile, dir);
  const ents = signingEntitlements(facts.teamId, facts.entitlements);
  const entsFile = join(dir, "qutty-entitlements.plist");
  await Deno.writeTextFile(entsFile, renderEntitlements(ents));

  console.log(
    `Profile: "${facts.name}" UUID ${facts.uuid}, team ${facts.teamId}`,
  );
  console.log(`Expires: ${facts.expires}`);
  console.log(`Grants: ${JSON.stringify(facts.entitlements, null, 2)}`);
  console.log(`Signing with: ${JSON.stringify(ents, null, 2)}`);
  if (!(WEB_BROWSER_PASSKEYS in ents)) {
    console.log(
      `(${WEB_BROWSER_PASSKEYS} is not granted yet: signed without it)`,
    );
  }
  console.log(`Wrote ${profile} and ${entsFile}`);
}

if (import.meta.main) {
  try {
    await main();
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error(`::error::${msg}`);
    Deno.exit(e instanceof AscError && e.status === 403 ? 3 : 1);
  }
}
