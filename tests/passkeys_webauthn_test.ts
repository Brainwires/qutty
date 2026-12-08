// lib/passkeys/webauthn.ts and what it stands on (cbor.ts, der.ts, rp-id.ts): the spec's byte
// layouts as vectors, the encoders against a reference decoder, and whole ceremonies checked the
// way a relying party's server would (tests/passkeys_helpers.ts). Every key lives in an
// in-memory secure store: nothing touches the real keychain.

import { assert, assertEquals, assertRejects } from "@std/assert";
import { decode } from "cborg";
import { type Bytes, toBase64Url } from "../lib/passkeys/bytes.ts";
import { type CborValue, encodeCbor } from "../lib/passkeys/cbor.ts";
import { p1363ToDer } from "../lib/passkeys/der.ts";
import { rpIdAllowed, webauthnOriginHost } from "../lib/passkeys/rp-id.ts";
import type { UvResult } from "../lib/passkeys/uv.ts";
import {
  attestationObjectNone,
  type AuthenticatorDeps,
  buildAuthenticatorData,
  buildClientDataJSON,
  candidateAccounts,
  clientCapabilities,
  coseEs256Key,
  createCredential,
  type CreatedCredential,
  FLAG,
  getAssertion,
  QUTTY_AAGUID,
  WebAuthnError,
} from "../lib/passkeys/webauthn.ts";
import {
  creationOptions,
  derToP1363,
  engineOrigin,
  fixedVerifier,
  memoryStore,
  never,
  parseAuthData,
  rpVerifyAssertion,
  rpVerifyRegistration,
  scriptedUi,
} from "./passkeys_helpers.ts";

const hex = (bytes: Uint8Array) =>
  [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const filled = (n: number, byte: number) => new Uint8Array(n).fill(byte);
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

const ORIGIN = "https://accounts.example.com";
const RP = "example.com";
const CHALLENGE = Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14);
/** SHA-256("example.com"). */
const RP_HASH =
  "a379a6f6eeafb9a55e378c118034e2751e682fab9f2d30ab13d2125586ce1947";

/** A fresh store, UI and verifier, and the ceremonies' deps over them. */
function setup(
  over: {
    uv?: UvResult;
    ui?: Parameters<typeof scriptedUi>[0];
    system?: boolean;
    timeouts?: AuthenticatorDeps["timeouts"];
  } = {},
) {
  let clock = 1_000;
  const m = memoryStore(() => clock += 10);
  const ui = scriptedUi(over.ui);
  const uv = fixedVerifier(over.uv ?? "verified");
  const deps: AuthenticatorDeps = {
    store: m.store,
    ui,
    uv,
    ...(over.system === undefined ? {} : { system: over.system }),
    ...(over.timeouts ? { timeouts: over.timeouts } : {}),
  };
  return { ...m, ui, uv, deps };
}

/** Make a passkey on example.com for the account `user` (a byte and a name). */
async function register(
  deps: AuthenticatorDeps,
  user = 1,
): Promise<CreatedCredential> {
  const made = await createCredential(deps, {
    origin: engineOrigin(ORIGIN),
    options: creationOptions({
      user: {
        id: Uint8Array.of(user),
        name: `user${user}@example.com`,
        displayName: `User ${user}`,
      },
    }),
  });
  assert(made.kind === "credential");
  return made;
}

async function rejectsWith(
  run: () => Promise<unknown>,
  name: string,
): Promise<void> {
  const err = await assertRejects(run, WebAuthnError);
  assertEquals(err.name, name);
}

// --- Spec vectors: clientDataJSON ----------------------------------------------------------

Deno.test("clientDataJSON: the spec's serialization, field for field", () => {
  assertEquals(
    text(buildClientDataJSON({
      type: "webauthn.create",
      challenge: Uint8Array.of(1, 2, 3),
      origin: "https://example.com",
      crossOrigin: false,
    })),
    '{"type":"webauthn.create","challenge":"AQID","origin":"https://example.com","crossOrigin":false}',
  );
  assertEquals(
    text(buildClientDataJSON({
      type: "webauthn.get",
      challenge: Uint8Array.of(0xfb, 0xff, 0xfe),
      origin: "https://pay.example",
      crossOrigin: true,
      topOrigin: "https://shop.example",
    })),
    '{"type":"webauthn.get","challenge":"-__-","origin":"https://pay.example","crossOrigin":true,"topOrigin":"https://shop.example"}',
  );
  // topOrigin is written only when cross-origin.
  assertEquals(
    text(buildClientDataJSON({
      type: "webauthn.get",
      challenge: Uint8Array.of(0),
      origin: "https://a.example",
      crossOrigin: false,
      topOrigin: "https://a.example",
    })),
    '{"type":"webauthn.get","challenge":"AA","origin":"https://a.example","crossOrigin":false}',
  );
});

Deno.test("clientDataJSON: CCDToString escapes quotes, backslashes and controls only", () => {
  const json = text(buildClientDataJSON({
    type: "webauthn.get",
    challenge: Uint8Array.of(0),
    origin: 'a"b\\c\nd\u001fé/<',
    crossOrigin: false,
  }));
  assertEquals(
    json,
    '{"type":"webauthn.get","challenge":"AA","origin":"a\\"b\\\\c\\u000ad\\u001fé/<","crossOrigin":false}',
  );
  assertEquals(JSON.parse(json).origin, 'a"b\\c\nd\u001fé/<');
});

// --- Spec vectors: authenticator data ------------------------------------------------------

Deno.test("authenticatorData: an assertion's 37 bytes, rpIdHash, flags, signCount 0", async () => {
  const up = await buildAuthenticatorData(RP, { userVerified: false });
  assertEquals(hex(up), `${RP_HASH}01` + "00000000");
  const uv = await buildAuthenticatorData(RP, { userVerified: true });
  assertEquals(hex(uv), `${RP_HASH}05` + "00000000");
  assertEquals(FLAG, {
    UP: 0x01,
    UV: 0x04,
    BE: 0x08,
    BS: 0x10,
    AT: 0x40,
    ED: 0x80,
  });
});

