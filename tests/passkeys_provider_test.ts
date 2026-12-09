// Qutty's passkeys over Denext 4.26's WebAuthn provider hook and platform authenticator
// (desktop/passkeys-platform.ts, desktop/passkeys.ts): the request mapping, the answer shapes,
// abort and cancel, the offer switch, per-profile keys, key protection and user verification.
// Everything runs against a fake `setWebAuthnProvider` and a fake authenticator whose keys are
// WebCrypto keys in memory: never the OS's keychain, never a real prompt.

import { assert, assertEquals } from "@std/assert";
import type {
  DesktopAuthenticator,
  DesktopAuthenticatorCapabilities,
  DesktopAuthenticatorKey,
  DesktopExtensionHost,
  DesktopUserVerificationResult,
  DesktopVerifyUserOptions,
  DesktopWebAuthnProviderHandler,
  DesktopWebAuthnProviderOptions,
  DesktopWebAuthnRequest,
  DesktopWebAuthnResponse,
} from "denext/desktop";
import passkeysExtension, {
  createQuestion,
  PasskeyService,
} from "../desktop/passkeys.ts";
import {
  authenticatorVault,
  authenticatorVerifier,
  ceremonyIdOf,
  hookEventOf,
  hookResponseOf,
  passkeyProvider,
  passkeyTag,
  passkeyTagPrefix,
  providerOptions,
  wipeProfileKeys,
} from "../desktop/passkeys-platform.ts";
import { profileKeeper } from "../desktop/profiles.ts";
import {
  fromBase64Url,
  sha256,
  toBase64Url,
  utf8,
} from "../lib/passkeys/bytes.ts";
import {
  isHardwareProtection,
  protectionLabel,
} from "../lib/passkeys/client.ts";
import { p1363ToDer } from "../lib/passkeys/der.ts";
import type {
  AuthenticationResponseJSON,
  PasskeyHookEvent,
  RegistrationResponseJSON,
} from "../lib/passkeys/hook.ts";
import { memoryPasskeyIo, PasskeyStore } from "../lib/passkeys/store.ts";
import { FLAG } from "../lib/passkeys/webauthn.ts";
import {
  never,
  parseAuthData,
  rpVerifyAssertion,
  rpVerifyRegistration,
} from "./passkeys_helpers.ts";
import { ctxOf, fakeExtensionHost } from "./session_helpers.ts";

const ORIGIN = "https://login.example.com";
const RP = "example.com";
const CREATE_CHALLENGE = Uint8Array.of(3, 1, 4, 1, 5, 9, 2, 6);
const GET_CHALLENGE = Uint8Array.of(2, 7, 1, 8, 2, 8, 1, 8);
const WORK = "p-abcd1234";
const tick = (ms = 1) => new Promise((r) => setTimeout(r, ms));

// --- Fakes -----------------------------------------------------------------------------------

const ALL_CAPS: DesktopAuthenticatorCapabilities = {
  userVerification: true,
  keys: true,
  secureEnclave: true,
  tpm: false,
  boundUserVerification: false,
};

