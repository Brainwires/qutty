/**
 * Autofill of saved passwords in web tiles, driven by the autofill hook's events
 * (lib/passwords/hook.ts).
 *
 * **Values are filled only after a user action**: a click on the key icon the hook draws in a
 * field, or a pick in its chooser, each vouched for by the engine (`userActivation`). A form that
 * appears, or a field that gets focus, is answered with the accounts' labels at most, never with a
 * password. Silent fill on page load is what lets an injected or invisible form on a trusted site
 * (stored XSS, a compromised ad frame) collect a saved password with no one at the keyboard; a fill
 * the user asked for cannot be harvested that way. So there is no setting to turn it on.
 *
 * The page's `autocomplete` hints decide what a field gets ({@linkcode fieldRole}): `username` and
 * `current-password` fields are offered the saved accounts, a `new-password` field is offered a
 * generated password (lib/passwords/generator.ts, with the field's `minlength` / `maxlength` /
 * `pattern`), and a `one-time-code` field is left alone.
 *
 * A key icon with one account saved for the page's exact origin fills it (in a frame same-origin
 * with the page); anything else (several accounts, ones saved for another origin of the site, a
 * cross-origin frame) goes through Qutty's chooser, so the user sees which account and site they
 * fill. After a submit, the "Save password?" flow (lib/passwords/flow.ts) runs, never in a
 * private window; filling is allowed there, as browsers allow it.
 *
 * A fill the runtime refused ({@linkcode Autofill.refused}) is not tried again for that event: the
 * same answer would be refused the same way, and the password is not read again.
 *
 * Pure apart from the injected store and UI; client-safe.
 *
 * @module
 */

import { EngineOrigin } from "../passkeys/engine-origin.ts";
import { generatePassword, type GeneratorHints } from "./generator.ts";
import {
  applySaveAnswer,
  decideSave,
  type SaveAnswer,
  type SaveDecision,
  type Submission,
} from "./flow.ts";
import {
  type AutofillAccount,
  type AutofillAnswer,
  type AutofillField,
  type AutofillHookEvent,
  type AutofillRefusal,
  isPrivatePartition,
  MAX_OFFERED,
  NO_ANSWER,
} from "./hook.ts";
import type { LoginMatch } from "./match.ts";
import type { PasswordEntry, PasswordStore } from "./store.ts";

/** What a field of a login form is for. */
export type FieldRole =
  | "username"
  | "current-password"
  | "new-password"
  | "one-time-code"
  | "other";

const HINTS: readonly FieldRole[] = [
  "one-time-code",
  "new-password",
  "current-password",
  "username",
];

/**
 * A field's role: its `autocomplete` token when it names one (`"section-x username"`,
 * `"email"` too), else its type (a password field is a current password, a text, email or tel
 * field of a login form the user name). `autocomplete="off"` does not stop a password manager,
 * as in every browser.
 */
export function fieldRole(field: AutofillField): FieldRole {
  const tokens = field.autocomplete.toLowerCase().split(/\s+/);
  const hint = HINTS.find((h) => tokens.includes(h));
  if (hint) return hint;
  if (field.type === "password") return "current-password";
  if (
    tokens.includes("email") || ["text", "email", "tel"].includes(field.type)
  ) {
    return "username";
  }
  return "other";
}

/** An account Qutty's chooser may list. */
export interface OfferedAccount {
  id: string;
  username: string;
  /** The site it was saved for. */
  origin: string;
  /** Saved for the page's own origin (not another origin of the site). */
  exact: boolean;
}

/** What the chooser asks: an account, a strong password, or nothing. */
export type ChooserAnswer = { entryId: string } | "generate" | "cancel";

/** The chooser's question. */
export interface ChooserRequest {
  /** The page's origin (engine-verified). */
  origin: string;
  accounts: OfferedAccount[];
  /** The password "Use a strong password" would fill, when it is offered. */
  generated: string | null;
}

/** Qutty's own UI for autofill, in (and modal to) the tile's window. */
export interface AutofillUi {
  choose(
    req: ChooserRequest,
    window: string | undefined,
  ): Promise<ChooserAnswer>;
  askSave(
    decision: Exclude<SaveDecision, { kind: "none" }>,
    window: string | undefined,
  ): Promise<SaveAnswer>;
}

/** A login form the hook reported. */
interface Form {
  origin: string;
  fields: AutofillField[];
}

/** How many forms, and refused events, are remembered (the oldest go first). */
const MAX_FORMS = 256;
const MAX_REFUSED = 256;

export interface AutofillOptions {
  store: PasswordStore;
  ui: AutofillUi;
  /** The generator (tests make it deterministic). */
  generate?: (hints: GeneratorHints) => string | null;
}

/** Answers the autofill hook's events for every web tile of one profile. */
export class Autofill {
  readonly #store: PasswordStore;
  readonly #ui: AutofillUi;
  readonly #generate: (hints: GeneratorHints) => string | null;
  readonly #forms = new Map<string, Form>();
  /** The events whose fill the runtime refused. */
  readonly #refused = new Set<number>();