Deno.test("authenticatorData: attested credential data, AAGUID, id length, id, COSE key", async () => {
  const data = await buildAuthenticatorData(RP, {
    userVerified: true,
    attested: {
      credentialId: filled(32, 0xaa),
      publicKey: { x: filled(32, 0x11), y: filled(32, 0x22) },
    },
  });
  assertEquals(QUTTY_AAGUID, "253bb41c-e869-41b1-b1aa-38771a890459");
  assertEquals(
    hex(data),
    RP_HASH +
      "45" + // UP | UV | AT
      "00000000" + // signCount
      "253bb41ce86941b1b1aa38771a890459" + // AAGUID
      "0020" + // credential id length
      "aa".repeat(32) +
      "a5" + "0102" + "0326" + "2001" + // {1: 2, 3: -7, -1: 1,
      "215820" + "11".repeat(32) + // -2: x,
      "225820" + "22".repeat(32), // -3: y}
  );
  assertEquals(data.length, 37 + 16 + 2 + 32 + 77);
  const parsed = parseAuthData(data);
  assertEquals(parsed.flags, FLAG.UP | FLAG.UV | FLAG.AT);
  assertEquals(parsed.cose!.get(-2), filled(32, 0x11));
});

// --- COSE / CBOR ---------------------------------------------------------------------------

Deno.test("CBOR: RFC 8949 Appendix A vectors", () => {
  const cases: [CborValue, string][] = [
    [0, "00"],
    [1, "01"],
    [10, "0a"],
    [23, "17"],
    [24, "1818"],
    [25, "1819"],
    [100, "1864"],
    [1000, "1903e8"],
    [1000000, "1a000f4240"],
    [1000000000000, "1b000000e8d4a51000"],
    [-1, "20"],
    [-10, "29"],
    [-100, "3863"],
    [-1000, "3903e7"],
    [false, "f4"],
    [true, "f5"],
    [null, "f6"],
    [new Uint8Array(0), "40"],
    [Uint8Array.of(1, 2, 3, 4), "4401020304"],
    ["", "60"],
    ["a", "6161"],
    ["IETF", "6449455446"],
    ["ü", "62c3bc"],
    ["水", "63e6b0b4"],
    [[], "80"],
    [[1, 2, 3], "83010203"],
    [[1, [2, 3], [4, 5]], "8301820203820405"],
    [new Map(), "a0"],
    [new Map([[1, 2], [3, 4]]), "a201020304"],
    [
      new Map<string, CborValue>([["a", 1], ["b", [2, 3]]]),
      "a26161016162820203",
    ],
  ];
  for (const [value, expected] of cases) {
    assertEquals(hex(encodeCbor(value)), expected, `${expected}`);
  }
});

Deno.test("CBOR: what is encoded decodes back with a reference decoder", () => {
  const value = new Map<string, CborValue>([
    ["n", [0, 23, 24, 255, 256, 65535, 65536, 4294967295, 4294967296, -7]],
    ["bytes", filled(300, 0x5a)],
    ["text", "passé \u{1f511}"],
    ["nested", new Map<number, CborValue>([[1, true], [-1, null]])],
  ]);
  const back = decode(encodeCbor(value), {
    useMaps: true,
    strict: true,
  }) as Map<string, unknown>;
  assertEquals(back.get("n"), [
    0,
    23,
    24,
    255,
    256,
    65535,
    65536,
    4294967295,
    4294967296,
    -7,
  ]);
  assertEquals(back.get("bytes"), filled(300, 0x5a));
  assertEquals(back.get("text"), "passé \u{1f511}");
  assertEquals(
    [...(back.get("nested") as Map<number, unknown>)],
    [[1, true], [-1, null]],
  );
  let threw = false;
  try {
    encodeCbor(1.5);
  } catch {
    threw = true;
  }
  assert(threw, "a float is refused, not rounded");
});

Deno.test("COSE: an ES256 key is the canonical 77-byte EC2 map", () => {
  const key = coseEs256Key({ x: filled(32, 1), y: filled(32, 2) });
  assertEquals(
    hex(key),
    "a501020326200121582001" + "01".repeat(31) + "22582002" + "02".repeat(31),
  );
  const map = decode(key, { useMaps: true, strict: true }) as Map<
    number,
    unknown
  >;
  assertEquals([...map.keys()], [1, 3, -1, -2, -3]);
});

Deno.test("attestation object: fmt none, an empty attStmt, the authData", async () => {
  const authData = await buildAuthenticatorData(RP, { userVerified: false });
  const object = attestationObjectNone(authData);
  assertEquals(
    hex(object),
    "a3" +
      "63666d74" + "646e6f6e65" + // "fmt": "none"
      "6761747453746d74" + "a0" + // "attStmt": {}
      "686175746844617461" + "5825" + hex(authData), // "authData": 37 bytes
  );
  const map = decode(object, { useMaps: true, strict: true }) as Map<
    string,
    unknown
  >;
  assertEquals(map.get("authData"), authData);
});

// --- ES256 / DER ---------------------------------------------------------------------------

Deno.test("DER: r and s become minimal, non-negative INTEGERs", () => {
  // r has its high bit set (a zero is put before it); s has leading zeros (dropped).
  const s = new Uint8Array(32);
  s[31] = 0x7f;
  const der = p1363ToDer(new Uint8Array([...filled(32, 0xff), ...s]));
  assertEquals(hex(der), "3026" + "022100" + "ff".repeat(32) + "02017f");
  assertEquals(
    hex(derToP1363(der)),
    "ff".repeat(32) + "00".repeat(31) + "7f",
  );
  // A zero s stays one zero byte.
  const zero = p1363ToDer(
    new Uint8Array([...filled(32, 0x01), ...filled(32, 0)]),
  );
  assertEquals(hex(zero), "3025" + "0220" + "01".repeat(32) + "020100");
  let threw = false;
  try {
    p1363ToDer(new Uint8Array(63));
  } catch {
    threw = true;
  }
  assert(threw, "only 64-byte signatures");
});