/** An authenticator whose keys are WebCrypto keys in memory and whose prompt answers `verify`. */
function fakeAuthenticator(opts: {
  caps?: Partial<DesktopAuthenticatorCapabilities>;
  verify?: DesktopUserVerificationResult;
  /** `hardwareOnly` creates fail (a Mac without the access group). */
  hardwareFails?: boolean;
} = {}) {
  const caps = { ...ALL_CAPS, ...opts.caps };
  const keys = new Map<
    string,
    { key: CryptoKey; doc: DesktopAuthenticatorKey }
  >();
  const creates: { tag: string; hardwareOnly: boolean }[] = [];
  const verifies: DesktopVerifyUserOptions[] = [];
  const auth: DesktopAuthenticator = {
    capabilities: () => Promise.resolve({ ...caps }),
    verifyUser(options) {
      verifies.push(options);
      return Promise.resolve({ result: opts.verify ?? "verified" });
    },
    keys: {
      async create(tag, options) {
        const hardwareOnly = options?.hardwareOnly === true;
        creates.push({ tag, hardwareOnly });
        if (keys.has(tag)) throw new Deno.errors.AlreadyExists(tag);
        const hardware = caps.secureEnclave || caps.tpm;
        if (hardwareOnly && (!hardware || opts.hardwareFails)) {
          throw new Deno.errors.NotSupported("no hardware key here");
        }
        const pair = await crypto.subtle.generateKey(
          { name: "ECDSA", namedCurve: "P-256" },
          true,
          ["sign", "verify"],
        );
        const point = new Uint8Array(
          await crypto.subtle.exportKey("raw", pair.publicKey),
        );
        const doc: DesktopAuthenticatorKey = {
          tag,
          protection: hardwareOnly
            ? (caps.tpm ? "tpm" : "secure-enclave")
            : "software",
          userVerification: "none",
          algorithm: -7,
          publicKey: toBase64Url(point),
          cosePublicKey: "",
        };
        keys.set(tag, { key: pair.privateKey, doc });
        return { ...doc };
      },
      async sign(tag, data, options) {
        const k = keys.get(tag);
        if (!k) throw new Deno.errors.NotFound(tag);
        assertEquals(options?.format ?? "der", "der");
        const raw = new Uint8Array(
          await crypto.subtle.sign(
            { name: "ECDSA", hash: "SHA-256" },
            k.key,
            new Uint8Array(data),
          ),
        );
        return p1363ToDer(raw);
      },
      get(tag) {
        const k = keys.get(tag);
        return k
          ? Promise.resolve({ ...k.doc })
          : Promise.reject(new Deno.errors.NotFound(tag));
      },
      delete(tag) {
        if (!keys.delete(tag)) {
          return Promise.reject(new Deno.errors.NotFound(tag));
        }
        return Promise.resolve();
      },
      list(prefix = "") {
        return Promise.resolve(
          [...keys.values()]
            .map((k) => ({ ...k.doc }))
            .filter((d) => d.tag.startsWith(prefix))
            .sort((a, b) => a.tag < b.tag ? -1 : 1),
        );
      },
    },
  };
  return { auth, keys, creates, verifies };
}

/** A profile's service over the fake authenticator, with a prompter that always says yes. */
function serviceOver(
  fake: ReturnType<typeof fakeAuthenticator>,
  profile = "default",
  hardware = true,
) {
  const io = memoryPasskeyIo();
  const store = new PasskeyStore({
    vault: authenticatorVault(fake.auth.keys, {
      tagOf: (id) => passkeyTag(profile, id),
      hardware: () => Promise.resolve(hardware),
    }),
    io,
  });
  const svc = new PasskeyService({
    store,
    prompter: {
      confirmCreate: () => Promise.resolve("confirm"),
      chooseAccount: (p) =>
        Promise.resolve({ credentialId: p.accounts[0].credentialId }),
    },
    uv: authenticatorVerifier(fake.auth),
  });
  return { svc, store, io };
}

type RequestOver = Partial<Omit<DesktopWebAuthnRequest, "signal">> & {
  signal?: AbortSignal;
  userVerification?: string;
};

