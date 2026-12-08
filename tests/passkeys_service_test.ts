// desktop/passkeys.ts: the service that answers Denext's WebAuthn provider hook (through
// lib/passkeys/hook.ts), its confirmation dialogs, cancel, the conditional pick, the offer
// switch, and what the page may call. The prompter is a fake and the keys are in an in-memory
// store: no dialog opens and nothing touches the real keychain.

import { assert, assertEquals, assertThrows } from "@std/assert";
import passkeysExtension, {
  accountLabel,
  cleanLabel,
  createQuestion,
  getQuestion,
  MAX_ACCOUNT_BUTTONS,
  nativePrompter,
  type PasskeyPrompter,
  PasskeyService,
} from "../desktop/passkeys.ts";
import { fromBase64Url, toBase64Url } from "../lib/passkeys/bytes.ts";
import { EngineOrigin } from "../lib/passkeys/engine-origin.ts";
import {
  type AuthenticationResponseJSON,
  creationOptionsFromJSON,
  type PasskeyHookAnswer,
  type PasskeyHookEvent,
  type RegistrationResponseJSON,
  requestOptionsFromJSON,
} from "../lib/passkeys/hook.ts";
import type { UserVerifier } from "../lib/passkeys/uv.ts";
import {
  buildClientDataJSON,
  type CreatePrompt,
  type GetPrompt,
  type PasskeyAccount,
  type TimeoutLimits,
  WebAuthnError,
} from "../lib/passkeys/webauthn.ts";
import {
  engineOrigin,
  fixedVerifier,
  memoryStore,
  never,
  rpVerifyAssertion,
  rpVerifyRegistration,
} from "./passkeys_helpers.ts";

const ORIGIN = "https://login.example.com";
const RP = "example.com";
const CREATE_CHALLENGE = Uint8Array.of(1, 1, 2, 3, 5, 8, 13, 21, 34, 55);
const GET_CHALLENGE = Uint8Array.of(2, 7, 1, 8, 2, 8, 1, 8, 2, 8);
const tick = (ms = 1) => new Promise((r) => setTimeout(r, ms));

type CreateAnswer = "confirm" | "cancel" | "system";
type GetAnswer = { credentialId: string } | "cancel" | "system";

/** A service over an in-memory store, with a prompter that answers as told. */
function service(
  over: {
    create?: (p: CreatePrompt) => CreateAnswer | Promise<CreateAnswer>;
    get?: (p: GetPrompt) => GetAnswer | Promise<GetAnswer>;
    uv?: UserVerifier;
    system?: boolean;
    timeouts?: TimeoutLimits;
  } = {},
) {
  const m = memoryStore();
  const shown: {
    kind: "create" | "get";
    prompt: CreatePrompt | GetPrompt;
    window: string | undefined;
  }[] = [];
  const prompter: PasskeyPrompter = {
    confirmCreate(prompt, window) {
      shown.push({ kind: "create", prompt, window });
      return Promise.resolve(over.create?.(prompt) ?? "confirm");
    },
    chooseAccount(prompt, window) {
      shown.push({ kind: "get", prompt, window });
      return Promise.resolve(
        over.get?.(prompt) ??
          { credentialId: prompt.accounts[0].credentialId },
      );
    },
  };
  const svc = new PasskeyService({
    store: m.store,
    prompter,
    uv: over.uv ?? fixedVerifier("verified"),
    ...(over.system === undefined ? {} : { system: () => over.system! }),
    ...(over.timeouts ? { timeouts: over.timeouts } : {}),
  });
  return { ...m, svc, shown };
}