Deno.test("ES256: the store's DER signature verifies with WebCrypto against the public key", async () => {
  const { store } = setup();
  const { publicKey } = await store.create({
    id: "Y3JlZA",
    rpId: RP,
    userHandle: "AQ",
    userName: "ada",
    displayName: "Ada",
  });
  const key = await crypto.subtle.importKey(
    "jwk",
    {
      kty: "EC",
      crv: "P-256",
      x: toBase64Url(publicKey.x),
      y: toBase64Url(publicKey.y),
    },
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["verify"],
  );
  const check = (signature: Bytes, data: Bytes) =>
    crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      key,
      derToP1363(signature),
      data,
    );
  // Many signatures, so r and s of every shape (short, high bit set) go through the encoder.
  for (let i = 0; i < 40; i++) {
    const data = Uint8Array.of(i, 1, 2, 3);
    const signature = await store.sign("Y3JlZA", data);
    assert(await check(signature, data), `signature ${i} verifies`);
    assertEquals(await check(signature, Uint8Array.of(i, 9, 9, 9)), false);
  }
});

// --- A full round trip ---------------------------------------------------------------------

Deno.test("round trip: create, then get, verified as a relying party would", async () => {
  const { deps, ui, uv, store } = setup();
  const origin = engineOrigin(ORIGIN);
  const options = creationOptions({
    extensions: { credProps: true, someUnknownExtension: { x: 1 } },
    authenticatorSelection: { userVerification: "required" },
  });
  const created = await createCredential(deps, { origin, options });
  assert(created.kind === "credential");

  const registered = await rpVerifyRegistration(created, {
    rpId: RP,
    origin: ORIGIN,
    challenge: options.challenge,
    requireUv: true,
  });
  assertEquals(registered.credentialId, created.credentialId);
  assertEquals(created.credentialId.length, 32);
  // What the browser's response object returns.
  assertEquals(created.transports, ["internal"]);
  assertEquals(created.publicKeyAlgorithm, -7);
  assertEquals(created.authenticatorAttachment, "platform");
  assertEquals(created.clientExtensionResults, { credProps: { rk: true } });
  const attested = decode(created.attestationObject, {
    useMaps: true,
    strict: true,
  }) as Map<string, unknown>;
  assertEquals(attested.get("authData"), created.authenticatorData);
  // getPublicKey() is the same key as the COSE one, as SubjectPublicKeyInfo.
  const spki = await crypto.subtle.importKey(
    "spki",
    created.publicKey,
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["verify"],
  );
  assertEquals(
    new Uint8Array(await crypto.subtle.exportKey("raw", spki)),
    new Uint8Array(
      await crypto.subtle.exportKey("raw", registered.publicKey),
    ),
  );
  assertEquals(ui.creates, [{
    rpId: RP,
    origin: ORIGIN,
    userName: "ada@example.com",
    displayName: "Ada",
    system: false,
  }]);
  assertEquals(uv.asked, ["create a passkey for example.com"]);

  const assertion = await getAssertion(deps, {
    origin,
    options: { rpId: RP, challenge: CHALLENGE, userVerification: "required" },
  });
  assert(assertion.kind === "credential");
  const expect = {
    rpId: RP,
    origin: ORIGIN,
    challenge: CHALLENGE,
    requireUv: true,
  };
  await rpVerifyAssertion(assertion, registered.publicKey, expect);
  await rpVerifyAssertion(assertion, spki, expect);
  assertEquals(assertion.credentialId, created.credentialId);
  assertEquals(assertion.userHandle, options.user.id);
  assertEquals(assertion.clientExtensionResults, {});
  assertEquals(ui.gets.length, 1);
  assertEquals(ui.gets[0].accounts.map((a) => a.userName), [
    "ada@example.com",
  ]);
  // A relying party with another challenge, origin or rpId refuses it.
  for (
    const wrong of [
      { ...expect, challenge: Uint8Array.of(1) },
      { ...expect, origin: "https://evil.example" },
      { ...expect, rpId: "evil.example" },
    ]
  ) {
    await assertRejects(() =>
      rpVerifyAssertion(assertion, registered.publicKey, wrong)
    );
  }
  const [record] = await store.list();
  assert(record.lastUsedAt !== null, "the sign-in is noted");
  assertEquals(record.alg, -7);
});

Deno.test("round trip: the default rpId is the origin's host", async () => {
  const { deps } = setup();
  const origin = engineOrigin("http://localhost:8080");
  const options = creationOptions({ rp: { name: "Local" } });
  const created = await createCredential(deps, { origin, options });
  assert(created.kind === "credential");
  const registered = await rpVerifyRegistration(created, {
    rpId: "localhost",
    origin: "http://localhost:8080",
    challenge: options.challenge,
  });
  const assertion = await getAssertion(deps, {
    origin,
    options: { challenge: CHALLENGE },
  });
  assert(assertion.kind === "credential");
  await rpVerifyAssertion(assertion, registered.publicKey, {
    rpId: "localhost",
    origin: "http://localhost:8080",
    challenge: CHALLENGE,
  });
});