/** A request as Denext 4.26 delivers it, with the engine's own client data. */
async function request(
  kind: "create" | "get",
  over: RequestOver = {},
): Promise<DesktopWebAuthnRequest> {
  const challenge = kind === "create" ? CREATE_CHALLENGE : GET_CHALLENGE;
  const origin = over.origin ?? ORIGIN;
  const clientData = utf8(
    `{"type":"webauthn.${kind}","challenge":"${
      toBase64Url(challenge)
    }","origin":"${origin}","crossOrigin":false}`,
  );
  const userVerification = over.userVerification ?? "preferred";
  const options: Record<string, unknown> = kind === "create"
    ? {
      // The page named no rp.id: the engine's rpId is the one used.
      rp: { name: "Example" },
      user: { id: "AQID", name: "ada@example.com", displayName: "Ada" },
      challenge: toBase64Url(challenge),
      pubKeyCredParams: [{ type: "public-key", alg: -7 }],
      authenticatorSelection: { residentKey: "required", userVerification },
      extensions: { credProps: true },
    }
    : {
      challenge: toBase64Url(challenge),
      allowCredentials: [],
      userVerification,
    };
  return {
    id: 7,
    kind,
    origin,
    topOrigin: origin,
    sameOriginWithAncestors: true,
    rpId: RP,
    clientDataJSON: toBase64Url(clientData),
    clientDataHash: toBase64Url(await sha256(clientData)),
    mediation: "optional",
    timeout: 60_000,
    windowId: 1,
    webviewId: 3,
    window: "main",
    webView: "3",
    options,
    signal: new AbortController().signal,
    ...over,
  } as DesktopWebAuthnRequest;
}

function credentialOf<T>(answer: DesktopWebAuthnResponse): T {
  assert(
    answer.type === "credential",
    `a credential, not ${JSON.stringify(answer)}`,
  );
  return answer.credential as unknown as T;
}

/** A provider over one service, with the offer on. */
const providerFor = (svc: PasskeyService, offer = true) =>
  passkeyProvider({
    offer: () => Promise.resolve(offer),
    serviceFor: () => svc,
  });

// --- The request mapping ---------------------------------------------------------------------

Deno.test("provider: a 4.26 request maps to Qutty's hook event, the engine's facts winning", async () => {
  const req = await request("create", {
    origin: "https://login.example.com",
    topOrigin: "https://example.com",
    sameOriginWithAncestors: false,
    mediation: "required",
    timeout: 120_000,
    windowId: 4,
    id: 11,
    window: "w-4",
    options: {
      rp: { id: "evil.example", name: "Example" },
      user: { id: "AQID", name: "ada", displayName: "Ada" },
      challenge: "AQ",
      timeout: 5,
    },
  });
  const event = hookEventOf(req);
  assertEquals(event.kind, "create");
  assertEquals(event.ceremonyId, "4:11");
  assertEquals(event.ceremonyId, ceremonyIdOf(req));
  assertEquals(event.window, "w-4");
  assertEquals(event.origin, "https://login.example.com");
  assertEquals(event.topOrigin, "https://example.com");
  assertEquals(event.sameOriginWithAncestors, false);
  // The backend checked a cross-origin frame's permission before calling the provider.
  assertEquals(event.permissionsPolicyOk, true);
  assertEquals(event.clientDataJSON, req.clientDataJSON);
  const options = event.options as Record<string, unknown>;
  assertEquals(options.rp, { id: RP, name: "Example" }, "the engine's rpId");
  assertEquals(options.mediation, "required");
  assertEquals(options.timeout, 120_000, "the engine's clamped timeout");

  const get = hookEventOf(
    await request("get", {
      window: "",
      options: { challenge: "AQ", rpId: "x.test" },
    }),
  );
  assertEquals((get.options as Record<string, unknown>).rpId, RP);
  assertEquals(get.window, undefined, "an untracked window names none");
  // The request itself is left alone.
  assertEquals((req.options.rp as Record<string, unknown>).id, "evil.example");
});

Deno.test("provider: Qutty's answers take the 4.26 shapes", () => {
  assertEquals(hookResponseOf("fallthrough"), { type: "fallthrough" });
  assertEquals(hookResponseOf({ error: "InvalidStateError" }), {
    type: "error",
    name: "InvalidStateError",
  });
  assertEquals(hookResponseOf({ error: "AbortError" }), {
    type: "error",
    name: "AbortError",
  });
  // A name the hook does not take reaches the page as NotAllowedError.
  assertEquals(hookResponseOf({ error: "TypeError" }), {
    type: "error",
    name: "NotAllowedError",
  });
  const credential = {
    id: "AQ",
    rawId: "AQ",
    type: "public-key" as const,
    authenticatorAttachment: "platform" as const,
    response: {
      clientDataJSON: "e30",
      authenticatorData: "AA",
      signature: "AA",
      userHandle: "AQID",
    },
    clientExtensionResults: {},
  };
  assertEquals(hookResponseOf({ credential }), {
    type: "credential",
    credential,
  });
});