/** A create event as the hook would deliver it: JSON options, the engine's clientDataJSON. */
function createEvent(
  over: Partial<PasskeyHookEvent> = {},
  options: Record<string, unknown> = {},
): PasskeyHookEvent {
  return {
    kind: "create",
    ceremonyId: "create-1",
    origin: ORIGIN,
    topOrigin: ORIGIN,
    sameOriginWithAncestors: true,
    window: "main",
    options: {
      rp: { id: RP, name: "Example" },
      user: { id: "AQID", name: "ada@example.com", displayName: "Ada" },
      challenge: toBase64Url(CREATE_CHALLENGE),
      pubKeyCredParams: [{ type: "public-key", alg: -7 }],
      authenticatorSelection: {
        residentKey: "required",
        userVerification: "preferred",
      },
      attestation: "none",
      extensions: { credProps: true },
      ...options,
    },
    clientDataJSON: toBase64Url(buildClientDataJSON({
      type: "webauthn.create",
      challenge: CREATE_CHALLENGE,
      origin: over.origin ?? ORIGIN,
      crossOrigin: false,
    })),
    ...over,
  };
}

function getEvent(
  over: Partial<PasskeyHookEvent> = {},
  options: Record<string, unknown> = {},
): PasskeyHookEvent {
  return {
    kind: "get",
    ceremonyId: "get-1",
    origin: ORIGIN,
    topOrigin: ORIGIN,
    sameOriginWithAncestors: true,
    window: "w2",
    options: {
      rpId: RP,
      challenge: toBase64Url(GET_CHALLENGE),
      userVerification: "preferred",
      ...options,
    },
    // The engine's own bytes, not ours: with a member of its own.
    clientDataJSON: new TextEncoder().encode(
      `{"type":"webauthn.get","challenge":"${toBase64Url(GET_CHALLENGE)}",` +
        `"origin":"${
          over.origin ?? ORIGIN
        }","crossOrigin":false,"engine":"native"}`,
    ),
    ...over,
  };
}

function credentialOf<T>(answer: PasskeyHookAnswer): T {
  assert(
    typeof answer === "object" && "credential" in answer,
    `a credential, not ${JSON.stringify(answer)}`,
  );
  return answer.credential as T;
}

/** Register through the hook; what the relying party stores. */
async function registered(svc: PasskeyService, event = createEvent()) {
  const credential = credentialOf<RegistrationResponseJSON>(
    await svc.handleHook(event),
  );
  const rp = await rpVerifyRegistration({
    clientDataJSON: fromBase64Url(credential.response.clientDataJSON),
    attestationObject: fromBase64Url(credential.response.attestationObject),
  }, { rpId: RP, origin: ORIGIN, challenge: CREATE_CHALLENGE });
  return { credential, ...rp };
}

// --- The hook, end to end ------------------------------------------------------------------

Deno.test("hook: a create and a get answer with credentials a relying party accepts", async () => {
  const { svc, shown } = service();
  const { credential, credentialId, publicKey } = await registered(svc);

  assertEquals(credential.type, "public-key");
  assertEquals(credential.id, credential.rawId);
  assertEquals(credential.id, toBase64Url(credentialId));
  assertEquals(credential.authenticatorAttachment, "platform");
  assertEquals(credential.response.transports, ["internal"]);
  assertEquals(credential.response.publicKeyAlgorithm, -7);
  assertEquals(credential.clientExtensionResults, { credProps: { rk: true } });
  const spki = await crypto.subtle.importKey(
    "spki",
    fromBase64Url(credential.response.publicKey),
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["verify"],
  );
  assertEquals(shown, [{
    kind: "create",
    prompt: {
      rpId: RP,
      origin: ORIGIN,
      userName: "ada@example.com",
      displayName: "Ada",
      system: false,
    },
    window: "main",
  }]);

  const event = getEvent();
  const assertion = credentialOf<AuthenticationResponseJSON>(
    await svc.handleHook(event),
  );
  assertEquals(assertion.id, credential.id);
  assertEquals(assertion.rawId, credential.id);
  assertEquals(assertion.type, "public-key");
  assertEquals(assertion.response.userHandle, "AQID");
  // Signed over the engine's own clientDataJSON bytes, returned untouched.
  assertEquals(
    fromBase64Url(assertion.response.clientDataJSON),
    event.clientDataJSON,
  );
  const response = {
    clientDataJSON: fromBase64Url(assertion.response.clientDataJSON),
    authenticatorData: fromBase64Url(assertion.response.authenticatorData),
    signature: fromBase64Url(assertion.response.signature),
  };
  const expect = {
    rpId: RP,
    origin: ORIGIN,
    challenge: GET_CHALLENGE,
    requireUv: true,
  };
  await rpVerifyAssertion(response, publicKey, expect);
  await rpVerifyAssertion(response, spki, expect);
  assertEquals(shown[1].kind, "get");
  assertEquals(shown[1].window, "w2", "asked in the requesting window");
  assertEquals(
    (shown[1].prompt as GetPrompt).accounts.map((a) => a.userName),
    ["ada@example.com"],
  );
});