Deno.test("clientDataJSON: the engine's bytes are signed over exactly, and must describe the request", async () => {
  const { deps } = setup();
  const created = await register(deps);
  const registered = await rpVerifyRegistration(created, {
    rpId: RP,
    origin: ORIGIN,
    challenge: creationOptions().challenge,
  });
  // The engine's own serialization: another member, as the spec lets clients add.
  const engine = new TextEncoder().encode(
    `{"type":"webauthn.get","challenge":"${toBase64Url(CHALLENGE)}",` +
      `"origin":"${ORIGIN}","crossOrigin":false,"other_keys_can_be_added_here":"x"}`,
  );
  const assertion = await getAssertion(deps, {
    origin: engineOrigin(ORIGIN),
    options: { rpId: RP, challenge: CHALLENGE },
    clientDataJSON: engine,
  });
  assert(assertion.kind === "credential");
  assertEquals(assertion.clientDataJSON, engine);
  await rpVerifyAssertion(assertion, registered.publicKey, {
    rpId: RP,
    origin: ORIGIN,
    challenge: CHALLENGE,
  });

  const { deps: other, ui, vault } = setup();
  await register(other);
  for (
    const bad of [
      engine.subarray(0, 20),
      new TextEncoder().encode(text(engine).replace(ORIGIN, "https://x.com")),
      new TextEncoder().encode(text(engine).replace(".get", ".create")),
      new TextEncoder().encode(
        text(engine).replace(toBase64Url(CHALLENGE), "AAAA"),
      ),
    ]
  ) {
    await rejectsWith(() =>
      getAssertion(other, {
        origin: engineOrigin(ORIGIN),
        options: { rpId: RP, challenge: CHALLENGE },
        clientDataJSON: bad,
      }), "NotAllowedError");
  }
  assertEquals(ui.gets.length, 0, "the user is not asked");
  assertEquals(vault.signed, 0);
});

// --- rpId / Public Suffix List -------------------------------------------------------------

Deno.test("rpId: the host or a registrable suffix of it, never a public suffix", () => {
  const cases: [string, string, boolean][] = [
    ["accounts.google.com", "google.com", true],
    ["accounts.google.com", "accounts.google.com", true],
    ["google.com", "google.com", true],
    ["accounts.google.com", "com", false],
    ["google.com", "evil.com", false],
    ["evilgoogle.com", "google.com", false],
    ["google.com", "accounts.google.com", false],
    ["a.b.co.uk", "b.co.uk", true],
    ["a.b.co.uk", "co.uk", false],
    ["a.b.co.uk", "uk", false],
    // The list's private section: a site on github.io is not github.io.
    ["foo.github.io", "github.io", false],
    ["foo.github.io", "foo.github.io", true],
    ["localhost", "localhost", true],
    ["127.0.0.1", "127.0.0.1", false],
    ["example.com", "Example.com", false],
    ["example.com", "example.com:443", false],
    ["example.com", "https://example.com", false],
    ["example.com", "example.com/", false],
    ["example.com", "", false],
    ["example.com", ".com", false],
  ];
  for (const [host, rpId, ok] of cases) {
    assertEquals(rpIdAllowed(host, rpId), ok, `${rpId} from ${host}`);
  }
});

Deno.test("origin: https, or http on localhost; nothing else", () => {
  assertEquals(webauthnOriginHost("https://example.com"), "example.com");
  assertEquals(webauthnOriginHost("https://example.com:8443"), "example.com");
  assertEquals(webauthnOriginHost("http://localhost"), "localhost");
  assertEquals(webauthnOriginHost("http://localhost:3000"), "localhost");
  for (
    const bad of [
      "http://example.com",
      "http://localhost.example.com",
      "http://127.0.0.1:3000",
      "null",
      "",
      "https://example.com/",
      "https://example.com/path",
      "https://user@example.com",
      "file:///etc/passwd",
      "example.com",
    ]
  ) {
    assertEquals(webauthnOriginHost(bad), null, bad);
  }
});

Deno.test("ceremonies: a bad origin or rpId is a SecurityError before the user is asked", async () => {
  const { deps, ui, vault, store } = setup();
  await register(deps);
  ui.creates.length = 0;
  const attempts: [string, string | undefined][] = [
    ["https://accounts.google.com", "com"],
    ["https://google.com", "evil.com"],
    ["https://evil.com", RP],
    ["http://example.com", RP],
    ["http://example.com", undefined],
  ];
  for (const [from, rpId] of attempts) {
    const origin = engineOrigin(from);
    await rejectsWith(
      () =>
        createCredential(deps, {
          origin,
          options: creationOptions({ rp: { id: rpId, name: "x" } }),
        }),
      "SecurityError",
    );
    await rejectsWith(
      () =>
        getAssertion(deps, {
          origin,
          options: { rpId, challenge: CHALLENGE },
        }),
      "SecurityError",
    );
    await rejectsWith(
      () => candidateAccounts(store, origin, rpId),
      "SecurityError",
    );
  }
  assertEquals(ui.creates.length + ui.gets.length, 0);
  assertEquals([vault.generated, vault.signed], [1, 0]);
  // The allowed pairing still works.
  const ok = await getAssertion(deps, {
    origin: engineOrigin("https://login.example.com"),
    options: { rpId: RP, challenge: CHALLENGE },
  });
  assertEquals(ok.kind, "credential");
});

Deno.test("cross-origin frame: refused unless the engine vouched for its permissions policy", async () => {
  const { deps, ui } = setup();
  const frame = {
    sameOriginWithAncestors: false,
    topOrigin: "https://shop.example",
  };
  await rejectsWith(
    () =>
      createCredential(deps, {
        origin: engineOrigin(ORIGIN, frame),
        options: creationOptions(),
      }),
    "NotAllowedError",
  );
  await rejectsWith(
    () =>
      getAssertion(deps, {
        origin: engineOrigin(ORIGIN, frame),
        options: { rpId: RP, challenge: CHALLENGE },
      }),
    "NotAllowedError",
  );
  // Vouched for, but with no top origin to name: still refused.
  await rejectsWith(
    () =>
      createCredential(deps, {
        origin: engineOrigin(ORIGIN, {
          sameOriginWithAncestors: false,
          permissionsPolicyOk: true,
        }),
        options: creationOptions(),
      }),
    "NotAllowedError",
  );
  assertEquals(ui.creates.length + ui.gets.length, 0);

  const made = await createCredential(deps, {
    origin: engineOrigin(ORIGIN, { ...frame, permissionsPolicyOk: true }),
    options: creationOptions(),
  });
  assert(made.kind === "credential");
  assertEquals(
    text(made.clientDataJSON),
    `{"type":"webauthn.create","challenge":"${
      toBase64Url(creationOptions().challenge)
    }","origin":"${ORIGIN}","crossOrigin":true,"topOrigin":"https://shop.example"}`,
  );
  await rpVerifyRegistration(made, {
    rpId: RP,
    origin: ORIGIN,
    challenge: creationOptions().challenge,
    crossOrigin: true,
  });
});