// --- End to end ------------------------------------------------------------------------------

Deno.test("provider: register then sign in through the hook, signed over the engine's client data", async () => {
  const fake = fakeAuthenticator();
  const { svc, store } = serviceOver(fake);
  const provide = providerFor(svc);

  const create = await request("create");
  const reg = credentialOf<RegistrationResponseJSON>(await provide(create));
  assertEquals(
    reg.response.clientDataJSON,
    create.clientDataJSON,
    "the engine's bytes",
  );
  const { credentialId, publicKey } = await rpVerifyRegistration({
    clientDataJSON: fromBase64Url(reg.response.clientDataJSON),
    attestationObject: fromBase64Url(reg.response.attestationObject),
  }, {
    rpId: RP,
    origin: ORIGIN,
    challenge: CREATE_CHALLENGE,
    requireUv: true,
  });
  assertEquals(toBase64Url(credentialId), reg.id);
  // The key is the authenticator's, in hardware, recorded as such.
  assertEquals(fake.creates, [{
    tag: `passkey.${reg.id}`,
    hardwareOnly: true,
  }]);
  const [record] = await store.list();
  assertEquals(record.protection, "secure-enclave");

  const get = await request("get");
  const signed = credentialOf<AuthenticationResponseJSON>(await provide(get));
  assertEquals(signed.id, reg.id);
  assertEquals(signed.response.clientDataJSON, get.clientDataJSON);
  await rpVerifyAssertion(
    {
      clientDataJSON: fromBase64Url(signed.response.clientDataJSON),
      authenticatorData: fromBase64Url(signed.response.authenticatorData),
      signature: fromBase64Url(signed.response.signature),
    },
    publicKey,
    { rpId: RP, origin: ORIGIN, challenge: GET_CHALLENGE, requireUv: true },
  );

  // Each ceremony asked the OS once, in the requesting window.
  assertEquals(fake.verifies, [
    { prompt: `create a passkey for ${RP}`, window: "main" },
    { prompt: `sign in to ${RP}`, window: "main" },
  ]);
});

Deno.test("provider: a clientDataHash that is not the engine's clientDataJSON's is refused", async () => {
  let asked = 0;
  const provide = passkeyProvider({
    offer: () => Promise.resolve(true),
    serviceFor: () => ({
      handleHook: () => {
        asked++;
        return Promise.resolve("fallthrough");
      },
      cancel: () => {},
    }),
  });
  const req = await request("get", {
    clientDataHash: toBase64Url(new Uint8Array(32)),
  });
  assertEquals(await provide(req), { type: "error", name: "NotAllowedError" });
  assertEquals(asked, 0);
});

// --- Abort and cancel ------------------------------------------------------------------------

Deno.test("provider: the request's signal cancels its ceremony", async () => {
  const cancelled: string[] = [];
  const events: PasskeyHookEvent[] = [];
  const provide = passkeyProvider({
    offer: () => Promise.resolve(true),
    serviceFor: () => ({
      handleHook: (event) => {
        events.push(event);
        return new Promise((resolve) => {
          // Resolves as the real service does once cancelled.
          const timer = setInterval(() => {
            if (cancelled.includes(event.ceremonyId)) {
              clearInterval(timer);
              resolve({ error: "AbortError" });
            }
          }, 1);
        });
      },
      cancel: (id) => void cancelled.push(id),
    }),
  });
  const abort = new AbortController();
  const pending = provide(
    await request("get", { signal: abort.signal, windowId: 2, id: 5 }),
  );
  await tick(5);
  assertEquals(events.length, 1);
  abort.abort();
  assertEquals(await pending, { type: "error", name: "AbortError" });
  assertEquals(cancelled, ["2:5"]);

  // Already aborted: nothing is started.
  const gone = new AbortController();
  gone.abort();
  assertEquals(await provide(await request("get", { signal: gone.signal })), {
    type: "error",
    name: "AbortError",
  });
  assertEquals(events.length, 1);
});