  constructor(opts: AutofillOptions) {
    this.#store = opts.store;
    this.#ui = opts.ui;
    this.#generate = opts.generate ?? ((hints) => generatePassword(hints));
  }

  /** Answer one hook event (lib/passwords/hook.ts `autofillEventFromHook` checked its form). */
  async handle(event: AutofillHookEvent): Promise<AutofillAnswer> {
    const origin = EngineOrigin.fromHook(event);
    switch (event.kind) {
      case "form-found": {
        for (const f of event.forms) {
          this.#remember(formKey(event, f.formId), {
            origin: origin.origin,
            fields: f.fields,
          });
        }
        return await this.#offer(origin, event.forms.flatMap((f) => f.fields));
      }
      case "focus": {
        const form = this.#form(formKey(event, event.formId), origin);
        const field = form?.fields.find((f) => f.id === event.fieldId);
        return form && field ? await this.#offer(origin, [field]) : NO_ANSWER;
      }
      case "key-icon":
      case "pick": {
        // The one way to values: a trusted user action, on a form this origin showed. A fill
        // the runtime refused for this event is not tried again.
        if (!event.userActivation || this.#refused.has(event.id)) {
          return NO_ANSWER;
        }
        const form = this.#form(formKey(event, event.formId), origin);
        if (!form) return NO_ANSWER;
        if (event.kind === "pick") {
          return await this.#pick(origin, form, event.accountId);
        }
        const field = form.fields.find((f) => f.id === event.fieldId);
        return field
          ? await this.#keyIcon(origin, form, field, event)
          : NO_ANSWER;
      }
      case "submit": {
        const key = formKey(event, event.formId);
        const form = this.#form(key, origin);
        this.#forms.delete(key);
        if (form) await this.#submitted(origin, event, submission(form, event));
        return NO_ANSWER;
      }
    }
  }

  /**
   * The runtime refused an answer (`onAutofillRefused`). A refused fill is remembered: that event
   * gets no other fill (the same values would be refused again), and nothing more is read.
   */
  refused(refusal: AutofillRefusal): void {
    if (refusal.answer !== "fill") return;
    this.#refused.add(refusal.id);
    if (this.#refused.size > MAX_REFUSED) {
      this.#refused.delete(this.#refused.values().next().value!);
    }
  }

  #remember(key: string, form: Form): void {
    this.#forms.delete(key);
    this.#forms.set(key, form);
    if (this.#forms.size > MAX_FORMS) {
      this.#forms.delete(this.#forms.keys().next().value!);
    }
  }

  /** The form under `key`, when it was reported by the same origin. */
  #form(key: string, origin: EngineOrigin): Form | undefined {
    const form = this.#forms.get(key);
    return form && form.origin === origin.origin ? form : undefined;
  }

  async #accounts(origin: EngineOrigin): Promise<LoginMatch<PasswordEntry>[]> {
    return await this.#store.matches(origin);
  }

  /** The key icon and the chooser's labels for `fields`: never a value. */
  async #offer(
    origin: EngineOrigin,
    fields: readonly AutofillField[],
  ): Promise<AutofillAnswer> {
    const login = fields.filter((f) => isLogin(fieldRole(f)));
    const fresh = fields.filter((f) => fieldRole(f) === "new-password");
    const matches = login.length ? await this.#accounts(origin) : [];
    const ids = [
      ...(matches.length ? login.map((f) => f.id) : []),
      ...fresh.map((f) => f.id),
    ];
    if (!ids.length) return NO_ANSWER;
    return {
      kind: "offer",
      fields: ids,
      accounts: matches.slice(0, MAX_OFFERED).map((m) =>
        hookAccount(offered(m))
      ),
      ...(fresh.length ? { generate: true } : {}),
    };
  }

  /** The key icon in `field` was clicked. */
  async #keyIcon(
    origin: EngineOrigin,
    form: Form,
    field: AutofillField,
    event: AutofillHookEvent,
  ): Promise<AutofillAnswer> {
    const role = fieldRole(field);
    if (role === "new-password") {
      const generated = this.#generate(hintsOf(field));
      if (!generated) return NO_ANSWER;
      const answer = await this.#ui.choose(
        { origin: origin.origin, accounts: [], generated },
        event.windowId,
      );
      return answer === "generate" ? fillNew(form, generated) : NO_ANSWER;
    }
    if (!isLogin(role)) return NO_ANSWER;
    const matches = await this.#accounts(origin);
    if (!matches.length) return NO_ANSWER;
    // One account of this very origin, in a frame of the page's own origin: filled. A
    // cross-origin frame always asks, naming its site.
    if (
      matches.length === 1 && matches[0].kind === "exact" &&
      event.sameOriginWithAncestors
    ) {
      return await this.#fill(form, matches[0].entry);
    }
    const answer = await this.#ui.choose(
      {
        origin: origin.origin,
        accounts: matches.map(offered),
        generated: null,
      },
      event.windowId,
    );
    if (typeof answer !== "object") return NO_ANSWER;
    const picked = matches.find((m) => m.entry.id === answer.entryId);
    return picked ? await this.#fill(form, picked.entry) : NO_ANSWER;
  }

  /** The user picked `accountId` in the hook's in-page chooser of `form`. */
  async #pick(
    origin: EngineOrigin,
    form: Form,
    accountId: string,
  ): Promise<AutofillAnswer> {
    if (accountId === "generate") {
      const field = form.fields.find((f) => fieldRole(f) === "new-password");
      if (!field) return NO_ANSWER;
      const generated = this.#generate(hintsOf(field));
      return generated ? fillNew(form, generated) : NO_ANSWER;
    }
    if (!form.fields.some((f) => isLogin(fieldRole(f)))) return NO_ANSWER;
    // Only an account this origin is offered: an id from elsewhere fills nothing.
    const picked = (await this.#accounts(origin)).find((m) =>
      m.entry.id === accountId
    );
    return picked ? await this.#fill(form, picked.entry) : NO_ANSWER;
  }

  /** The user name and password fields of `form`, filled with `entry`. */
  async #fill(form: Form, entry: PasswordEntry): Promise<AutofillAnswer> {
    const password = await this.#store.reveal(entry.id);
    const values: Record<string, string> = {};
    for (const f of form.fields) {
      const role = fieldRole(f);
      if (role === "username") values[f.id] = entry.username;
      if (role === "current-password") values[f.id] = password;
    }
    await this.#store.markUsed(entry.id);
    return { kind: "fill", values };
  }

  /** The form was submitted: ask to save or update, unless there is nothing to ask. */
  async #submitted(
    origin: EngineOrigin,
    event: Extract<AutofillHookEvent, { kind: "submit" }>,
    sent: Submission,
  ): Promise<void> {
    // A private window saves nothing and asks nothing; the store is not even read.
    if (isPrivatePartition(event.partition)) return;
    const decision = decideSave(origin, sent, {
      isPrivate: false,
      offerToSave: await this.#store.offerToSave(),
      never: await this.#store.neverSites(),
      saved: await this.#store.withValues(origin.origin),
    });
    if (decision.kind === "none") return;
    const answer = await this.#ui.askSave(decision, event.windowId);
    await applySaveAnswer(this.#store, decision, answer);
  }
}

