// Qutty's passkeys, the desktop side: a desktop extension (`passkeys`) beside `links`,
// `downloads` and the rest. Qutty is its own passkey provider for its web tiles, like 1Password
// or Bitwarden, the same on macOS, Windows and Linux. It stores passkeys only: no passwords, no
// other credentials.
//
// - One service per browser profile, each over its store (lib/passkeys/store.ts): the private
//   keys are the OS platform authenticator's (`host.authenticator`, desktop/passkeys-platform.ts:
//   Secure Enclave or TPM where there is one, else a software key the OS keeps), named per
//   profile; the records (site, account, dates, the key's protection) in the profile's
//   `passkeys.json` in the app-support folder (`profiles/<id>/passkeys.json` for a profile other
//   than Default, removed with it). A deleted profile's keys are deleted (`profileKeeper().onDeleted`).
//   The "offer passkeys" setting is Default's file's, for every profile.
// - `passkeyCreate` / `passkeyGet` run a WebAuthn ceremony (lib/passkeys/webauthn.ts). Each
//   takes an `EngineOrigin`, which only the hook adapter can make from a hook event
//   (lib/passkeys/engine-origin.ts): there is no way to call one with an origin a page chose.
//   Neither is a page-callable method of this extension.
// - Before anything is created or signed the user confirms in Qutty's own UI: the OS's message
//   box, owned by the requesting window, naming the site (rpId) and the account, with "Create
//   passkey" / "Sign in" (`nativePrompter`). It is asked by this process, so no page script (a
//   web tile's or Qutty's own) can answer it. Cancel is its default button. Then user
//   verification (lib/passkeys/uv.ts) through the OS (`authenticator.verifyUser`).
// - `passkeyCandidates` lists the accounts for conditional mediation's autofill and signs
//   nothing; a conditional `get` waits for `pick`, then asks the same confirmation. No autofill
//   UI calls `pick` yet, so the provider is installed without `conditional`.
// - `handleHook` answers one event of Denext's WebAuthn provider hook (lib/passkeys/hook.ts):
//   a credential, a DOMException name, or "fallthrough" to the engine's native WebAuthn; `cancel`
//   ends a ceremony (the page aborted or navigated). `setup` installs the hook
//   (`host.setWebAuthnProvider`, desktop/passkeys-platform.ts `passkeyProvider`): a web view's
//   request goes to its window's profile's service.
// - The page (Settings → Passwords & passkeys) can list a profile's passkeys, delete one and
//   turn the offer off: `list`, `delete`, `offer`, `setOffer`; each window tells its profile
//   (`windowProfile`), which its web tiles' requests are answered with.

import {
  defineDesktopExtension,
  type DesktopConfirmOptions,
} from "denext/desktop";
import { emptyInput, type Issue, objectSchema, str } from "./schema.ts";
import { ensureDir, writeFileAtomic } from "./libc.ts";
import { joinLike } from "../lib/os-path.ts";
import {
  DEFAULT_PROFILE_ID,
  isProfileId,
  profileFilePath,
} from "../lib/web/profiles.ts";
import { profileKeeper } from "./profiles.ts";
import {
  authenticatorVault,
  authenticatorVerifier,
  hasHardwareKeys,
  passkeyProvider,
  passkeyTag,
  providerOptions,
  wipeProfileKeys,
} from "./passkeys-platform.ts";
import { EngineOrigin } from "../lib/passkeys/engine-origin.ts";
import {
  authenticationResponseJSON,
  creationOptionsFromJSON,
  hookBytes,
  type PasskeyHookAnswer,
  type PasskeyHookEvent,
  registrationResponseJSON,
  requestOptionsFromJSON,
} from "../lib/passkeys/hook.ts";
import {
  type PasskeyIo,
  type PasskeyRecord,
  PasskeyStore,
} from "../lib/passkeys/store.ts";
import { unavailableVerifier, type UserVerifier } from "../lib/passkeys/uv.ts";
import {
  type Assertion,
  candidateAccounts,
  type CeremonyUi,
  clientCapabilities,
  createCredential,
  type CreatedCredential,
  type CreatePrompt,
  type CreationOptions,
  type CredentialDescriptor,
  type Fallthrough,
  getAssertion,
  type GetPrompt,
  type PasskeyAccount,
  type RequestOptions,
  type TimeoutLimits,
  WebAuthnError,
} from "../lib/passkeys/webauthn.ts";