Deno.test("provider: an abort ends a real ceremony waiting on Qutty's dialog", async () => {
  const fake = fakeAuthenticator();
  const svc = new PasskeyService({
    store: new PasskeyStore({
      vault: authenticatorVault(fake.auth.keys, {
        tagOf: (id) => passkeyTag("default", id),
        hardware: () => Promise.resolve(true),
      }),
      io: memoryPasskeyIo(),
    }),
    prompter: { confirmCreate: never, chooseAccount: never },
    uv: authenticatorVerifier(fake.auth),
  });
  const abort = new AbortController();
  const pending = providerFor(svc)(
    await request("create", { signal: abort.signal }),
  );
  await tick(5);
  abort.abort();
  assertEquals(await pending, { type: "error", name: "AbortError" });
  assertEquals(fake.keys.size, 0, "no key was made");
});

// --- The offer switch ------------------------------------------------------------------------

Deno.test("provider: with the offer off every request falls through, the service never asked", async () => {
  let asked = 0;
  const provide = passkeyProvider({
    offer: () => Promise.resolve(false),
    serviceFor: () => {
      asked++;
      return undefined;
    },
  });
  assertEquals(await provide(await request("create")), { type: "fallthrough" });
  assertEquals(await provide(await request("get")), { type: "fallthrough" });
  assertEquals(asked, 0);

  // The service's own store says so too (Default's file holds the switch).
  const fake = fakeAuthenticator();
  const { svc } = serviceOver(fake);
  await svc.setOffer(false);
  assertEquals(await providerFor(svc)(await request("create")), {
    type: "fallthrough",
  });
  assertEquals(fake.creates.length, 0);
});

// --- Per-profile keys ------------------------------------------------------------------------

Deno.test("keys: named per profile, and a deleted profile's keys are wiped, no other's", async () => {
  assertEquals(passkeyTag("default", "abc_-1"), "passkey.abc_-1");
  assertEquals(passkeyTag(undefined, "abc"), "passkey.abc");
  assertEquals(passkeyTag(WORK, "abc"), `profiles.${WORK}.passkey.abc`);
  assertEquals(passkeyTagPrefix(WORK), `profiles.${WORK}.passkey.`);
  // A tag is 1 to 128 of A-Z a-z 0-9 . _ - : a 32-byte id in a profile fits.
  const long = passkeyTag(WORK, toBase64Url(new Uint8Array(32).fill(255)));
  assert(/^[A-Za-z0-9._-]{1,128}$/.test(long), long);

  const fake = fakeAuthenticator();
  const home = serviceOver(fake, "default");
  const work = serviceOver(fake, WORK);
  await providerFor(home.svc)(await request("create"));
  await providerFor(work.svc)(await request("create"));
  const tags = [...fake.keys.keys()];
  assertEquals(tags.length, 2);
  assert(tags.some((t) => t.startsWith("passkey.")));
  assert(tags.some((t) => t.startsWith(`profiles.${WORK}.passkey.`)));
  // Each profile signs in with its own passkey only.
  const [homeRecord] = await home.store.list();
  const [workRecord] = await work.store.list();
  const homeSigned = credentialOf<AuthenticationResponseJSON>(
    await providerFor(home.svc)(await request("get")),
  );
  assertEquals(homeSigned.id, homeRecord.id);
  assert(homeRecord.id !== workRecord.id);

  assertEquals(await wipeProfileKeys(fake.auth.keys, WORK), 1);
  assertEquals([...fake.keys.keys()], [`passkey.${homeRecord.id}`]);
});