// --- create --------------------------------------------------------------------------------

Deno.test("create: only ES256; a site without it gets NotSupportedError", async () => {
  const { deps, ui, vault } = setup();
  await rejectsWith(
    () =>
      createCredential(deps, {
        origin: engineOrigin(ORIGIN),
        options: creationOptions({
          pubKeyCredParams: [
            { type: "public-key", alg: -257 },
            { type: "public-key", alg: -8 },
            { type: "not-a-key", alg: -7 },
          ],
        }),
      }),
    "NotSupportedError",
  );
  assertEquals([ui.creates.length, vault.generated], [0, 0]);
  // No list at all is the spec's default, which starts with ES256.
  const made = await createCredential(deps, {
    origin: engineOrigin(ORIGIN),
    options: creationOptions({ pubKeyCredParams: [] }),
  });
  assertEquals(made.kind, "credential");
});

Deno.test("create: malformed options are a TypeError", async () => {
  const { deps, ui } = setup();
  const attempts = [
    creationOptions({ challenge: new Uint8Array(0) }),
    creationOptions({
      user: { id: new Uint8Array(0), name: "a", displayName: "a" },
    }),
    creationOptions({
      user: { id: new Uint8Array(65), name: "a", displayName: "a" },
    }),
  ];
  for (const options of attempts) {
    await rejectsWith(
      () => createCredential(deps, { origin: engineOrigin(ORIGIN), options }),
      "TypeError",
    );
  }
  await rejectsWith(
    () =>
      getAssertion(deps, {
        origin: engineOrigin(ORIGIN),
        options: { rpId: RP, challenge: new Uint8Array(0) },
      }),
    "TypeError",
  );
  assertEquals(ui.creates.length + ui.gets.length, 0);
});

Deno.test("excludeCredentials: one of ours for this rpId is InvalidStateError, after the user confirmed", async () => {
  const { deps, ui, vault } = setup();
  const first = await register(deps, 1);
  const exclude = [
    { type: "public-key", id: Uint8Array.of(7, 7, 7) },
    { type: "public-key", id: first.credentialId },
  ];
  await rejectsWith(
    () =>
      createCredential(deps, {
        origin: engineOrigin(ORIGIN),
        options: creationOptions({ excludeCredentials: exclude }),
      }),
    "InvalidStateError",
  );
  assertEquals(ui.creates.length, 2, "the user was asked first");
  assertEquals(vault.generated, 1, "no second key");

  // A user who cancels learns nothing either way: NotAllowedError.
  const cancelling = setup({ ui: { create: () => "cancel" } });
  const made = await createCredential(
    { ...cancelling.deps, ui: scriptedUi() },
    { origin: engineOrigin(ORIGIN), options: creationOptions() },
  );
  assert(made.kind === "credential");
  await rejectsWith(
    () =>
      createCredential(cancelling.deps, {
        origin: engineOrigin(ORIGIN),
        options: creationOptions({
          excludeCredentials: [{ type: "public-key", id: made.credentialId }],
        }),
      }),
    "NotAllowedError",
  );

  // Ids that are not ours, or ours for another rpId, exclude nothing.
  const elsewhere = await createCredential(deps, {
    origin: engineOrigin("https://other.example.org"),
    options: creationOptions({
      rp: { id: "other.example.org", name: "Other" },
      excludeCredentials: exclude,
    }),
  });
  assertEquals(elsewhere.kind, "credential");
  assertEquals(vault.generated, 2);
});

Deno.test("create: a new passkey for the same site and account replaces the old one", async () => {
  const { deps, store, secrets } = setup();
  const first = await register(deps, 1);
  const second = await register(deps, 1);
  await register(deps, 2);
  const list = await store.list(RP);
  assertEquals(list.length, 2);
  const ids = list.map((r) => r.id);
  assert(ids.includes(toBase64Url(second.credentialId)));
  assert(!ids.includes(toBase64Url(first.credentialId)));
  assertEquals(secrets.items.size, 2, "the replaced key is gone too");
});

Deno.test("create: a roaming authenticator or a conditional create falls through", async () => {
  const { deps, ui, vault } = setup();
  for (
    const over of [
      { authenticatorSelection: { authenticatorAttachment: "cross-platform" } },
      { mediation: "conditional" },
    ]
  ) {
    assertEquals(
      await createCredential(deps, {
        origin: engineOrigin(ORIGIN),
        options: creationOptions(over),
      }),
      { kind: "fallthrough" },
    );
  }
  assertEquals([ui.creates.length, vault.generated], [0, 0]);
});

// --- get -----------------------------------------------------------------------------------

