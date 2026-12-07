/**
 * The adapter between Denext's isolated-world autofill hook and Qutty's saved passwords.
 *
 * The hook (a shim in each web tile's isolated world; the frame's origin and the tile's storage
 * partition come from the engine, never from the page) reports a login form's life as
 * {@linkcode AutofillHookEvent}s and takes one {@linkcode AutofillAnswer} for each:
 *
 * - `form-found`: a form with a password field (or a lone user name field) appeared. Its fields
 *   are listed with their `autocomplete` tokens and, for a password field, the `minlength`,
 *   `maxlength` and `pattern` the generator honours. Answered with an offer (the key icon to
 *   draw, and the accounts' names for the chooser) or nothing. **Never with values.**
 * - `focus`: a field of the form got focus. Answered as `form-found` is, for that field.
 * - `key-icon`: the user clicked the key icon in a field. A user action: the one way, with
 *   `pick`, to get values filled.
 * - `pick`: the user picked an account (or "Use a strong password") in the hook's in-page chooser.
 * - `submit`: the form was submitted. Carries what the fields held; answered with nothing (the
 *   "Save password?" question is Qutty's own window, asked after).
 *
 * `key-icon` and `pick` carry `userActivation`, the engine's word that a trusted (not scripted)
 * click or key press caused them; without it they fill nothing.
 *
 * The field names here are Qutty's reading of the contract until the hook ships: this file is the
 * one place to adjust then.
 *
 * Pure and client-safe.
 *
 * @module
 */

import type { EngineFrame } from "../passkeys/engine-origin.ts";

/** A field of a login form, as the hook describes it. Never its value (but at `submit`). */
export interface AutofillField {
  /** The hook's id for the field, stable while the page lives. */
  id: string;
  /** The input's `type` (`text`, `email`, `password`, `tel`, …), lower case. */
  type: string;
  /** The `autocomplete` attribute as written (`"username"`, `"section-a new-password"`, …). */
  autocomplete: string;
  /** The `minlength` / `maxlength` / `pattern` attributes, when set. */
  minLength?: number;
  maxLength?: number;
  pattern?: string;
}

/** What every event carries: the frame (engine-verified) and where it is. */
export interface AutofillEventBase extends EngineFrame {
  /** The web tile the form is in. */
  tileId: string;
  /** The window the tile is in: the chooser and the save question are shown there. */
  window?: string;
  /** The tile's storage partition (`ephemeral:…` for a private window's tile). */
  partition?: string;
  /** The hook's id for the form, stable while the page lives. */
  formId: string;
}

/** One autofill event of a web tile. */
export type AutofillHookEvent =
  | AutofillEventBase & { kind: "form-found"; fields: AutofillField[] }
  | AutofillEventBase & { kind: "focus"; fieldId: string }
  | AutofillEventBase & {
    kind: "key-icon";
    fieldId: string;
    userActivation: boolean;
  }
  | AutofillEventBase & {
    kind: "pick";
    fieldId: string;
    /** An offered account's id, or `"generate"` for "Use a strong password". */
    choice: string;
    userActivation: boolean;
  }
  | AutofillEventBase & {
    kind: "submit";
    username: string;
    password: string;
    newPassword?: string;
  };

/** An account the chooser may list: its name only. */
export interface OfferedAccount {
  id: string;
  username: string;
  /** The site it was saved for, when it is not the page's own origin (a subdomain's). */
  origin: string;
  exact: boolean;
}

/** What the hook is answered with. */
export type AutofillAnswer =
  | { kind: "none" }
  | {
    kind: "offer";
    /** The fields to draw the key icon in. */
    fieldIds: string[];
    accounts: OfferedAccount[];
    /** Whether "Use a strong password" is offered (a `new-password` field). */
    generate: boolean;
  }
  | { kind: "fill"; values: { fieldId: string; value: string }[] };

/** The answer that does nothing. */
export const NO_ANSWER: AutofillAnswer = Object.freeze({ kind: "none" });

const MAX_ID = 256;
const MAX_FIELDS = 64;
const MAX_VALUE = 4096;

const malformed = (what: string) =>
  new TypeError(`the autofill event's ${what} is missing or malformed`);

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function id(v: unknown, what: string): string {
  if (typeof v !== "string" || !v || v.length > MAX_ID) throw malformed(what);
  return v;
}

function value(v: unknown, what: string): string {
  if (v === undefined || v === null) return "";
  if (typeof v !== "string" || v.length > MAX_VALUE) throw malformed(what);
  return v;
}

const optString = (v: unknown, max: number) =>
  typeof v === "string" && v.length <= max ? v : undefined;

const optLength = (v: unknown) =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : undefined;

function field(raw: unknown): AutofillField {
  if (!isRecord(raw)) throw malformed("field");
  const out: AutofillField = {
    id: id(raw.id, "field id"),
    type: (optString(raw.type, 32) ?? "text").toLowerCase(),
    autocomplete: optString(raw.autocomplete, 256) ?? "",
  };
  const min = optLength(raw.minLength);
  const max = optLength(raw.maxLength);
  const pattern = optString(raw.pattern, 1024);
  if (min !== undefined) out.minLength = min;
  if (max !== undefined) out.maxLength = max;
  if (pattern) out.pattern = pattern;
  return out;
}

/** The frame and place fields every event has. */
function base(r: Record<string, unknown>): AutofillEventBase {
  if (typeof r.origin !== "string" || !r.origin) throw malformed("origin");
  return {
    origin: r.origin,
    ...(typeof r.topOrigin === "string" ? { topOrigin: r.topOrigin } : {}),
    sameOriginWithAncestors: r.sameOriginWithAncestors === true,
    tileId: id(r.tileId, "tile id"),
    formId: id(r.formId, "form id"),
    ...(typeof r.window === "string" ? { window: r.window } : {}),
    ...(typeof r.partition === "string" ? { partition: r.partition } : {}),
  };
}

/** A hook event from its wire form. Throws a `TypeError` when it is malformed. */
export function autofillEventFromHook(raw: unknown): AutofillHookEvent {
  if (!isRecord(raw)) throw malformed("body");
  const b = base(raw);
  switch (raw.kind) {
    case "form-found": {
      if (!Array.isArray(raw.fields) || raw.fields.length > MAX_FIELDS) {
        throw malformed("fields");
      }
      return { ...b, kind: "form-found", fields: raw.fields.map(field) };
    }
    case "focus":
      return { ...b, kind: "focus", fieldId: id(raw.fieldId, "field id") };
    case "key-icon":
      return {
        ...b,
        kind: "key-icon",
        fieldId: id(raw.fieldId, "field id"),
        userActivation: raw.userActivation === true,
      };
    case "pick":
      return {
        ...b,
        kind: "pick",
        fieldId: id(raw.fieldId, "field id"),
        choice: id(raw.choice, "choice"),
        userActivation: raw.userActivation === true,
      };
    case "submit": {
      const newPassword = value(raw.newPassword, "new password");
      return {
        ...b,
        kind: "submit",
        username: value(raw.username, "user name"),
        password: value(raw.password, "password"),
        ...(newPassword ? { newPassword } : {}),
      };
    }
    default:
      throw malformed("kind");
  }
}

/** Whether a tile's storage partition is a private window's (lib/web/private.ts). */
export function isPrivatePartition(partition: string | undefined): boolean {
  return typeof partition === "string" && partition.startsWith("ephemeral:");
}
