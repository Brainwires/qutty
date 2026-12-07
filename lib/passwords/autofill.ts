/**
 * Autofill of saved passwords in web tiles, driven by the autofill hook's events
 * (lib/passwords/hook.ts).
 *
 * **Values are filled only after a user action**: a click on the key icon the hook draws in a
 * field, or a pick in a chooser, each vouched for by the engine (`userActivation`). A form that
 * appears, or a field that gets focus, is answered with the accounts' names at most, never with a
 * password. Silent fill on page load is what lets an injected or invisible form on a trusted site
 * (stored XSS, a compromised ad frame) collect a saved password with no one at the keyboard; a fill
 * the user asked for cannot be harvested that way. So there is no setting to turn it on.
 *
 * The page's `autocomplete` hints decide what a field gets ({@linkcode fieldRole}): `username` and
 * `current-password` fields are offered the saved accounts, a `new-password` field is offered a
 * generated password (lib/passwords/generator.ts, with the field's `minlength` / `maxlength` /
 * `pattern`), and a `one-time-code` field is left alone.
 *
 * A key icon with one account saved for the page's exact origin fills it; anything else (several
 * accounts, or ones saved for another origin of the site) goes through the chooser, so the user
 * sees which account and site they fill. After a submit, the "Save password?" flow
 * (lib/passwords/flow.ts) runs, never in a private window; filling is allowed there, as browsers
 * allow it.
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
} from "./flow.ts";
import {
  type AutofillAnswer,
  type AutofillField,
  type AutofillHookEvent,
  isPrivatePartition,
  NO_ANSWER,
  type OfferedAccount,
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

/** How many forms are remembered (the oldest go first). */
const MAX_FORMS = 256;

export interface AutofillOptions {
  store: PasswordStore;
  ui: AutofillUi;
  /** The generator (tests make it deterministic). */
  generate?: (hints: GeneratorHints) => string | null;
}

/** Answers the autofill hook's events for every web tile. */
export class Autofill {
  readonly #store: PasswordStore;
  readonly #ui: AutofillUi;
  readonly #generate: (hints: GeneratorHints) => string | null;
  readonly #forms = new Map<string, Form>();

  constructor(opts: AutofillOptions) {
    this.#store = opts.store;
    this.#ui = opts.ui;
    this.#generate = opts.generate ?? ((hints) => generatePassword(hints));
  }