Deno.test("allowCredentials: only the listed passkeys are candidates", async () => {
  const { deps, ui, vault } = setup();
  const a = await register(deps, 1);
  const b = await register(deps, 2);
  const origin = engineOrigin(ORIGIN);
  const allowB = [
    { type: "public-key", id: Uint8Array.of(1, 2, 3) },
    { type: "public-key", id: b.credentialId },
    { type: "something-else", id: a.credentialId },
  ];
  const assertion = await getAssertion(deps, {
    origin,
    options: { rpId: RP, challenge: CHALLENGE, allowCredentials: allowB },
  });
  assert(assertion.kind === "credential");
  assertEquals(assertion.credentialId, b.credentialId);
  assertEquals(assertion.userHandle, Uint8Array.of(2));
  assertEquals(ui.gets[0].accounts.map((x) => x.userName), [
    "user2@example.com",
  ]);

  // None of ours listed: not Qutty's request. Nobody is asked, nothing is signed.
  const before = [ui.gets.length, vault.signed];
  assertEquals(
    await getAssertion(deps, {
      origin,
      options: {
        rpId: RP,
        challenge: CHALLENGE,
        allowCredentials: [{ type: "public-key", id: Uint8Array.of(5) }],
      },
    }),
    { kind: "fallthrough" },
  );
  assertEquals([ui.gets.length, vault.signed], before);

  // A UI that answers with a passkey the request did not allow signs nothing.
  const lying = {
    ...deps,
    ui: scriptedUi({
      get: () => ({ credentialId: toBase64Url(a.credentialId) }),
    }),
  };
  await rejectsWith(
    () =>
      getAssertion(lying, {
        origin,
        options: { rpId: RP, challenge: CHALLENGE, allowCredentials: allowB },
      }),
    "NotAllowedError",
  );
  assertEquals(vault.signed, before[1]);
});

Deno.test("discoverable: with no allowCredentials the user picks among the site's accounts", async () => {
  const { deps, ui, store } = setup();
  await register(deps, 1);
  const second = await register(deps, 2);
  // Another site's passkey is never offered.
  await createCredential(deps, {
    origin: engineOrigin("https://other.example.org"),
    options: creationOptions({ rp: { name: "Other" } }),
  });
  const pickSecond = {
    ...deps,
    ui: scriptedUi({
      get: (p) => ({
        credentialId: p.accounts.find((a) =>
          a.userName === "user2@example.com"
        )!.credentialId,
      }),
    }),
  };
  for (const allowCredentials of [undefined, []]) {
    const assertion = await getAssertion(pickSecond, {
      origin: engineOrigin(ORIGIN),
      options: { rpId: RP, challenge: CHALLENGE, allowCredentials },
    });
    assert(assertion.kind === "credential");
    assertEquals(assertion.credentialId, second.credentialId);
    assertEquals(assertion.userHandle, Uint8Array.of(2));
  }
  const shown = pickSecond.ui.gets[0];
  assertEquals(shown.accounts.length, 2);
  assertEquals(shown.conditional, false);
  // The most recently used account comes first the next time.
  await getAssertion(deps, {
    origin: engineOrigin(ORIGIN),
    options: { rpId: RP, challenge: CHALLENGE },
  });
  assertEquals(ui.gets[0].accounts[0].userName, "user2@example.com");
  assertEquals((await store.list()).length, 3);

  // A site with no passkey here: not Qutty's request.
  assertEquals(
    await getAssertion(deps, {
      origin: engineOrigin("https://nothing.example.net"),
      options: { challenge: CHALLENGE },
    }),
    { kind: "fallthrough" },
  );
});

Deno.test("conditional mediation: the candidates are listed without signing, and a get has no timeout", async () => {
  const { deps, ui, uv, vault, store } = setup({
    timeouts: { fallback: 20, min: 5, max: 20 },
    ui: {
      get: async (p) => {
        await tick(60);
        return { credentialId: p.accounts[0].credentialId };
      },
    },
  });
  const created = await register(deps, 1);
  await register(deps, 2);
  uv.asked.length = 0;
  const origin = engineOrigin(ORIGIN);

  const accounts = await candidateAccounts(store, origin, RP);
  assertEquals(accounts.map((a) => a.userName).sort(), [
    "user1@example.com",
    "user2@example.com",
  ]);
  assertEquals(Object.keys(accounts[0]).sort(), [
    "createdAt",
    "credentialId",
    "displayName",
    "lastUsedAt",
    "userName",
  ]);
  assertEquals(
    (await candidateAccounts(store, origin, RP, [
      { type: "public-key", id: created.credentialId },
    ])).map((a) => a.userName),
    ["user1@example.com"],
  );
  assertEquals(
    await candidateAccounts(store, engineOrigin("https://none.example.net")),
    [],
  );
  assertEquals(
    [ui.gets.length, uv.asked.length, vault.signed],
    [0, 0, 0],
    "listing asks nobody and signs nothing",
  );

  // The pick comes after 60 ms: past the 20 ms a modal request would get.
  const assertion = await getAssertion(deps, {
    origin,
    options: { rpId: RP, challenge: CHALLENGE, mediation: "conditional" },
  });
  assertEquals(assertion.kind, "credential");
  assertEquals(ui.gets[0].conditional, true);
  assertEquals(vault.signed, 1);
  await rejectsWith(
    () =>
      getAssertion(deps, {
        origin,
        options: { rpId: RP, challenge: CHALLENGE },
      }),
    "NotAllowedError",
  );
  // Let the unanswered dialog's own timer run out.
  await tick(80);
});

Deno.test("get: silent mediation never signs", async () => {
  const { deps, ui, vault } = setup();
  await register(deps);
  await rejectsWith(
    () =>
      getAssertion(deps, {
        origin: engineOrigin(ORIGIN),
        options: { rpId: RP, challenge: CHALLENGE, mediation: "silent" },
      }),
    "NotAllowedError",
  );
  assertEquals([ui.gets.length, vault.signed], [0, 0]);
});

// --- Abort and timeout ---------------------------------------------------------------------