/** A form's key: its web view's and its own id (the hook's ids are per page). */
const formKey = (event: AutofillHookEvent, formId: string) =>
  `${event.webviewId}\n${formId}`;

const isLogin = (role: FieldRole) =>
  role === "username" || role === "current-password";

/** What a submitted form held, by role: the first value of each. */
function submission(
  form: Form,
  event: Extract<AutofillHookEvent, { kind: "submit" }>,
): Submission {
  const first = (role: FieldRole) =>
    form.fields.find((f) => fieldRole(f) === role && event.values[f.id])
      ?.id;
  const value = (role: FieldRole) => {
    const id = first(role);
    return id ? event.values[id] : "";
  };
  const newPassword = value("new-password");
  return {
    username: value("username"),
    password: value("current-password"),
    ...(newPassword ? { newPassword } : {}),
  };
}

function offered(m: LoginMatch<PasswordEntry>): OfferedAccount {
  return {
    id: m.entry.id,
    username: m.entry.username,
    origin: m.entry.origin,
    exact: m.kind === "exact",
  };
}

/** Text shown in the runtime's chooser: no control characters, at most 80 characters. */
function label(text: string): string {
  // deno-lint-ignore no-control-regex
  const clean = text.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").trim();
  return clean.length > 80 ? `${clean.slice(0, 79)}…` : clean;
}

/** An account as the hook's chooser lists it: a label (with the site when it is another one). */
function hookAccount(a: OfferedAccount): AutofillAccount {
  const name = label(a.username) || "(no user name)";
  let host = a.origin;
  try {
    host = new URL(a.origin).host;
  } catch {
    // Kept as saved.
  }
  return {
    id: a.id,
    label: a.exact ? name : `${name} (${host})`,
    site: a.origin,
  };
}

function hintsOf(field: AutofillField): GeneratorHints {
  return {
    ...(field.minLength !== undefined ? { minLength: field.minLength } : {}),
    ...(field.maxLength !== undefined ? { maxLength: field.maxLength } : {}),
    ...(field.pattern ? { pattern: field.pattern } : {}),
  };
}

/** Every new-password field of `form` (the field and its confirmation) with `generated`. */
function fillNew(form: Form, generated: string): AutofillAnswer {
  const values: Record<string, string> = {};
  for (const f of form.fields) {
    if (fieldRole(f) === "new-password") values[f.id] = generated;
  }
  return { kind: "fill", values };
}
