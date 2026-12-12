// Qutty's saved passwords, the desktop side: a desktop extension (`passwords`) beside `passkeys`,
// `links` and the rest. Qutty is the password manager of its web tiles, the same on macOS, Windows
// and Linux.
//
// - One service per browser profile, each over its store (lib/passwords/store.ts): each
//   password's value in this extension's own namespace of the OS secure store
//   (`host.secureStore`: `org.qutty.Qutty/ext/passwords`, which no page and no other extension
//   can read) under the profile's key (`profileSecretKey(profile, "password.<id>")`), the
//   metadata (site, user name, dates, note), the "Offer to save passwords" switch and the "Never
//   save" list in the profile's `passwords.json` in the app-support folder
//   (`profiles/<id>/passwords.json` for a profile other than Default, removed with it). A deleted
//   profile's values are wiped (`profileKeeper().onDeleted`), as its passkeys are.
// - Denext's autofill hook (`host.setAutofillHandler`, installed only where
//   `autofillCapabilities().isolatedWorld`: WKWebView, WebKitGTK; Windows later) sends each event
//   to the service of its window's profile (each window tells its profile, `windowProfile`, as
//   for passkeys), which answers it (lib/passwords/hook.ts, lib/passwords/autofill.ts): the key
//   icon and the accounts' labels when a login form shows up, values only after the user clicked
//   the key icon or picked an account (the engine vouches for the click), and the "Save password
//   for <site>?" question after a submit. The origin is the engine's (`EngineOrigin`), never the
//   page's. A private window's tile (its partition is `ephemeral:…`) may be filled but never
//   saves or asks to. An answer the runtime refuses is logged and its fill not retried.
// - The chooser, the save question, and the confirmations before a password is revealed, copied
//   or exported are the OS's own message box, owned by the window that asked (`nativePrompter`).
//   This process asks them, so no page script (a web tile's or Qutty's own) can answer them.
//   Cancel is the default button of every confirmation. User verification (Touch ID, Windows
//   Hello) follows once Denext has the OS call; until then the export's box carries a strong
//   warning.
// - Import: the page sends the handle of the file the user picked in the OS open panel; this
//   extension reads and parses it (lib/passwords/csv.ts), so the file's passwords never reach the
//   page, and the page gets a preview (counts, duplicates, the lines skipped). Commit saves, and
//   "Move to Trash" moves the plain-text file to the OS trash. Nothing of a value is ever logged.
// - The page (Settings → Passwords & passkeys) lists, edits, deletes, imports and exports, and
//   keeps the "Never save" list and the switch.

import { defineDesktopExtension } from "denext/desktop";
import type { DesktopConfirmOptions } from "denext/desktop";
import { emptyInput, type Issue, objectSchema, str } from "./schema.ts";
import { ensureDir, writeFileAtomic } from "./libc.ts";
import { findProgram } from "./run-command.ts";
import { moveToRecycleBin } from "./os/win32.ts";
import { hostOs } from "./os/env.ts";
import { PtyProgramRunner } from "./scm.ts";
import { joinLike, parentDir } from "../lib/os-path.ts";
import { hostLabel } from "../lib/web/url.ts";
import {
  Autofill,
  type AutofillUi,
  type ChooserAnswer,
  type ChooserRequest,
} from "../lib/passwords/autofill.ts";
import {
  type AutofillAnswer,
  autofillEventFromHook,
  type AutofillHookEvent,
  type AutofillRefusal,
  autofillRefusalFrom,
  NO_ANSWER,
} from "../lib/passwords/hook.ts";
import {
  DEFAULT_PROFILE_ID,
  isProfileId,
  profileFilePath,
} from "../lib/web/profiles.ts";
import { profileKeeper } from "./profiles.ts";
import type { SaveAnswer, SaveDecision } from "../lib/passwords/flow.ts";
import { exportCsv } from "../lib/passwords/csv.ts";
import {
  type ImportPreview,
  type PasswordRow,
  type PendingImport,
  previewImport,
  type RevealPurpose,
  withReuse,
} from "../lib/passwords/client.ts";
import {
  type ImportCounts,
  type PasswordChange,
  type PasswordIo,
  PasswordStore,
  secretStoreVault,
  wipeProfilePasswords,
} from "../lib/passwords/store.ts";