Deno.test("hook: failures answer with the DOMException's name", async () => {
  const { svc, shown, vault } = service({
    create: (p) => p.userName === "cancel-me" ? "cancel" : "confirm",
    get: () => "cancel",
  });
  const answers: [PasskeyHookEvent, PasskeyHookAnswer][] = [
    [createEvent({}, { rp: { id: "com", name: "x" } }), {
      error: "SecurityError",
    }],
    [createEvent({ origin: "http://example.com" }), { error: "SecurityError" }],
    [
      createEvent({}, {
        pubKeyCredParams: [{ type: "public-key", alg: -257 }],
      }),
      {
        error: "NotSupportedError",
      },
    ],
    [createEvent({}, { challenge: "not base64url!" }), { error: "TypeError" }],
    [createEvent({}, { user: "nobody" }), { error: "TypeError" }],
    [createEvent({ options: null }), { error: "TypeError" }],
    [
      createEvent({ clientDataJSON: undefined as unknown as string }),
      { error: "TypeError" },
    ],
    // The engine's clientDataJSON is for another challenge.
    [createEvent({}, { challenge: "AAAA" }), { error: "NotAllowedError" }],
    [
      createEvent({ sameOriginWithAncestors: false }),
      { error: "NotAllowedError" },
    ],
  ];
  for (const [event, expected] of answers) {
    assertEquals(await svc.handleHook(event), expected);
  }
  assertEquals(shown.length, 0, "none of them reached the user");

  assertEquals(
    await svc.handleHook(createEvent({}, {
      user: { id: "AQ", name: "cancel-me", displayName: "x" },
    })),
    { error: "NotAllowedError" },
  );
  assertEquals(vault.generated, 0);

  // No passkey for the site: not ours, the engine's native WebAuthn takes it.
  assertEquals(await svc.handleHook(getEvent()), "fallthrough");
  await registered(svc);
  assertEquals(await svc.handleHook(getEvent()), { error: "NotAllowedError" });
  assertEquals(vault.signed, 0);
});

Deno.test("offer: turned off, every request falls through and nothing is offered", async () => {
  const { svc, shown, vault } = service();
  await registered(svc);
  const before = shown.length;
  await svc.setOffer(false);
  assertEquals(await svc.offer(), false);
  assertEquals(
    await svc.handleHook(createEvent({ ceremonyId: "c2" })),
    "fallthrough",
  );
  assertEquals(await svc.handleHook(getEvent()), "fallthrough");
  assertEquals(await svc.passkeyCandidates(engineOrigin(ORIGIN), RP), []);
  assertEquals(shown.length, before, "nobody was asked");
  assertEquals([vault.generated, vault.signed], [1, 0]);
  // The passkeys are still there, and usable once it is back on.
  assertEquals((await svc.passkeyList()).length, 1);
  await svc.setOffer(true);
  assertEquals(
    (await svc.passkeyCandidates(engineOrigin(ORIGIN), RP)).length,
    1,
  );
  credentialOf(await svc.handleHook(getEvent()));
});