// --- Protection ------------------------------------------------------------------------------

Deno.test("keys: hardware first when the OS has it, else the OS's software key, recorded", async () => {
  // A Mac whose Secure Enclave refuses (no access group): a software key.
  const refused = fakeAuthenticator({ hardwareFails: true });
  const a = serviceOver(refused);
  await providerFor(a.svc)(await request("create"));
  assertEquals(refused.creates.map((c) => c.hardwareOnly), [true, false]);
  assertEquals((await a.store.list())[0].protection, "software");

  // Nothing in hardware: no hardware ask at all.
  const linux = fakeAuthenticator({
    caps: { secureEnclave: false, tpm: false },
  });
  const b = serviceOver(linux, "default", false);
  await providerFor(b.svc)(await request("create"));
  assertEquals(linux.creates.map((c) => c.hardwareOnly), [false]);
  assertEquals((await b.store.list())[0].protection, "software");

  // Windows' TPM.
  const windows = fakeAuthenticator({
    caps: { secureEnclave: false, tpm: true },
  });
  const c = serviceOver(windows);
  await providerFor(c.svc)(await request("create"));
  assertEquals((await c.store.list())[0].protection, "tpm");
});

Deno.test("settings: protection is labelled, and only hardware is said to never leave", () => {
  assertEquals(protectionLabel("secure-enclave"), "Secure Enclave");
  assertEquals(protectionLabel("tpm"), "TPM");
  assertEquals(protectionLabel("software"), "Software");
  assertEquals(protectionLabel(undefined), undefined);
  assertEquals(isHardwareProtection("secure-enclave"), true);
  assertEquals(isHardwareProtection("tpm"), true);
  assertEquals(isHardwareProtection("software"), false);
  assertEquals(isHardwareProtection(undefined), false);

  const prompt = {
    rpId: RP,
    origin: ORIGIN,
    userName: "ada",
    displayName: "Ada",
    system: false,
  };
  assert(
    createQuestion(prompt, "main", true).options.detail!.includes(
      "never leaves this device",
    ),
  );
  assert(
    !createQuestion(prompt, "main", false).options.detail!.includes(
      "never leaves",
    ),
  );
  assert(!createQuestion(prompt).options.detail!.includes("never leaves"));
});

// --- User verification -----------------------------------------------------------------------

async function uvFlagFor(
  result: DesktopUserVerificationResult,
  userVerification = "preferred",
): Promise<number | string> {
  const fake = fakeAuthenticator({ verify: result });
  const { svc } = serviceOver(fake);
  const answer = await providerFor(svc)(
    await request("create", { userVerification }),
  );
  if (answer.type !== "credential") {
    return answer.type === "error" ? answer.name : answer.type;
  }
  const attestation = fromBase64Url(
    answer.credential.response.authenticatorData as string,
  );
  return parseAuthData(attestation).flags & FLAG.UV;
}

Deno.test("uv: the UV flag is set only when verifyUser says verified", async () => {
  assertEquals(await uvFlagFor("verified"), FLAG.UV);
  assertEquals(
    await uvFlagFor("unavailable"),
    0,
    "preferred goes on without UV",
  );
  assertEquals(await uvFlagFor("unavailable", "required"), "NotAllowedError");
  assertEquals(await uvFlagFor("cancelled"), "NotAllowedError");
  // A wrong password is never signed through.
  assertEquals(await uvFlagFor("failed"), "NotAllowedError");
  assertEquals(await uvFlagFor("failed", "discouraged"), 0, "not asked at all");
});