/** The metadata file in the app-support folder. */
const PASSWORDS_FILE = "passwords.json";

/** How many accounts the chooser lists (one button each), most recently used first. */
export const MAX_ACCOUNT_BUTTONS = 4;

/**
 * Text a site supplied (a user name), made safe to show in Qutty's own dialog: no control or
 * direction-override characters, single spaces, at most `max` characters.
 */
export function cleanLabel(text: string, max = 80): string {
  const clean = text
    // deno-lint-ignore no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

const userLabel = (name: string) => cleanLabel(name) || "(no user name)";

/** A message box and what each of its buttons means. */
export interface PasswordQuestion<A> {
  options: DesktopConfirmOptions;
  /** The answer of each button, by index. */
  answers: A[];
}

function question<A>(
  message: string,
  detail: string,
  choices: [string, A][],
  cancel: [string, A],
  window: string | undefined,
  opts: { defaultFirst?: boolean; kind?: "info" | "warning" } = {},
): PasswordQuestion<A> {
  const all: [string, A][] = [...choices, cancel];
  const cancelId = all.length - 1;
  return {
    options: {
      title: "Qutty passwords",
      message,
      detail,
      buttons: all.map(([label]) => label),
      // Return cancels unless the question says otherwise: nothing is filled, shown or written
      // by a stray key press.
      defaultId: opts.defaultFirst ? 0 : cancelId,
      cancelId,
      kind: opts.kind ?? "info",
      ...(window === undefined ? {} : { window }),
    },
    answers: all.map(([, answer]) => answer),
  };
}

/** The chooser after the key icon: an account per button, or a strong password. */
export function chooserQuestion(
  req: ChooserRequest,
  window?: string,
): PasswordQuestion<ChooserAnswer> {
  const site = hostLabel(req.origin);
  if (req.generated !== null && !req.accounts.length) {
    return question<ChooserAnswer>(
      `Use a strong password on ${site}?`,
      `Qutty suggests:\n${req.generated}\n\nAfter you submit the form, Qutty offers to save it.`,
      [["Use strong password", "generate"]],
      ["Cancel", "cancel"],
      window,
    );
  }
  const shown = req.accounts.slice(0, MAX_ACCOUNT_BUTTONS);
  const more = req.accounts.length - shown.length;
  const other = shown.some((a) => !a.exact);
  return question<ChooserAnswer>(
    `Fill a saved password on ${site}?`,
    "Choose the account to fill." +
      (other
        ? "\nSome were saved for another address of this site: check it is the one you mean."
        : "") +
      (more > 0
        ? `\nThe ${shown.length} most recently used of ${req.accounts.length} are shown.`
        : ""),
    shown.map((a): [string, ChooserAnswer] => [
      a.exact
        ? userLabel(a.username)
        : `${userLabel(a.username)} (${hostLabel(a.origin)})`,
      { entryId: a.id },
    ]),
    ["Cancel", "cancel"],
    window,
  );
}

/** "Save password for <site>?" (or "Update …"): Save, Never for this site, Not now. */
export function saveQuestion(
  decision: Exclude<SaveDecision, { kind: "none" }>,
  window?: string,
): PasswordQuestion<SaveAnswer> {
  const site = hostLabel(decision.origin);
  const update = decision.kind === "update";
  return question<SaveAnswer>(
    update
      ? `Update the saved password for ${site}?`
      : `Save password for ${site}?`,
    `Account: ${userLabel(decision.username)}\nSite: ${decision.origin}\n\n` +
      "Qutty keeps the password in this computer's secure store.",
    [
      [update ? "Update password" : "Save password", "save"],
      ["Never for this site", "never"],
    ],
    ["Not now", "not-now"],
    window,
    { defaultFirst: true },
  );
}

/** The confirmation before a password is shown or copied. */
export function revealQuestion(
  entry: { origin: string; username: string },
  purpose: RevealPurpose,
  window?: string,
): PasswordQuestion<boolean> {
  const site = hostLabel(entry.origin);
  return question<boolean>(
    purpose === "copy"
      ? `Copy the password for ${site}?`
      : `Show the password for ${site}?`,
    `Account: ${userLabel(entry.username)}\nSite: ${entry.origin}`,
    [[purpose === "copy" ? "Copy password" : "Show password", true]],
    ["Cancel", false],
    window,
  );
}

/** The confirmation before every password is written to a plain-text file. */
export function exportQuestion(
  count: number,
  window?: string,
): PasswordQuestion<boolean> {
  return question<boolean>(
    `Export ${count} saved password${count === 1 ? "" : "s"} to a CSV file?`,
    "The file is NOT encrypted: anyone and any program that can read it gets every password in " +
      "it, and so does any backup or sync of the folder you save it in. Import it where you " +
      "need it, then delete it (and empty the Trash).",
    [["Export passwords…", true]],
    ["Cancel", false],
    window,
    { kind: "warning" },
  );
}

/** Qutty's own questions, shown in (and modal to) the asking window. */
export interface PasswordPrompter extends AutofillUi {
  confirmReveal(
    entry: { origin: string; username: string },
    purpose: RevealPurpose,
    window: string | undefined,
  ): Promise<boolean>;
  confirmExport(count: number, window: string | undefined): Promise<boolean>;
}

/** The prompter over the OS's message box (`host.confirm`). A dismissed box cancels. */
export function nativePrompter(
  confirm: (options: DesktopConfirmOptions) => Promise<number | null>,
): PasswordPrompter {
  const ask = async <A>(q: PasswordQuestion<A>, cancel: A): Promise<A> => {
    const pressed = await confirm(q.options);
    return pressed === null ? cancel : q.answers[pressed] ?? cancel;
  };
  return {
    choose: (req, window) => ask(chooserQuestion(req, window), "cancel"),
    askSave: (decision, window) =>
      ask(saveQuestion(decision, window), "not-now"),
    confirmReveal: (entry, purpose, window) =>
      ask(revealQuestion(entry, purpose, window), false),
    confirmExport: (count, window) => ask(exportQuestion(count, window), false),
  };
}

/**
 * The OS's user verification (Touch ID, Windows Hello, polkit), the same shape as the passkeys'
 * (lib/passkeys/uv.ts). Denext has no call for it yet: until then there is none, and the
 * confirmation alone gates reveal, copy and export.
 */
export interface UserVerifier {
  verify(reason: string): Promise<"verified" | "cancelled" | "unavailable">;
}

/** Move a file to the OS trash: `false` when there is no way to (it is then left as it is). */
export type TrashFile = (path: string) => Promise<boolean>;

/** The OS trash: the Recycle Bin on Windows, `trash` (macOS 15) or `gio trash` elsewhere. */
async function osTrash(path: string): Promise<boolean> {
  if (hostOs === "windows") {
    moveToRecycleBin([path]);
    return true;
  }
  const trash = await findProgram("trash", []);
  const gio = trash || hostOs !== "linux"
    ? undefined
    : await findProgram("gio", []);
  const argv = trash ? [trash, path] : gio ? [gio, "trash", path] : null;
  if (!argv) return false;
  const run = await new PtyProgramRunner().run(
    parentDir(path),
    argv[0],
    argv.slice(1),
  );
  return run.code === 0;
}

/** How long an import preview waits for its commit. */
const IMPORT_TTL_MS = 30 * 60_000;
/** How many previews are kept at once (the oldest go first). */
const MAX_IMPORTS = 4;

interface OpenImport extends PendingImport {
  path: string;
  at: number;
}

export interface PasswordServiceOptions {
  store: PasswordStore;
  prompter: PasswordPrompter;
  uv?: UserVerifier;
  trash?: TrashFile;
  /** Read a picked file (tests read from memory). */
  readFile?: (path: string) => Promise<string>;
  now?: () => number;
}

/** File names only: a folder is never sent back to the page. */
const baseName = (path: string) => path.split(/[\\/]/).pop() || "passwords.csv";

/** Qutty's password manager: the store, autofill over it, and Settings' side. */
export class PasswordService {
  readonly #store: PasswordStore;
  readonly #prompter: PasswordPrompter;
  readonly #autofill: Autofill;
  readonly #uv: UserVerifier | undefined;
  readonly #trash: TrashFile;
  readonly #readFile: (path: string) => Promise<string>;
  readonly #now: () => number;
  readonly #imports = new Map<string, OpenImport>();

  constructor(opts: PasswordServiceOptions) {
    this.#store = opts.store;
    this.#prompter = opts.prompter;
    this.#autofill = new Autofill({ store: opts.store, ui: opts.prompter });
    this.#uv = opts.uv;
    this.#trash = opts.trash ?? osTrash;
    this.#readFile = opts.readFile ?? ((path) => Deno.readTextFile(path));
    this.#now = opts.now ?? (() => Date.now());
  }

  /**
   * Answer one event of Denext's autofill hook. A malformed event, or a failure, gets no answer:
   * the page fills nothing.
   */
  async handleHook(raw: unknown): Promise<AutofillAnswer> {
    let event: AutofillHookEvent;
    try {
      event = autofillEventFromHook(raw);
    } catch (err) {
      console.error(
        "passwords: an autofill event failed:",
        (err as Error)?.name,
      );
      return NO_ANSWER;
    }
    return await this.answer(event);
  }

  /** Answer one parsed hook event; a failure gets no answer. */
  async answer(event: AutofillHookEvent): Promise<AutofillAnswer> {
    try {
      return await this.#autofill.handle(event);
    } catch (err) {
      // The error's name only: a message could quote a field.
      console.error(
        "passwords: an autofill event failed:",
        (err as Error)?.name,
      );
      return NO_ANSWER;
    }
  }

  /** The runtime refused an answer of this service's (its fill is not tried again). */
  refused(refusal: AutofillRefusal): void {
    this.#autofill.refused(refusal);
  }

  /** Every saved password with its reuse count (no values). */
  async list(): Promise<PasswordRow[]> {
    return withReuse(await this.#store.withValues());
  }

  /** The user confirmed in the OS's box (and, once there is a way, verified themselves). */
  async #gate(
    ask: () => Promise<boolean>,
    reason: string,
  ): Promise<boolean> {
    if (!(await ask())) return false;
    if (!this.#uv) return true;
    return (await this.#uv.verify(reason)) !== "cancelled";
  }

  /** A password's value, after the user confirmed in the OS's box; `null` when they did not. */
  async reveal(
    id: string,
    purpose: RevealPurpose,
    window: string | undefined,
  ): Promise<string | null> {
    const entry = await this.#store.get(id);
    if (!entry) throw new Error("no such password");
    const ok = await this.#gate(
      () => this.#prompter.confirmReveal(entry, purpose, window),
      `${purpose === "copy" ? "copy" : "show"} a saved password`,
    );
    return ok ? await this.#store.reveal(id) : null;
  }

  async update(id: string, change: PasswordChange): Promise<void> {
    await this.#store.update(id, change);
  }

  delete(id: string): Promise<boolean> {
    return this.#store.delete(id);
  }

  #sweep(): void {
    const now = this.#now();
    for (const [token, open] of this.#imports) {
      if (now - open.at > IMPORT_TTL_MS) this.#imports.delete(token);
    }
    while (this.#imports.size >= MAX_IMPORTS) {
      this.#imports.delete(this.#imports.keys().next().value!);
    }
  }

  /** Read the file at `path` (the user picked it) and count what importing it would do. */
  async importPreview(path: string): Promise<ImportPreview> {
    let text: string;
    try {
      text = await this.#readFile(path);
    } catch {
      throw new Error("the file could not be read");
    }
    this.#sweep();
    const token = crypto.randomUUID();
    const read = await previewImport(this.#store, token, baseName(path), text);
    this.#imports.set(token, { ...read.pending, path, at: this.#now() });
    return read.preview;
  }

  #open(token: string): OpenImport {
    const open = this.#imports.get(token);
    if (!open) {
      throw new Error("the import is no longer open: choose the file again");
    }
    return open;
  }

  /** Save what the preview counted. The file stays open for `trashImport`. */
  async importCommit(token: string): Promise<ImportCounts> {
    const open = this.#open(token);
    const counts = await this.#store.import(open.items);
    // The values go; the path stays for "Move to Trash".
    open.items = [];
    return counts;
  }

  importCancel(token: string): void {
    this.#imports.delete(token);
  }

  /** Move the imported file to the OS trash. */
  async trashImport(token: string): Promise<boolean> {
    const open = this.#open(token);
    const moved = await this.#trash(open.path).catch(() => false);
    if (moved) this.#imports.delete(token);
    return moved;
  }

  /** Every password as CSV, after the user confirmed; `null` when they did not. */
  async exportCsv(window: string | undefined): Promise<string | null> {
    const all = await this.#store.withValues();
    const ok = await this.#gate(
      () => this.#prompter.confirmExport(all.length, window),
      "export your saved passwords",
    );
    if (!ok) return null;
    return exportCsv(
      all.map(({ entry, password }) => ({
        origin: entry.origin,
        username: entry.username,
        password,
        ...(entry.note ? { note: entry.note } : {}),
      })),
    );
  }

  neverSites(): Promise<string[]> {
    return this.#store.neverSites();
  }

  removeNever(origin: string): Promise<void> {
    return this.#store.removeNever(origin);
  }

  offerToSave(): Promise<boolean> {
    return this.#store.offerToSave();
  }

  setOfferToSave(offer: boolean): Promise<void> {
    return this.#store.setOfferToSave(offer);
  }
}