Deno.test("cancel: ends the ceremony with AbortError; a late confirmation signs nothing", async () => {
  let confirm!: (a: GetAnswer) => void;
  let picked = "";
  const { svc, vault, shown } = service({
    get: (p) => {
      picked = p.accounts[0].credentialId;
      return new Promise((resolve) => confirm = resolve);
    },
  });
  await registered(svc);
  svc.cancel("nothing-running");

  const pending = svc.handleHook(getEvent({ ceremonyId: "g1" }));
  while (!picked) await tick();
  // The same ceremony id again while it runs is refused, and does not disturb the first.
  assertEquals(
    await svc.handleHook(getEvent({ ceremonyId: "g1" })),
    { error: "NotAllowedError" },
  );
  svc.cancel("g1");
  assertEquals(await pending, { error: "AbortError" });
  confirm({ credentialId: picked });
  await tick(5);
  assertEquals(vault.signed, 0);
  assertEquals(shown.filter((s) => s.kind === "get").length, 1);

  // The id is free again, and a cancel after the end does nothing.
  const next = svc.handleHook(getEvent({ ceremonyId: "g1" }));
  while (shown.filter((s) => s.kind === "get").length < 2) await tick();
  confirm({ credentialId: picked });
  credentialOf(await next);
  svc.cancel("g1");
  assertEquals(vault.signed, 1);
});

Deno.test("timeout: a dialog nobody answers ends in NotAllowedError", async () => {
  const { svc, vault } = service({
    create: () => never(),
    timeouts: { fallback: 20, min: 5, max: 30 },
  });
  assertEquals(await svc.handleHook(createEvent()), {
    error: "NotAllowedError",
  });
  assertEquals(vault.generated, 0);
});

// --- Conditional mediation -----------------------------------------------------------------

Deno.test("conditional: candidates are listed, the pick is confirmed, then signed", async () => {
  let answers: GetAnswer[] = [];
  const { svc, shown, vault } = service({
    get: (p) => answers.shift() ?? { credentialId: p.accounts[0].credentialId },
  });
  const first = await registered(svc);
  const second = await registered(
    svc,
    createEvent({ ceremonyId: "create-2" }, {
      user: { id: "BAUG", name: "bob@example.com", displayName: "Bob" },
    }),
  );
  const candidates = await svc.passkeyCandidates(engineOrigin(ORIGIN), RP);
  assertEquals(candidates.map((c: PasskeyAccount) => c.userName).sort(), [
    "ada@example.com",
    "bob@example.com",
  ]);
  const asked = shown.length;

  const pending = svc.handleHook(
    getEvent({ ceremonyId: "auto" }, { mediation: "conditional" }),
  );
  await tick(10);
  assertEquals(shown.length, asked, "no dialog until the user picks");
  assertEquals(svc.pick("other-ceremony", second.credential.id), false);
  assertEquals(svc.pick("auto", "bm90LW9mZmVyZWQ"), false, "not offered");

  // The first pick's confirmation is cancelled: the autofill keeps waiting.
  answers = ["cancel"];
  assertEquals(svc.pick("auto", first.credential.id), true);
  while (shown.length < asked + 1) await tick();
  await tick(5);
  assertEquals(vault.signed, 0);

  while (!svc.pick("auto", second.credential.id)) await tick();
  const assertion = credentialOf<AuthenticationResponseJSON>(await pending);
  assertEquals(assertion.id, second.credential.id);
  assertEquals(assertion.response.userHandle, "BAUG");
  const confirmations = shown.slice(asked).map((s) => s.prompt as GetPrompt);
  assertEquals(confirmations.length, 2);
  assertEquals(
    confirmations.map((
      p,
    ) => [p.conditional, p.accounts.map((a) => a.userName)]),
    [[true, ["ada@example.com"]], [true, ["bob@example.com"]]],
  );
  await rpVerifyAssertion(
    {
      clientDataJSON: fromBase64Url(assertion.response.clientDataJSON),
      authenticatorData: fromBase64Url(assertion.response.authenticatorData),
      signature: fromBase64Url(assertion.response.signature),
    },
    second.publicKey,
    { rpId: RP, origin: ORIGIN, challenge: GET_CHALLENGE },
  );
  assertEquals(vault.signed, 1);
  assertEquals(svc.pick("auto", first.credential.id), false, "it is over");

  // A conditional request waits without a timeout until it is cancelled.
  const waiting = svc.handleHook(
    getEvent({ ceremonyId: "auto-2" }, { mediation: "conditional" }),
  );
  await tick(10);
  svc.cancel("auto-2");
  assertEquals(await waiting, { error: "AbortError" });
  assertEquals(vault.signed, 1);
});