Deno.test("uv: the verifier maps verifyUser's results and passes the window", async () => {
  const asked: DesktopVerifyUserOptions[] = [];
  const results: DesktopUserVerificationResult[] = [
    "verified",
    "cancelled",
    "unavailable",
    "failed",
  ];
  const got = [];
  for (const result of results) {
    const uv = authenticatorVerifier({
      verifyUser: (o) => {
        asked.push(o);
        return Promise.resolve({ result });
      },
    });
    got.push(await uv.verify("sign in to example.com", undefined, "w-2"));
  }
  assertEquals(got, ["verified", "cancelled", "unavailable", "cancelled"]);
  assertEquals(asked[0], { prompt: "sign in to example.com", window: "w-2" });
  const broken = authenticatorVerifier({
    verifyUser: () => Promise.reject(new Error("no runtime")),
  });
  assertEquals(await broken.verify("x"), "unavailable");
});

// --- The extension ---------------------------------------------------------------------------

Deno.test("extension: installs the provider from the authenticator's capabilities; window profiles route requests", async () => {
  const dir = await Deno.makeTempDir({ prefix: "qutty-passkeys-" });
  try {
    const fake = fakeAuthenticator();
    const installed: {
      handler: DesktopWebAuthnProviderHandler | null;
      options?: DesktopWebAuthnProviderOptions;
    }[] = [];
    const { host } = fakeExtensionHost();
    const confirms: number[] = [];
    passkeysExtension.setup!(
      {
        ...host,
        appSupportDir: dir,
        authenticator: fake.auth,
        setWebAuthnProvider: (
          handler: DesktopWebAuthnProviderHandler | null,
          options?: DesktopWebAuthnProviderOptions,
        ) => {
          installed.push({ handler, options });
          return true;
        },
        // "Create passkey" / "Sign in": the first button.
        confirm: () => {
          confirms.push(0);
          return Promise.resolve(0);
        },
      } as unknown as DesktopExtensionHost,
    );
    await tick(5);
    assertEquals(installed.length, 1);
    // A user-verifying platform authenticator; no autofill picker, so no conditional.
    assertEquals(installed[0].options, { platform: true, conditional: false });
    assertEquals(providerOptions({ ...ALL_CAPS, userVerification: false }), {
      platform: false,
      conditional: false,
    });
    const provide = installed[0].handler!;
    const call = async (req: DesktopWebAuthnRequest) => await provide(req);
    const methods = passkeysExtension.methods as unknown as Record<
      string,
      { handler: (args: unknown, ctx: unknown) => unknown }
    >;

    // No profile told for window w-2 yet, and Qutty's own page: the engine's WebAuthn.
    assertEquals(await call(await request("create", { window: "w-2" })), {
      type: "fallthrough",
    });
    await methods.windowProfile.handler({ profile: WORK }, ctxOf("w-2"));
    assertEquals(
      await call(
        await request("create", {
          window: "w-2",
          webView: undefined,
          webviewId: 0,
        }),
      ),
      { type: "fallthrough" },
    );

    // A web tile in w-2 gets the Work profile's passkeys.
    const reg = credentialOf<RegistrationResponseJSON>(
      await call(await request("create", { window: "w-2" })),
    );
    assertEquals([...fake.keys.keys()], [`profiles.${WORK}.passkey.${reg.id}`]);
    const workList = await methods.list.handler(
      { profile: WORK },
      ctxOf("w-2"),
    ) as {
      id: string;
      protection?: string;
    }[];
    assertEquals(workList.map((r) => [r.id, r.protection]), [[
      reg.id,
      "secure-enclave",
    ]]);
    assertEquals(
      await methods.list.handler({}, ctxOf("main")),
      [],
      "Default has none",
    );

    // The offer off: everything falls through.
    await methods.setOffer.handler({ offer: false }, ctxOf("main"));
    assertEquals(await call(await request("get", { window: "w-2" })), {
      type: "fallthrough",
    });
    await methods.setOffer.handler({ offer: true }, ctxOf("main"));

    // Deleting the profile wipes its keys.
    const keeper = profileKeeper();
    const before = keeper.store();
    await keeper.setStore({
      ...before,
      profiles: [...before.profiles, {
        id: WORK,
        name: "Work",
        color: "#3366ff",
        createdAt: 1,
      }],
    });
    await keeper.setStore(before);
    assertEquals(fake.keys.size, 0);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});