/**
 * A profile's `passwords.json` (`path`, relative and `/`-separated: `passwords.json` for Default,
 * `profiles/<id>/passwords.json` for another, removed with it) in the app-support folder `base`,
 * through Deno's fs (read) and libc (write).
 */
function fileIo(base: string | undefined, path: string): PasswordIo {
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

// --- The autofill hook -----------------------------------------------------------------------

/** Where Denext's autofill hook works (`autofillCapabilities()`; all `false`: nowhere). */
export interface AutofillCapabilities {
  /** The hook's script runs in an isolated world (WKWebView on macOS 11+, WebKitGTK 2.40+). */
  isolatedWorld: boolean;
  /** It shares the page's world (no engine reports it; Qutty never uses it). */
  mainWorld: boolean;
  /** Forms in frames same-origin with every ancestor are reported. */
  sameOriginFrames: boolean;
  /** Forms in cross-origin frames too, with the frame's engine-verified origin (WKWebView). */
  crossOriginFrames: boolean;
}

export const NO_AUTOFILL: AutofillCapabilities = Object.freeze({
  isolatedWorld: false,
  mainWorld: false,
  sameOriginFrames: false,
  crossOriginFrames: false,
});

/** The autofill calls of Denext's extension host (absent on a runtime without the hook). */
export interface AutofillHost {
  autofillCapabilities?(): unknown;
  setAutofillHandler?(
    handler: ((event: unknown) => Promise<unknown>) | null,
  ): unknown;
  onAutofillRefused?(fn: (refusal: unknown) => void): unknown;
}

/** `raw` as capabilities (anything not `true` is `false`). */
function autofillCapsOf(raw: unknown): AutofillCapabilities {
  const r = raw && typeof raw === "object"
    ? raw as Record<string, unknown>
    : {};
  return {
    isolatedWorld: r.isolatedWorld === true,
    mainWorld: r.mainWorld === true,
    sameOriginFrames: r.sameOriginFrames === true,
    crossOriginFrames: r.crossOriginFrames === true,
  };
}

/** How many answered events are remembered, to route a refusal to its profile. */
const MAX_ROUTED = 256;

/**
 * Make Qutty the password manager of its web tiles on `host`: each event goes to the service of
 * its window's profile (`serviceFor`; none, as for a window's own page or a window whose profile
 * is not known yet: no answer). Installed only where the hook runs in an isolated world (page
 * script can then neither post events nor read offers or fills). A refused answer is logged and
 * told to its service, which does not retry the fill. What the hook can do here.
 */
export async function installAutofill(
  host: AutofillHost,
  serviceFor: (windowId: string) => PasswordService | undefined,
): Promise<AutofillCapabilities> {
  let caps = NO_AUTOFILL;
  try {
    caps = autofillCapsOf(await host.autofillCapabilities?.());
  } catch {
    // An older runtime: none.
  }
  if (!caps.isolatedWorld || !host.setAutofillHandler) return caps;
  // The events answered, by id: a refusal goes back to the service that answered.
  const answered = new Map<number, PasswordService>();
  host.onAutofillRefused?.((raw) => {
    const refusal = autofillRefusalFrom(raw);
    if (!refusal) return;
    // Names only: a refused answer could carry a password.
    console.warn(
      `passwords: the runtime refused the ${refusal.answer} answer to ${refusal.kind} event ${refusal.id}`,
    );
    answered.get(refusal.id)?.refused(refusal);
  });
  host.setAutofillHandler(async (raw) => {
    let event: AutofillHookEvent;
    try {
      event = autofillEventFromHook(raw);
    } catch (err) {
      console.error(
        "passwords: an autofill event failed:",
        (err as Error)?.name,
      );
      return undefined;
    }
    // Qutty's own pages (no partition) are not web tiles.
    if (event.partition === undefined) return undefined;
    const svc = serviceFor(event.windowId);
    if (!svc) return undefined;
    answered.delete(event.id);
    answered.set(event.id, svc);
    if (answered.size > MAX_ROUTED) {
      answered.delete(answered.keys().next().value!);
    }
    const answer = await svc.answer(event);
    // A submit takes no answer.
    return event.kind === "submit" ? undefined : answer;
  });
  return caps;
}

// --- The extension ---------------------------------------------------------------------------

/** The profiles' password services, and which profile each window's web tiles use. */
interface Passwords {
  /** Profile `profile`'s service (made on first use). */
  service(profile: string): PasswordService;
  /** The profile of each window (its denext id), as its page told. */
  readonly windows: Map<string, string>;
  /** Where the autofill hook works (Settings shows it). */
  readonly autofill: Promise<AutofillCapabilities>;
}

let passwords: Passwords | undefined;

function requirePasswords(): Passwords {
  if (!passwords) throw new Error("passwords are not available");
  return passwords;
}

/** Profile `profile`'s service (Default when absent). */
const serviceOf = (profile: string | undefined): PasswordService =>
  requirePasswords().service(profile ?? DEFAULT_PROFILE_ID);

const MAX_ID = 256;

const profileOf = (v: Record<string, unknown>, issues: Issue[]): string => {
  if (v.profile === undefined) return DEFAULT_PROFILE_ID;
  if (!isProfileId(v.profile)) {
    issues.push({ message: "profile must be a profile id", path: ["profile"] });
    return DEFAULT_PROFILE_ID;
  }
  return v.profile;
};

/** An input that also names the browser profile (`profile`, Default when absent). */
function withProfile<T extends object>(
  parse: (v: Record<string, unknown>, issues: Issue[]) => T,
) {
  return objectSchema<T & { profile: string }>((v, issues) => ({
    ...parse(v, issues),
    profile: profileOf(v, issues),
  }));
}

type Profiled = { profile?: string };

const profileInput = withProfile(() => ({}));

const idInput = withProfile((v, issues) => ({
  id: str(v, "id", issues, MAX_ID),
}));

const tokenInput = withProfile((v, issues) => ({
  token: str(v, "token", issues, MAX_ID),
}));

const revealInput = withProfile((v, issues) => {
  if (v.purpose !== "reveal" && v.purpose !== "copy") {
    issues.push({
      message: "purpose must be reveal or copy",
      path: ["purpose"],
    });
  }
  return {
    id: str(v, "id", issues, MAX_ID),
    purpose: (v.purpose === "copy" ? "copy" : "reveal") as RevealPurpose,
  };
});

/** An optional string field of at most `max` characters (`""` allowed). */
function optText(
  v: Record<string, unknown>,
  key: string,
  issues: Issue[],
  max: number,
): string | undefined {
  const s = v[key];
  if (s === undefined) return undefined;
  if (typeof s !== "string" || s.length > max || s.includes("\0")) {
    issues.push({ message: `${key} must be a string`, path: [key] });
    return undefined;
  }
  return s;
}

type UpdateArgs = { id: string; profile?: string } & PasswordChange;

const updateInput = withProfile((v, issues) => {
  const out: { id: string } & PasswordChange = {
    id: str(v, "id", issues, MAX_ID),
  };
  const username = optText(v, "username", issues, 1024);
  const password = optText(v, "password", issues, 4096);
  const note = optText(v, "note", issues, 4096);
  if (username !== undefined) out.username = username;
  if (password !== undefined) out.password = password;
  if (note !== undefined) out.note = note;
  return out;
});

const handleInput = withProfile((v, issues) => {
  if (v.handle === undefined || v.handle === null) {
    issues.push({ message: "handle is required", path: ["handle"] });
  }
  return { handle: v.handle };
});

const originInput = withProfile((v, issues) => ({
  origin: str(v, "origin", issues, 2048),
}));

const offerInput = withProfile((v, issues) => {
  if (typeof v.offer !== "boolean") {
    issues.push({ message: "offer must be a boolean", path: ["offer"] });
  }
  return { offer: v.offer === true };
});

type Ctx = {
  windowId?: string;
  pickedPath(handle: unknown): string;
};

export default defineDesktopExtension({
  name: "passwords",
  setup: (host) => {
    const prompter = nativePrompter((options) => host.confirm(options));
    const services = new Map<string, PasswordService>();
    const service = (profile: string): PasswordService => {
      let svc = services.get(profile);
      if (!svc) {
        svc = new PasswordService({
          store: new PasswordStore({
            // Each profile's values under its own keys (`profileSecretKey`).
            vault: secretStoreVault(() => host.secureStore, profile),
            io: fileIo(
              host.appSupportDir,
              profileFilePath(profile, PASSWORDS_FILE),
            ),
          }),
          prompter,
        });
        services.set(profile, svc);
      }
      return svc;
    };
    const windows = new Map<string, string>();
    // Denext's autofill hook: a web tile's login forms are answered by its window's profile's
    // passwords. Only where it runs in an isolated world; Windows (WebView2) has none yet.
    const autofill = installAutofill(
      host as unknown as AutofillHost,
      (windowId) => {
        const profile = windows.get(windowId);
        return profile === undefined ? undefined : service(profile);
      },
    ).catch((err) => {
      console.warn("passwords: autofill could not be installed", err);
      return NO_AUTOFILL;
    });
    passwords = { service, windows, autofill };

    host.onWindowClosed((info) => void windows.delete(info.id));
    // A deleted profile's passwords go with it (its `passwords.json` goes with its folder).
    profileKeeper().onDeleted(async (profile) => {
      services.delete(profile);
      for (const [window, p] of windows) {
        if (p === profile) windows.delete(window);
      }
      const store = host.secureStore;
      if (store) await wipeProfilePasswords(store, profile);
    });
  },
  methods: {
    /** Every saved password of a profile: site, user name, dates, note, reuse. No values. */
    list: {
      input: profileInput,
      handler: (args: unknown): Promise<PasswordRow[]> =>
        serviceOf((args as Profiled).profile).list(),
    },
    /** A value, after the OS's confirmation box (asked here, not by the page). */
    reveal: {
      input: revealInput,
      timeoutMs: false,
      handler: (args: unknown, ctx: Ctx): Promise<string | null> => {
        const a = args as { id: string; purpose: RevealPurpose } & Profiled;
        return serviceOf(a.profile).reveal(a.id, a.purpose, ctx.windowId);
      },
    },
    update: {
      input: updateInput,
      handler: (args: unknown): Promise<void> => {
        const { id, profile, ...change } = args as UpdateArgs;
        return serviceOf(profile).update(id, change);
      },
    },
    /** Delete a password (the page asked the user first). */
    delete: {
      input: idInput,
      handler: (args: unknown): Promise<boolean> => {
        const a = args as { id: string } & Profiled;
        return serviceOf(a.profile).delete(a.id);
      },
    },
    /** Read the CSV file the user picked in the OS open panel (its handle): a preview. */
    importPreview: {
      input: handleInput,
      handler: (args: unknown, ctx: Ctx): Promise<ImportPreview> => {
        const a = args as { handle: unknown } & Profiled;
        return serviceOf(a.profile).importPreview(ctx.pickedPath(a.handle));
      },
    },
    importCommit: {
      input: tokenInput,
      handler: (args: unknown): Promise<ImportCounts> => {
        const a = args as { token: string } & Profiled;
        return serviceOf(a.profile).importCommit(a.token);
      },
    },
    importCancel: {
      input: tokenInput,
      handler: (args: unknown): void => {
        const a = args as { token: string } & Profiled;
        serviceOf(a.profile).importCancel(a.token);
      },
    },
    /** Move the imported (plain-text) file to the OS trash. */
    trashImport: {
      input: tokenInput,
      handler: (args: unknown): Promise<boolean> => {
        const a = args as { token: string } & Profiled;
        return serviceOf(a.profile).trashImport(a.token);
      },
    },
    /** Every password as CSV, after the OS's confirmation box with its warning. */
    exportCsv: {
      input: profileInput,
      timeoutMs: false,
      handler: (args: unknown, ctx: Ctx): Promise<string | null> =>
        serviceOf((args as Profiled).profile).exportCsv(ctx.windowId),
    },
    neverSites: {
      input: profileInput,
      handler: (args: unknown): Promise<string[]> =>
        serviceOf((args as Profiled).profile).neverSites(),
    },
    removeNever: {
      input: originInput,
      handler: (args: unknown): Promise<void> => {
        const a = args as { origin: string } & Profiled;
        return serviceOf(a.profile).removeNever(a.origin);
      },
    },
    offerToSave: {
      input: profileInput,
      handler: (args: unknown): Promise<boolean> =>
        serviceOf((args as Profiled).profile).offerToSave(),
    },
    setOfferToSave: {
      input: offerInput,
      handler: (args: unknown): Promise<void> => {
        const a = args as { offer: boolean } & Profiled;
        return serviceOf(a.profile).setOfferToSave(a.offer);
      },
    },
    /** Where autofill works here (Settings shows it). */
    autofill: {
      input: emptyInput,
      handler: (): Promise<AutofillCapabilities> => requirePasswords().autofill,
    },
    /** The calling window's browser profile: its web tiles' forms use its passwords. */
    windowProfile: {
      input: profileInput,
      handler: (args: unknown, ctx: Ctx): void => {
        requirePasswords().windows.set(
          ctx.windowId ?? "main",
          (args as Profiled).profile ?? DEFAULT_PROFILE_ID,
        );
      },
    },
  },
});