// --- The system's passkeys -----------------------------------------------------------------

Deno.test('system: "Use another passkey (system)" answers fallthrough', async () => {
  let useSystem = false;
  const { svc, shown, vault } = service({
    system: true,
    create: () => useSystem ? "system" : "confirm",
    get: () => "system",
  });
  await registered(svc);
  useSystem = true;
  assertEquals(
    await svc.handleHook(createEvent({ ceremonyId: "c2" })),
    "fallthrough",
  );
  assertEquals(await svc.handleHook(getEvent()), "fallthrough");
  assert(shown.every((s) => s.prompt.system), "the choice was offered");
  assertEquals([vault.generated, vault.signed], [1, 0]);
});

// --- The origin ----------------------------------------------------------------------------

Deno.test("origin: only the hook's event makes one; a look-alike is refused", async () => {
  const { svc, shown } = service();
  await registered(svc);
  const Forged = EngineOrigin as unknown as new (
    ...args: unknown[]
  ) => EngineOrigin;
  const frame = { origin: ORIGIN, sameOriginWithAncestors: true };
  assertThrows(() => new Forged(frame), TypeError);
  assertThrows(() => new Forged(Symbol("EngineOrigin"), frame), TypeError);
  assertThrows(
    () => EngineOrigin.fromHook({ ...frame, origin: "" }),
    TypeError,
  );
  const real = EngineOrigin.fromHook(frame);
  assertThrows(() => {
    (real as { origin: string }).origin = "https://evil.example";
  }, TypeError);

  const before = shown.length;
  const lookAlike = {
    ...frame,
    topOrigin: undefined,
    permissionsPolicyOk: false,
  } as EngineOrigin;
  for (
    const attempt of [
      () =>
        svc.passkeyGet(lookAlike, {
          options: { rpId: RP, challenge: GET_CHALLENGE },
        }),
      () =>
        svc.passkeyCreate(lookAlike, {
          options: creationOptionsFromJSON(createEvent().options),
        }),
      () => svc.passkeyCandidates(lookAlike, RP),
    ]
  ) {
    let error: unknown;
    try {
      await attempt();
    } catch (err) {
      error = err;
    }
    assert(error instanceof WebAuthnError);
    assertEquals(error.name, "SecurityError");
  }
  assertEquals(shown.length, before);
});

// --- The page's side -----------------------------------------------------------------------

Deno.test("page: the extension's methods list and delete, and never create or sign", async () => {
  assertEquals(passkeysExtension.name, "passkeys");
  assertEquals(Object.keys(passkeysExtension.methods).sort(), [
    "delete",
    "list",
    "offer",
    "setOffer",
    "windowProfile",
  ]);

  const { svc, secrets } = service();
  const { credential } = await registered(svc);
  const [record] = await svc.passkeyList();
  assertEquals(record.id, credential.id);
  assertEquals([record.rpId, record.userName, record.displayName], [
    RP,
    "ada@example.com",
    "Ada",
  ]);
  assertEquals(await svc.passkeyDelete("bm9wZQ"), false);
  assertEquals(await svc.passkeyDelete(record.id), true);
  assertEquals(await svc.passkeyList(), []);
  assertEquals(secrets.items.size, 0, "the key went with it");
  assertEquals(await svc.handleHook(getEvent()), "fallthrough");
});