/** The records' file in the app-support folder. */
const PASSKEYS_FILE = "passkeys.json";

/** How many accounts the sign-in box lists (one button each), most recently used first. */
export const MAX_ACCOUNT_BUTTONS = 4;

const SYSTEM_BUTTON = "Use another passkey (system)";

/**
 * Text a site supplied (an account's name), made safe to show in Qutty's own dialog: no control
 * or direction-override characters (a name cannot add lines or reorder the text), single
 * spaces, at most `max` characters.
 */
export function cleanLabel(text: string, max = 80): string {
  const clean = text
    // deno-lint-ignore no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

/** How an account is named in a dialog. */
export function accountLabel(
  account: { userName: string; displayName: string },
): string {
  const name = cleanLabel(account.userName);
  const display = cleanLabel(account.displayName);
  if (name && display && name !== display) return `${display} (${name})`;
  return name || display || "(unnamed account)";
}

/** A message box and what each of its buttons means. */
export interface PasskeyQuestion<A> {
  options: DesktopConfirmOptions;
  /** The answer of each button, by index. */
  answers: A[];
}

function question<A>(
  message: string,
  detail: string,
  choices: [string, A][],
  cancel: A,
  window: string | undefined,
): PasskeyQuestion<A> {
  const all: [string, A][] = [...choices, ["Cancel", cancel]];
  const cancelId = all.length - 1;
  return {
    options: {
      title: "Qutty passkeys",
      message,
      detail,
      buttons: all.map(([label]) => label),
      // Return and Escape both cancel: a passkey is never made or used by a stray key press.
      defaultId: cancelId,
      cancelId,
      kind: "info",
      ...(window === undefined ? {} : { window }),
    },
    answers: all.map(([, answer]) => answer),
  };
}

/**
 * The box before a passkey is made. `hardware`: the key is made in the Secure Enclave or the TPM,
 * the only case where it is said to never leave this device.
 */
export function createQuestion(
  prompt: CreatePrompt,
  window?: string,
  hardware = false,
): PasskeyQuestion<"confirm" | "cancel" | "system"> {
  return question<"confirm" | "cancel" | "system">(
    `Create a passkey for ${prompt.rpId}?`,
    `Account: ${accountLabel(prompt)}\nSite: ${prompt.origin}\n\n` +
      (hardware
        ? "Its private key is made in this computer's security chip and never leaves this device. It is not synced to other devices."
        : "Qutty keeps the passkey in this computer's secure store. It is not synced to other devices."),
    [
      ["Create passkey", "confirm"],
      ...(prompt.system
        ? [[SYSTEM_BUTTON, "system"] as [string, "system"]]
        : []),
    ],
    "cancel",
    window,
  );
}

type GetAnswer = { credentialId: string } | "cancel" | "system";

/** The box before a sign-in: "Sign in" for one account, a button per account for several. */
export function getQuestion(
  prompt: GetPrompt,
  window?: string,
): PasskeyQuestion<GetAnswer> {
  const shown = prompt.accounts.slice(0, MAX_ACCOUNT_BUTTONS);
  const system: [string, GetAnswer][] = prompt.system
    ? [[SYSTEM_BUTTON, "system"]]
    : [];
  if (shown.length === 1) {
    return question<GetAnswer>(
      `Sign in to ${prompt.rpId}?`,
      `Account: ${accountLabel(shown[0])}\nSite: ${prompt.origin}`,
      [["Sign in", { credentialId: shown[0].credentialId }], ...system],
      "cancel",
      window,
    );
  }
  const more = prompt.accounts.length - shown.length;
  return question<GetAnswer>(
    `Sign in to ${prompt.rpId} with a passkey`,
    `Site: ${prompt.origin}\nChoose the account to sign in with.` +
      (more > 0
        ? `\nThe ${shown.length} most recently used of ${prompt.accounts.length} are shown.`
        : ""),
    [
      ...shown.map((a): [string, GetAnswer] => [
        `Sign in as ${accountLabel(a)}`,
        { credentialId: a.credentialId },
      ]),
      ...system,
    ],
    "cancel",
    window,
  );
}

/** Qutty's own confirmation, shown in (and modal to) the requesting window. */
export interface PasskeyPrompter {
  confirmCreate(
    prompt: CreatePrompt,
    window: string | undefined,
  ): Promise<"confirm" | "cancel" | "system">;
  chooseAccount(
    prompt: GetPrompt,
    window: string | undefined,
  ): Promise<GetAnswer>;
}

/**
 * The prompter over the OS's message box (`host.confirm`). A dismissed box cancels. `hardware`
 * says whether new keys are made in the Secure Enclave or the TPM.
 */
export function nativePrompter(
  confirm: (options: DesktopConfirmOptions) => Promise<number | null>,
  hardware: () => boolean = () => false,
): PasskeyPrompter {
  const ask = async <A>(q: PasskeyQuestion<A>, cancel: A): Promise<A> => {
    const pressed = await confirm(q.options);
    return pressed === null ? cancel : q.answers[pressed] ?? cancel;
  };
  return {
    confirmCreate: (prompt, window) =>
      ask(createQuestion(prompt, window, hardware()), "cancel"),
    chooseAccount: (prompt, window) =>
      ask(getQuestion(prompt, window), "cancel"),
  };
}

/** What a ceremony is called with, beside its engine-verified origin. */
interface PasskeyRequest<O> {
  options: O;
  /** The engine's `clientDataJSON` bytes (the hook's): signed over exactly. */
  clientDataJSON?: Uint8Array;
  /** The hook's ceremony id: what `cancel` and `pick` name. */
  ceremonyId?: string;
  /** The requesting window: the confirmation is shown there. */
  window?: string;
  signal?: AbortSignal;
}

/** A ceremony in progress. */
interface Ceremony {
  abort: AbortController;
  /** A conditional `get` waiting for the user's pick; `false` for an account it did not offer. */
  pick?: (credentialId: string) => boolean;
}

export interface PasskeyServiceOptions {
  store: PasskeyStore;
  prompter: PasskeyPrompter;
  /** The OS's user verification (default: none). */
  uv?: UserVerifier;
  /** Whether the engine has native WebAuthn to fall through to (default: no). */
  system?: () => boolean;
  /** The ceremonies' timeout limits (tests shorten them). */
  timeouts?: TimeoutLimits;
}

/** Qutty's passkey provider: the store and the ceremonies over it. */
export class PasskeyService {
  readonly #store: PasskeyStore;
  readonly #prompter: PasskeyPrompter;
  readonly #uv: UserVerifier;
  readonly #system: () => boolean;
  readonly #timeouts?: TimeoutLimits;
  readonly #ceremonies = new Map<string, Ceremony>();

  constructor(opts: PasskeyServiceOptions) {
    this.#store = opts.store;
    this.#prompter = opts.prompter;
    this.#uv = opts.uv ?? unavailableVerifier;
    this.#system = opts.system ?? (() => false);
    this.#timeouts = opts.timeouts;
  }

  /** The user's step of one ceremony, in its window. */
  #ui(ceremony: Ceremony, window: string | undefined): CeremonyUi {
    return {
      confirmCreate: (prompt) => this.#prompter.confirmCreate(prompt, window),
      chooseAccount: async (prompt, signal) => {
        if (!prompt.conditional) {
          return await this.#prompter.chooseAccount(prompt, window);
        }
        // Autofill: wait for a pick, then confirm that account. A cancelled confirmation leaves
        // the autofill waiting, as dismissing a browser's does.
        while (!signal.aborted) {
          const picked = await new Promise<string | null>((resolve) => {
            if (signal.aborted) {
              resolve(null);
              return;
            }
            const finish = (value: string | null) => {
              signal.removeEventListener("abort", onAbort);
              ceremony.pick = undefined;
              resolve(value);
            };
            const onAbort = () => finish(null);
            signal.addEventListener("abort", onAbort, { once: true });
            ceremony.pick = (id) => {
              if (!prompt.accounts.some((a) => a.credentialId === id)) {
                return false;
              }
              finish(id);
              return true;
            };
          });
          if (picked === null || signal.aborted) return "cancel";
          const answer = await this.#prompter.chooseAccount({
            ...prompt,
            accounts: prompt.accounts.filter((a) => a.credentialId === picked),
          }, window);
          if (answer !== "cancel") return answer;
        }
        return "cancel";
      },
    };
  }

  /** Run one ceremony: registered under its id while it runs, so `cancel` can end it. */
  async #ceremony<O, T>(
    req: PasskeyRequest<O>,
    run: (
      deps: Parameters<typeof getAssertion>[0],
      signal: AbortSignal,
    ) => Promise<T | Fallthrough>,
  ): Promise<T | Fallthrough> {
    if (!(await this.#store.offer())) return { kind: "fallthrough" };
    const id = req.ceremonyId;
    if (id !== undefined && this.#ceremonies.has(id)) {
      throw new WebAuthnError("NotAllowedError", "the ceremony is running");
    }
    const ceremony: Ceremony = { abort: new AbortController() };
    const onAbort = () => ceremony.abort.abort();
    if (req.signal?.aborted) onAbort();
    else req.signal?.addEventListener("abort", onAbort, { once: true });
    if (id !== undefined) this.#ceremonies.set(id, ceremony);
    // The OS's prompt is owned by the requesting window where it can be.
    const uv: UserVerifier = {
      verify: (reason, signal) => this.#uv.verify(reason, signal, req.window),
    };
    try {
      return await run({
        store: this.#store,
        ui: this.#ui(ceremony, req.window),
        uv,
        system: this.#system(),
        ...(this.#timeouts ? { timeouts: this.#timeouts } : {}),
      }, ceremony.abort.signal);
    } finally {
      req.signal?.removeEventListener("abort", onAbort);
      if (id !== undefined) this.#ceremonies.delete(id);
    }
  }

  /**
   * `navigator.credentials.create()` from a web tile on `origin`. The user confirms in Qutty's
   * own dialog (and is verified) before the passkey is made.
   */
  passkeyCreate(
    origin: EngineOrigin,
    req: PasskeyRequest<CreationOptions>,
  ): Promise<CreatedCredential | Fallthrough> {
    return this.#ceremony(req, (deps, signal) =>
      createCredential(deps, {
        origin,
        options: req.options,
        clientDataJSON: req.clientDataJSON,
        signal,
      }));
  }

  /**
   * `navigator.credentials.get()` from a web tile on `origin`. The user picks the account in
   * Qutty's own dialog (and is verified) before anything is signed.
   */
  passkeyGet(
    origin: EngineOrigin,
    req: PasskeyRequest<RequestOptions>,
  ): Promise<Assertion | Fallthrough> {
    return this.#ceremony(req, (deps, signal) =>
      getAssertion(deps, {
        origin,
        options: req.options,
        clientDataJSON: req.clientDataJSON,
        signal,
      }));
  }

  /**
   * The accounts a page on `origin` could sign in with, for conditional mediation's autofill.
   * Signs nothing. Empty while the offer is off.
   */
  async passkeyCandidates(
    origin: EngineOrigin,
    rpId?: string,
    allow?: readonly CredentialDescriptor[],
  ): Promise<PasskeyAccount[]> {
    if (!(await this.#store.offer())) return [];
    return await candidateAccounts(this.#store, origin, rpId, allow);
  }

  /** Every passkey, most recently used first (Settings). */
  passkeyList(): Promise<PasskeyRecord[]> {
    return this.#store.list();
  }

  /** Delete a passkey and its key; `false` when there is no such passkey. */
  passkeyDelete(id: string): Promise<boolean> {
    return this.#store.delete(id);
  }

  /** Whether Qutty offers its passkeys in web tiles. */
  offer(): Promise<boolean> {
    return this.#store.offer();
  }

  setOffer(offer: boolean): Promise<void> {
    return this.#store.setOffer(offer);
  }

  /** End ceremony `ceremonyId` (the page aborted or navigated away): it fails with AbortError. */
  cancel(ceremonyId: string): void {
    this.#ceremonies.get(ceremonyId)?.abort.abort();
  }

  /**
   * The user picked `credentialId` in the autofill of conditional ceremony `ceremonyId`. The
   * confirmation follows; `false` when the ceremony is not waiting for a pick or did not offer
   * that account.
   */
  pick(ceremonyId: string, credentialId: string): boolean {
    return this.#ceremonies.get(ceremonyId)?.pick?.(credentialId) ?? false;
  }

  /** `PublicKeyCredential.getClientCapabilities()` for the provider. */
  capabilities(): Record<string, boolean> {
    return clientCapabilities(this.#uv !== unavailableVerifier);
  }

  /**
   * Answer one event of Denext's WebAuthn provider hook: a credential, a DOMException name, or
   * `"fallthrough"`. The signature is made over the event's own `clientDataJSON` bytes.
   */
  async handleHook(event: PasskeyHookEvent): Promise<PasskeyHookAnswer> {
    try {
      const origin = EngineOrigin.fromHook(event);
      const base = {
        clientDataJSON: hookBytes(event.clientDataJSON, "clientDataJSON"),
        ceremonyId: event.ceremonyId,
        window: event.window,
      };
      if (event.kind === "create") {
        const made = await this.passkeyCreate(origin, {
          ...base,
          options: creationOptionsFromJSON(event.options),
        });
        return made.kind === "fallthrough"
          ? "fallthrough"
          : { credential: registrationResponseJSON(made) };
      }
      const signed = await this.passkeyGet(origin, {
        ...base,
        options: requestOptionsFromJSON(event.options),
      });
      return signed.kind === "fallthrough"
        ? "fallthrough"
        : { credential: authenticationResponseJSON(signed) };
    } catch (err) {
      return {
        error: err instanceof WebAuthnError ? err.name : "NotAllowedError",
      };
    }
  }
}

/**
 * A profile's `passkeys.json` (`path`, relative and `/`-separated) in the app-support folder
 * `base`, through Deno's fs (read) and libc (write).
 */
function fileIo(base: string | undefined, path: string): PasskeyIo {
  const parts = path.split("/");
  // The folders from the app-support folder down (libc's mkdir makes one level).
  const dirs = base
    ? parts.slice(0, -1).map((_, i) => joinLike(base, ...parts.slice(0, i + 1)))
    : [];
  const file = base ? joinLike(base, ...parts) : undefined;
  return {
    async read() {
      if (!file) return null;
      try {
        return await Deno.readTextFile(file);
      } catch (err) {
        // Only a missing file is an empty list: an unreadable one is never written over.
        if (err instanceof Deno.errors.NotFound) return null;
        throw err;
      }
    },
    write(text) {
      if (!file || !base) throw new Error("there is no app-support folder");
      for (const dir of [base, ...dirs]) ensureDir(dir, 0o755);
      writeFileAtomic(file, new TextEncoder().encode(text), 0o600);
    },
  };
}

/** The profiles' passkey services, and which profile each window's web tiles use. */
interface Passkeys {
  /** Profile `profile`'s service (made on first use). */
  service(profile: string): PasskeyService;
  /** Default's service: its file holds the offer setting. */
  readonly defaults: PasskeyService;
  /** The profile of each window (its denext id), as its page told. */
  readonly windows: Map<string, string>;
}

let passkeys: Passkeys | undefined;

function requirePasskeys(): Passkeys {
  if (!passkeys) throw new Error("passkeys are not available");
  return passkeys;
}

const profileOf = (v: Record<string, unknown>, issues: Issue[]) => {
  if (v.profile === undefined) return DEFAULT_PROFILE_ID;
  if (!isProfileId(v.profile)) {
    issues.push({ message: "profile must be a profile id", path: ["profile"] });
    return DEFAULT_PROFILE_ID;
  }
  return v.profile;
};

const profileInput = objectSchema<{ profile?: string }>((v, issues) => ({
  profile: profileOf(v, issues),
}));

const deleteInput = objectSchema<{ id: string; profile?: string }>((
  v,
  issues,
) => ({
  id: str(v, "id", issues, 256),
  profile: profileOf(v, issues),
}));

const offerInput = objectSchema<{ offer: boolean }>((v, issues) => {
  if (typeof v.offer !== "boolean") {
    issues.push({ message: "offer must be a boolean", path: ["offer"] });
  }
  return { offer: v.offer === true };
});

export default defineDesktopExtension({
  name: "passkeys",
  setup: (host) => {
    const auth = host.authenticator;
    // What the OS has, asked once: hardware keys (Secure Enclave, TPM) and user verification.
    const caps = auth.capabilities().catch(() => ({
      userVerification: false,
      keys: false,
      secureEnclave: false,
      tpm: false,
      boundUserVerification: false,
    }));
    let hardware = false;
    void caps.then((c) => {
      hardware = hasHardwareKeys(c);
    });
    const uv = authenticatorVerifier(auth);
    const prompter = nativePrompter(
      (options) => host.confirm(options),
      () => hardware,
    );
    const services = new Map<string, PasskeyService>();
    const service = (profile: string): PasskeyService => {
      let svc = services.get(profile);
      if (!svc) {
        svc = new PasskeyService({
          store: new PasskeyStore({
            vault: authenticatorVault(auth.keys, {
              tagOf: (id) => passkeyTag(profile, id),
              hardware: async () => hasHardwareKeys(await caps),
            }),
            io: fileIo(
              host.appSupportDir,
              profileFilePath(profile, PASSKEYS_FILE),
            ),
          }),
          prompter,
          uv,
        });
        services.set(profile, svc);
      }
      return svc;
    };
    const windows = new Map<string, string>();
    passkeys = { service, defaults: service(DEFAULT_PROFILE_ID), windows };

    host.onWindowClosed((info) => void windows.delete(info.id));
    // A deleted profile's keys go with it (its `passkeys.json` goes with its folder).
    profileKeeper().onDeleted(async (profile) => {
      services.delete(profile);
      for (const [window, p] of windows) {
        if (p === profile) windows.delete(window);
      }
      await wipeProfileKeys(auth.keys, profile);
    });

    // Denext's WebAuthn provider hook: a web tile's `navigator.credentials` request is answered
    // by its window's profile's passkeys; Qutty's own pages, and a window whose profile is not
    // known yet, get the engine's own WebAuthn.
    const handler = passkeyProvider({
      offer: () => passkeys!.defaults.offer(),
      serviceFor: (request) => {
        if (!request.webView || !request.window) return undefined;
        const profile = windows.get(request.window);
        return profile === undefined ? undefined : service(profile);
      },
    });
    // Only where the OS holds keys: elsewhere (a runtime without the authenticator) the pages keep
    // the engine's WebAuthn.
    void caps.then((c) => {
      if (!c.keys) return;
      try {
        host.setWebAuthnProvider(handler, providerOptions(c));
      } catch (err) {
        console.warn(
          "passkeys: the WebAuthn provider could not be installed",
          err,
        );
      }
    });
  },
  methods: {
    /** A profile's Qutty passkeys: site, account, dates, protection. Nothing secret. */
    list: {
      input: profileInput,
      handler: (args: unknown): Promise<PasskeyRecord[]> =>
        requirePasskeys().service(
          (args as { profile?: string }).profile ?? DEFAULT_PROFILE_ID,
        )
          .passkeyList(),
    },
    /** Delete a profile's passkey (the page asked the user first). */
    delete: {
      input: deleteInput,
      handler: (args: unknown): Promise<boolean> => {
        const { id, profile } = args as { id: string; profile?: string };
        return requirePasskeys().service(profile ?? DEFAULT_PROFILE_ID)
          .passkeyDelete(id);
      },
    },
    /** Whether Qutty offers its passkeys in web tiles. */
    offer: {
      input: emptyInput,
      handler: (): Promise<boolean> => requirePasskeys().defaults.offer(),
    },
    setOffer: {
      input: offerInput,
      handler: (args: unknown): Promise<void> =>
        requirePasskeys().defaults.setOffer((args as { offer: boolean }).offer),
    },
    /** The calling window's browser profile: its web tiles' requests use its passkeys. */
    windowProfile: {
      input: profileInput,
      handler: (args: unknown, ctx): void => {
        requirePasskeys().windows.set(
          ctx.windowId ?? "main",
          (args as { profile?: string }).profile ?? DEFAULT_PROFILE_ID,
        );
      },
    },
  },
});