Deno.test("abort: the ceremony fails with AbortError, the UI is told, and a late answer signs nothing", async () => {
  let answer!: (a: { credentialId: string }) => void;
  let asked = "";
  const { deps, ui, vault } = setup({
    ui: {
      create: () => never(),
      get: (p) => {
        asked = p.accounts[0].credentialId;
        return new Promise((resolve) => answer = resolve);
      },
    },
  });
  await register({ ...deps, ui: scriptedUi() });
  const origin = engineOrigin(ORIGIN);

  const getting = new AbortController();
  const get = getAssertion(deps, {
    origin,
    options: { rpId: RP, challenge: CHALLENGE },
    signal: getting.signal,
  });
  while (!asked) await tick(1);
  assertEquals(ui.signals[0].aborted, false);
  getting.abort();
  await rejectsWith(() => get, "AbortError");
  assertEquals(ui.signals[0].aborted, true, "the dialog is told to go away");
  // The user confirms a dialog that outlived its ceremony.
  answer({ credentialId: asked });
  await tick(5);
  assertEquals(vault.signed, 0);

  const creating = new AbortController();
  const create = createCredential(deps, {
    origin,
    options: creationOptions({
      user: { id: Uint8Array.of(9), name: "n", displayName: "n" },
    }),
    signal: creating.signal,
  });
  while (ui.creates.length === 0) await tick(1);
  creating.abort();
  await rejectsWith(() => create, "AbortError");
  assertEquals(vault.generated, 1, "only the first passkey's key");

  // Aborted before it began: nothing is shown at all.
  const shown = ui.creates.length + ui.gets.length;
  await rejectsWith(
    () =>
      createCredential(deps, {
        origin,
        options: creationOptions(),
        signal: AbortSignal.abort(),
      }),
    "AbortError",
  );
  await rejectsWith(
    () =>
      getAssertion(deps, {
        origin,
        options: { rpId: RP, challenge: CHALLENGE },
        signal: AbortSignal.abort(),
      }),
    "AbortError",
  );
  assertEquals(ui.creates.length + ui.gets.length, shown);
});

Deno.test("abort: during user verification nothing is created or signed", async () => {
  const { deps, vault } = setup();
  await register(deps);
  const slow = {
    ...deps,
    uv: { verify: () => never<UvResult>() },
  };
  const origin = engineOrigin(ORIGIN);
  const ac = new AbortController();
  const get = getAssertion(slow, {
    origin,
    options: { rpId: RP, challenge: CHALLENGE },
    signal: ac.signal,
  });
  const create = createCredential(slow, {
    origin,
    options: creationOptions({
      user: { id: Uint8Array.of(9), name: "n", displayName: "n" },
    }),
    signal: ac.signal,
  });
  await tick(5);
  ac.abort();
  const ended = await Promise.allSettled([get, create]);
  assertEquals(
    ended.map((e) => e.status === "rejected" && e.reason.name),
    ["AbortError", "AbortError"],
  );
  assertEquals([vault.generated, vault.signed], [1, 0]);
});

Deno.test("timeout: an unanswered ceremony ends in NotAllowedError", async () => {
  const { deps, ui, vault } = setup({
    timeouts: { fallback: 30, min: 10, max: 40 },
    ui: { create: () => never(), get: () => never() },
  });
  await register({ ...deps, ui: scriptedUi() });
  const origin = engineOrigin(ORIGIN);
  // A requested timeout below the minimum is raised to it, one above the maximum lowered.
  for (const timeout of [undefined, 1, 60_000]) {
    const started = Date.now();
    await rejectsWith(
      () =>
        getAssertion(deps, {
          origin,
          options: { rpId: RP, challenge: CHALLENGE, timeout },
        }),
      "NotAllowedError",
    );
    assert(Date.now() - started >= 8, "not before the minimum");
    await rejectsWith(
      () =>
        createCredential(deps, {
          origin,
          options: creationOptions({ timeout }),
        }),
      "NotAllowedError",
    );
  }
  assert(ui.signals.every((s) => s.aborted), "every dialog is told to go");
  assertEquals([vault.generated, vault.signed], [1, 0]);
});

// --- User verification ---------------------------------------------------------------------

Deno.test("UV: required and unavailable fails; preferred goes on with UP only", async () => {
  const { deps, ui, uv, vault } = setup({ uv: "unavailable" });
  const origin = engineOrigin(ORIGIN);
  await rejectsWith(
    () =>
      createCredential(deps, {
        origin,
        options: creationOptions({
          authenticatorSelection: { userVerification: "required" },
        }),
      }),
    "NotAllowedError",
  );
  assertEquals(vault.generated, 0, "no key without the required verification");

  for (const userVerification of [undefined, "preferred", "discouraged"]) {
    const made = await createCredential(deps, {
      origin,
      options: creationOptions({
        authenticatorSelection: { userVerification },
      }),
    });
    assert(made.kind === "credential");
    assertEquals(
      parseAuthData(made.authenticatorData).flags,
      FLAG.UP | FLAG.AT,
      `${userVerification}: UP and AT, no UV`,
    );
  }

  await rejectsWith(
    () =>
      getAssertion(deps, {
        origin,
        options: {
          rpId: RP,
          challenge: CHALLENGE,
          userVerification: "required",
        },
      }),
    "NotAllowedError",
  );
  assertEquals(
    vault.signed,
    0,
    "no signature without the required verification",
  );
  assertEquals(ui.gets.length, 1, "the user was asked before verification");

  for (const userVerification of [undefined, "preferred", "discouraged"]) {
    const assertion = await getAssertion(deps, {
      origin,
      options: { rpId: RP, challenge: CHALLENGE, userVerification },
    });
    assert(assertion.kind === "credential");
    assertEquals(parseAuthData(assertion.authenticatorData).flags, FLAG.UP);
  }
  // "discouraged" does not even ask.
  assertEquals(uv.asked.length, 2 + 2 + 2);
});