Deno.test("capabilities: user verification is reported only with a verifier", () => {
  assertEquals(
    service().svc.capabilities().userVerifyingPlatformAuthenticator,
    true,
  );
  const none = new PasskeyService({
    store: memoryStore().store,
    prompter: nativePrompter(() => Promise.resolve(null)),
  });
  assertEquals(none.capabilities().userVerifyingPlatformAuthenticator, false);
  assertEquals(none.capabilities()["extension:prf"], false);
});

// --- The dialogs ---------------------------------------------------------------------------

const account = (n: number, name = `user${n}`): PasskeyAccount => ({
  credentialId: `id-${n}`,
  userName: name,
  displayName: name,
  createdAt: n,
  lastUsedAt: null,
});

Deno.test("dialog: create names the site and the account; Cancel is the default", () => {
  const q = createQuestion({
    rpId: RP,
    origin: ORIGIN,
    userName: "ada@example.com",
    displayName: "Ada",
    system: false,
  }, "main");
  assertEquals(q.options.message, "Create a passkey for example.com?");
  assert(q.options.detail!.includes("Account: Ada (ada@example.com)"));
  assert(q.options.detail!.includes(`Site: ${ORIGIN}`));
  assertEquals(q.options.buttons, ["Create passkey", "Cancel"]);
  assertEquals(q.answers, ["confirm", "cancel"]);
  assertEquals([q.options.defaultId, q.options.cancelId], [1, 1]);
  assertEquals(q.options.window, "main");

  const withSystem = createQuestion({
    rpId: RP,
    origin: ORIGIN,
    userName: "ada",
    displayName: "ada",
    system: true,
  });
  assertEquals(withSystem.options.buttons, [
    "Create passkey",
    "Use another passkey (system)",
    "Cancel",
  ]);
  assertEquals(withSystem.answers, ["confirm", "system", "cancel"]);
  assertEquals([withSystem.options.defaultId, withSystem.options.cancelId], [
    2,
    2,
  ]);
  assertEquals("window" in withSystem.options, false);
});

Deno.test("dialog: sign-in is one button for one account, a button each for several", () => {
  const base = { rpId: RP, origin: ORIGIN, conditional: false, system: false };
  const one = getQuestion({ ...base, accounts: [account(1, "ada")] }, "w");
  assertEquals(one.options.message, "Sign in to example.com?");
  assert(one.options.detail!.includes("Account: ada"));
  assertEquals(one.options.buttons, ["Sign in", "Cancel"]);
  assertEquals(one.answers, [{ credentialId: "id-1" }, "cancel"]);
  assertEquals([one.options.defaultId, one.options.cancelId], [1, 1]);

  const accounts = [1, 2, 3, 4, 5, 6].map((n) => account(n));
  const many = getQuestion({ ...base, accounts, system: true });
  assertEquals(MAX_ACCOUNT_BUTTONS, 4);
  assertEquals(many.options.buttons, [
    "Sign in as user1",
    "Sign in as user2",
    "Sign in as user3",
    "Sign in as user4",
    "Use another passkey (system)",
    "Cancel",
  ]);
  assertEquals(many.answers, [
    { credentialId: "id-1" },
    { credentialId: "id-2" },
    { credentialId: "id-3" },
    { credentialId: "id-4" },
    "system",
    "cancel",
  ]);
  assertEquals([many.options.defaultId, many.options.cancelId], [5, 5]);
  assert(many.options.detail!.includes("4 most recently used of 6"));
  const two = getQuestion({ ...base, accounts: accounts.slice(0, 2) });
  assert(!two.options.detail!.includes("most recently used"));
});