  /** Answer one hook event (lib/passwords/hook.ts `autofillEventFromHook` checked its form). */
  async handle(event: AutofillHookEvent): Promise<AutofillAnswer> {
    const origin = EngineOrigin.fromHook(event);
    const key = `${event.tileId}\n${event.formId}`;
    switch (event.kind) {
      case "form-found": {
        this.#remember(key, { origin: origin.origin, fields: event.fields });
        return await this.#offer(origin, event.fields);
      }
      case "focus": {
        const form = this.#form(key, origin);
        const field = form?.fields.find((f) => f.id === event.fieldId);
        return form && field ? await this.#offer(origin, [field]) : NO_ANSWER;
      }
      case "key-icon":
      case "pick": {
        // The one way to values: a trusted user action, on a field of a form this origin showed.
        if (!event.userActivation) return NO_ANSWER;
        const form = this.#form(key, origin);
        const field = form?.fields.find((f) => f.id === event.fieldId);
        if (!form || !field) return NO_ANSWER;
        return event.kind === "pick"
          ? await this.#pick(origin, form, field, event.choice)
          : await this.#keyIcon(origin, form, field, event.window);
      }
      case "submit": {
        this.#forms.delete(key);
        await this.#submitted(origin, event);
        return NO_ANSWER;
      }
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

  /** The key icon and the chooser's names for `fields`: never a value. */
  async #offer(
    origin: EngineOrigin,
    fields: readonly AutofillField[],
  ): Promise<AutofillAnswer> {
    const login = fields.filter((f) => {
      const role = fieldRole(f);
      return role === "username" || role === "current-password";
    });
    const fresh = fields.filter((f) => fieldRole(f) === "new-password");
    const matches = login.length ? await this.#accounts(origin) : [];
    const fieldIds = [
      ...(matches.length ? login.map((f) => f.id) : []),
      ...fresh.map((f) => f.id),
    ];
    if (!fieldIds.length) return NO_ANSWER;
    return {
      kind: "offer",
      fieldIds,
      accounts: matches.map(offered),
      generate: fresh.length > 0,
    };
  }

  /** The key icon in `field` was clicked. */
  async #keyIcon(
    origin: EngineOrigin,
    form: Form,
    field: AutofillField,
    window: string | undefined,
  ): Promise<AutofillAnswer> {
    const role = fieldRole(field);
    if (role === "new-password") {
      const generated = this.#generate(hintsOf(field));
      if (!generated) return NO_ANSWER;
      const answer = await this.#ui.choose(
        { origin: origin.origin, accounts: [], generated },
        window,
      );
      return answer === "generate" ? fillNew(form, generated) : NO_ANSWER;
    }
    if (role !== "username" && role !== "current-password") return NO_ANSWER;
    const matches = await this.#accounts(origin);
    if (!matches.length) return NO_ANSWER;
    if (matches.length === 1 && matches[0].kind === "exact") {
      return await this.#fill(form, matches[0].entry);
    }
    const answer = await this.#ui.choose(
      {
        origin: origin.origin,
        accounts: matches.map(offered),
        generated: null,
      },
      window,
    );
    if (typeof answer !== "object") return NO_ANSWER;
    const picked = matches.find((m) => m.entry.id === answer.entryId);
    return picked ? await this.#fill(form, picked.entry) : NO_ANSWER;
  }

  /** The user picked `choice` in the hook's in-page chooser for `field`. */
  async #pick(
    origin: EngineOrigin,
    form: Form,
    field: AutofillField,
    choice: string,
  ): Promise<AutofillAnswer> {
    const role = fieldRole(field);
    if (choice === "generate") {
      if (role !== "new-password") return NO_ANSWER;
      const generated = this.#generate(hintsOf(field));
      return generated ? fillNew(form, generated) : NO_ANSWER;
    }
    if (role !== "username" && role !== "current-password") return NO_ANSWER;
    // Only an account this origin is offered: an id from elsewhere fills nothing.
    const picked = (await this.#accounts(origin)).find((m) =>
      m.entry.id === choice
    );
    return picked ? await this.#fill(form, picked.entry) : NO_ANSWER;
  }

  /** The user name and password fields of `form`, filled with `entry`. */
  async #fill(form: Form, entry: PasswordEntry): Promise<AutofillAnswer> {
    const password = await this.#store.reveal(entry.id);
    const values: { fieldId: string; value: string }[] = [];
    for (const f of form.fields) {
      const role = fieldRole(f);
      if (role === "username") {
        values.push({ fieldId: f.id, value: entry.username });
      }
      if (role === "current-password") {
        values.push({ fieldId: f.id, value: password });
      }
    }
    await this.#store.markUsed(entry.id);
    return { kind: "fill", values };
  }

  /** The form was submitted: ask to save or update, unless there is nothing to ask. */
  async #submitted(
    origin: EngineOrigin,
    event: Extract<AutofillHookEvent, { kind: "submit" }>,
  ): Promise<void> {
    // A private window saves nothing and asks nothing; the store is not even read.
    if (isPrivatePartition(event.partition)) return;
    const decision = decideSave(origin, event, {
      isPrivate: false,
      offerToSave: await this.#store.offerToSave(),
      never: await this.#store.neverSites(),
      saved: await this.#store.withValues(origin.origin),
    });
    if (decision.kind === "none") return;
    const answer = await this.#ui.askSave(decision, event.window);
    await applySaveAnswer(this.#store, decision, answer);
  }
}

function offered(m: LoginMatch<PasswordEntry>): OfferedAccount {
  return {
    id: m.entry.id,
    username: m.entry.username,
    origin: m.entry.origin,
    exact: m.kind === "exact",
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
  return {
    kind: "fill",
    values: form.fields
      .filter((f) => fieldRole(f) === "new-password")
      .map((f) => ({ fieldId: f.id, value: generated })),
  };
}