Deno.test("UV: verified sets the flag; discouraged does not ask; cancelled never signs", async () => {
  const { deps, uv, vault } = setup({ uv: "verified" });
  const origin = engineOrigin(ORIGIN);
  await register(deps);
  uv.asked.length = 0;
  for (
    const [userVerification, flags, asked] of [
      ["required", FLAG.UP | FLAG.UV, 1],
      ["preferred", FLAG.UP | FLAG.UV, 2],
      [undefined, FLAG.UP | FLAG.UV, 3],
      ["discouraged", FLAG.UP, 3],
    ] as const
  ) {
    const assertion = await getAssertion(deps, {
      origin,
      options: { rpId: RP, challenge: CHALLENGE, userVerification },
    });
    assert(assertion.kind === "credential");
    assertEquals(parseAuthData(assertion.authenticatorData).flags, flags);
    assertEquals(uv.asked.length, asked);
  }
  assertEquals(uv.asked[0], "sign in to example.com");

  const cancelled = { ...deps, uv: fixedVerifier("cancelled") };
  const signed = vault.signed;
  const generated = vault.generated;
  for (const userVerification of ["required", "preferred"]) {
    await rejectsWith(
      () =>
        getAssertion(cancelled, {
          origin,
          options: { rpId: RP, challenge: CHALLENGE, userVerification },
        }),
      "NotAllowedError",
    );
    await rejectsWith(
      () =>
        createCredential(cancelled, {
          origin,
          options: creationOptions({
            authenticatorSelection: { userVerification },
          }),
        }),
      "NotAllowedError",
    );
  }
  assertEquals([vault.signed, vault.generated], [signed, generated]);
});

// --- The confirmation gate -----------------------------------------------------------------

Deno.test("gate: nothing is created or signed unless the user confirms", async () => {
  const { deps, ui, uv, vault, store, secrets } = setup({
    ui: { create: () => "cancel", get: () => "cancel" },
  });
  const origin = engineOrigin(ORIGIN);
  await rejectsWith(
    () => createCredential(deps, { origin, options: creationOptions() }),
    "NotAllowedError",
  );
  assertEquals(ui.creates.length, 1, "the user was asked");
  assertEquals(uv.asked.length, 0, "verification comes after the confirmation");
  assertEquals(vault.generated, 0);
  assertEquals(await store.list(), []);
  assertEquals(secrets.items.size, 0);

  await register({ ...deps, ui: scriptedUi() });
  uv.asked.length = 0;
  await rejectsWith(
    () =>
      getAssertion(deps, {
        origin,
        options: { rpId: RP, challenge: CHALLENGE },
      }),
    "NotAllowedError",
  );
  assertEquals(ui.gets.length, 1);
  assertEquals([uv.asked.length, vault.signed], [0, 0]);

  // A UI that fails, or answers nonsense, is a cancel.
  for (
    const broken of [
      scriptedUi({
        get: () => Promise.reject(new Error("the dialog broke")),
        create: () => Promise.reject(new Error("the dialog broke")),
      }),
      scriptedUi({
        get: () => "yes" as unknown as "cancel",
        create: () => "yes" as unknown as "cancel",
      }),
      scriptedUi({
        get: () => ({ credentialId: "bm90LW9uZS1vZi10aGVt" }),
        create: () => "system",
      }),
    ]
  ) {
    await rejectsWith(
      () =>
        getAssertion({ ...deps, ui: broken }, {
          origin,
          options: { rpId: RP, challenge: CHALLENGE },
        }),
      "NotAllowedError",
    );
    await rejectsWith(
      () =>
        createCredential({ ...deps, ui: broken }, {
          origin,
          options: creationOptions({
            user: { id: Uint8Array.of(8), name: "n", displayName: "n" },
          }),
        }),
      "NotAllowedError",
    );
  }
  assertEquals([vault.generated, vault.signed], [1, 0]);
});

Deno.test('system: "Use another passkey" falls through only when the engine has native WebAuthn', async () => {
  const withSystem = setup({
    system: true,
    ui: { create: () => "system", get: () => "system" },
  });
  await register({ ...withSystem.deps, ui: scriptedUi() });
  const origin = engineOrigin(ORIGIN);
  assertEquals(
    await createCredential(withSystem.deps, {
      origin,
      options: creationOptions(),
    }),
    { kind: "fallthrough" },
  );
  assertEquals(
    await getAssertion(withSystem.deps, {
      origin,
      options: { rpId: RP, challenge: CHALLENGE },
    }),
    { kind: "fallthrough" },
  );
  assertEquals(withSystem.ui.creates[0].system, true);
  assertEquals(withSystem.ui.gets[0].system, true);
  assertEquals([withSystem.vault.generated, withSystem.vault.signed], [1, 0]);

  // Without it the choice is not offered, and a UI that answers it anyway cancelled.
  const without = setup({
    ui: { create: () => "system", get: () => "system" },
  });
  await register({ ...without.deps, ui: scriptedUi() });
  await rejectsWith(
    () =>
      createCredential(without.deps, { origin, options: creationOptions() }),
    "NotAllowedError",
  );
  await rejectsWith(
    () =>
      getAssertion(without.deps, {
        origin,
        options: { rpId: RP, challenge: CHALLENGE },
      }),
    "NotAllowedError",
  );
  assertEquals(without.ui.creates[0].system, false);
});

Deno.test("capabilities: what the provider supports, PRF and largeBlob not", () => {
  const caps = clientCapabilities(false);
  assertEquals(caps.passkeyPlatformAuthenticator, true);
  // No autofill picker yet: conditional mediation is not claimed unless asked for.
  assertEquals(caps.conditionalGet, false);
  assertEquals(clientCapabilities(false, true).conditionalGet, true);
  assertEquals(caps.userVerifyingPlatformAuthenticator, false);
  assertEquals(caps["extension:credProps"], true);
  assertEquals(caps["extension:prf"], false);
  assertEquals(caps["extension:largeBlob"], false);
  assertEquals(
    clientCapabilities(true).userVerifyingPlatformAuthenticator,
    true,
  );
});