Deno.test("dialog: a site's text cannot add lines or reorder the dialog", () => {
  assertEquals(
    cleanLabel("ada\n\nSite: https://bank.example‮\u0000  x"),
    "ada Site: https://bank.example x",
  );
  assertEquals(cleanLabel("a".repeat(200)).length, 80);
  assert(cleanLabel("a".repeat(200)).endsWith("…"));
  assertEquals(
    accountLabel({ userName: "", displayName: " \n " }),
    "(unnamed account)",
  );
  assertEquals(accountLabel({ userName: "ada", displayName: "" }), "ada");
  const q = createQuestion({
    rpId: RP,
    origin: ORIGIN,
    userName: "eve\nSite: https://bank.example",
    displayName: "eve\nSite: https://bank.example",
    system: false,
  });
  assertEquals(
    q.options.detail!.split("\n").filter((l) => l.startsWith("Site:")),
    [`Site: ${ORIGIN}`],
  );
});

Deno.test("dialog: the native prompter maps the pressed button; a dismissed box cancels", async () => {
  const asked: { buttons?: readonly string[]; window?: string }[] = [];
  let press: number | null = 0;
  const prompter = nativePrompter((options) => {
    asked.push({ buttons: options.buttons, window: options.window });
    return Promise.resolve(press);
  });
  const create = {
    rpId: RP,
    origin: ORIGIN,
    userName: "ada",
    displayName: "Ada",
    system: true,
  };
  assertEquals(await prompter.confirmCreate(create, "main"), "confirm");
  press = 1;
  assertEquals(await prompter.confirmCreate(create, "main"), "system");
  press = 2;
  assertEquals(await prompter.confirmCreate(create, "main"), "cancel");
  for (const dismissed of [null, 7, -1]) {
    press = dismissed;
    assertEquals(await prompter.confirmCreate(create, undefined), "cancel");
  }
  assertEquals(asked[0].window, "main");

  const get = {
    rpId: RP,
    origin: ORIGIN,
    conditional: false,
    system: false,
    accounts: [account(1), account(2)],
  };
  press = 1;
  assertEquals(await prompter.chooseAccount(get, "w"), {
    credentialId: "id-2",
  });
  press = 2;
  assertEquals(await prompter.chooseAccount(get, "w"), "cancel");
  press = null;
  assertEquals(await prompter.chooseAccount(get, "w"), "cancel");
});

// --- The wire format -----------------------------------------------------------------------

Deno.test("hook options: base64url or bytes in, well-formed descriptors only", () => {
  const options = creationOptionsFromJSON({
    rp: { id: RP, name: "Example" },
    user: { id: Uint8Array.of(1, 2), name: "ada" },
    challenge: Uint8Array.of(3, 4).buffer,
    pubKeyCredParams: [{ type: "public-key", alg: -7 }, "junk", { alg: "x" }],
    excludeCredentials: [
      { type: "public-key", id: "AQID" },
      { type: "public-key", id: "***" },
      { type: "other", id: "AQID" },
      null,
    ],
    timeout: "soon",
    mediation: "conditional",
  });
  assertEquals(options.user, {
    id: Uint8Array.of(1, 2),
    name: "ada",
    displayName: "",
  });
  assertEquals(options.challenge, Uint8Array.of(3, 4));
  assertEquals(options.pubKeyCredParams, [{ type: "public-key", alg: -7 }]);
  assertEquals(options.excludeCredentials, [{
    type: "public-key",
    id: Uint8Array.of(1, 2, 3),
  }]);
  assertEquals(options.timeout, undefined);
  assertEquals(options.mediation, "conditional");

  const request = requestOptionsFromJSON({
    challenge: "AQID",
    allowCredentials: [{ type: "public-key", id: "BAUG" }],
    timeout: 1000,
  });
  assertEquals(request.rpId, undefined);
  assertEquals(request.challenge, Uint8Array.of(1, 2, 3));
  assertEquals(request.allowCredentials, [{
    type: "public-key",
    id: Uint8Array.of(4, 5, 6),
  }]);
  assertEquals(request.timeout, 1000);
  for (const bad of [null, [], "x", {}, { challenge: 5 }]) {
    assertThrows(() => requestOptionsFromJSON(bad), WebAuthnError);
  }
});
