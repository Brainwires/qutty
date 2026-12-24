/**
 * The adapter between Denext's autofill hook and Qutty's saved passwords.
 *
 * The hook (`runDesktop({ autofill: { handler } })`, `setAutofillHandler` on its result, or
 * `host.setAutofillHandler` from an extension; WKWebView and WebKitGTK run its script in an
 * isolated world) reports a page's login forms as {@linkcode AutofillHookEvent}s and takes one
 * {@linkcode AutofillAnswer} (or none) for each. Every event carries its `id`, the denext ids of
 * its web view and window (`webviewId` 0: a window's own page), the view's storage `partition`
 * (`null` for a window's own page) and the engine's word on the frame (`frame.origin`,
 * `frame.topOrigin`, `frame.sameOriginWithAncestors`), never the page's:
 *
 * - `form-found`: login forms appeared or changed (`forms`, each with its fields' `type`,
 *   `autocomplete`, `minLength`, `maxLength`, `pattern`). Answered with an `offer` (the fields to
 *   draw the key icon in, the accounts' labels for the in-page chooser, "Suggest a strong
 *   password") or `none`. **Never with values.**
 * - `focus`: a reported field (`formId`, `fieldId`) got focus. Answered as `form-found` is.
 * - `key-icon`: the user clicked a field's key icon. A `fill` only when `userActivation`.
 * - `pick`: the user picked a chooser entry (`accountId`: an offered account's id, or
 *   `"generate"`). A `fill` only when `userActivation`.
 * - `submit`: a form was submitted, with its non-empty fields' `values` by field id. No answer
 *   (the "Save password?" question is Qutty's own window, asked after).
 *
 * The runtime draws the key icon and the chooser (laufey: labels only) and fills the fields; an
 * answer the event cannot take (values in an offer, a fill without a user's click) is refused,
 * not consumed, and reported (`onAutofillRefused`: `{ id, kind, answer }`). Replacing the
 * handler answers the events still pending with `none`.
 *
 * Pure and client-safe.
 *
 * @module
 */

import type { EngineFrame } from "../passkeys/engine-origin.ts";
import { MAX_PATTERN_LENGTH } from "./generator.ts";

/** A fillable input of a login form, as the hook describes it. Never its value. */
export interface AutofillField {
  /** The hook's id for the field, stable while the element lives. */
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

/** A login form (or the document's inputs outside a form). */
export interface AutofillForm {
  formId: string;
  fields: AutofillField[];
}

/** What every event carries: the event, where it is, and the frame (engine-verified). */
export interface AutofillEventBase extends EngineFrame {
  /** The event's id (answered at most once). */
  id: number;
  /** The web view (denext id; `"0"` for a window's own page). */
  webviewId: string;
  /** The window (denext id): its profile's passwords; the chooser and the question go there. */
  windowId: string;
  /** The view's storage partition (`ephemeral:…` for a private window's; absent: a window's own page). */
  partition?: string;
}

/** One autofill event, parsed. */
export type AutofillHookEvent =
  | AutofillEventBase & { kind: "form-found"; forms: AutofillForm[] }
  | AutofillEventBase & { kind: "focus"; formId: string; fieldId: string }
  | AutofillEventBase & {
    kind: "key-icon";
    formId: string;
    fieldId: string;
    userActivation: boolean;
  }
  | AutofillEventBase & {
    kind: "pick";
    formId: string;
    /** An offered account's id, or `"generate"` for "Suggest a strong password". */
    accountId: string;
    userActivation: boolean;
  }
  | AutofillEventBase & {
    kind: "submit";
    formId: string;
    /** The form's non-empty fields' values, by field id. */
    values: Record<string, string>;
    userActivation: boolean;
  };

/** An event's kind. */
export type AutofillEventKind = AutofillHookEvent["kind"];

/** An account the in-page chooser lists: only `label` is shown. */
export interface AutofillAccount {
  /** Non-empty, and not `"generate"`. */
  id: string;
  /** Non-empty. */
  label: string;
  /** The site it was saved for. */
  site?: string;
}

/** What the hook is answered with. */
export type AutofillAnswer =
  | { kind: "none" }
  | {
    kind: "offer";
    /** The fields to draw the key icon in. */
    fields: string[];
    accounts: AutofillAccount[];
    /** "Suggest a strong password" (a `new-password` field). */
    generate?: boolean;
  }
  | { kind: "fill"; values: Record<string, string> };

/** The answer that does nothing. */
export const NO_ANSWER: AutofillAnswer = Object.freeze({ kind: "none" });

/** The most accounts an offer lists (the hook's limit). */
export const MAX_OFFERED = 64;

const MAX_ID = 256;
const MAX_FORMS = 64;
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

/** A denext id: a non-negative integer or a non-empty string, as a string. */
function denextId(v: unknown, what: string): string {
  if (typeof v === "number" && Number.isInteger(v) && v >= 0) return String(v);
  return id(v, what);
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
  const pattern = optString(raw.pattern, MAX_PATTERN_LENGTH);
  if (min !== undefined) out.minLength = min;
  if (max !== undefined) out.maxLength = max;
  if (pattern) out.pattern = pattern;
  return out;
}

function form(raw: unknown): AutofillForm {
  if (!isRecord(raw)) throw malformed("form");
  if (!Array.isArray(raw.fields) || raw.fields.length > MAX_FIELDS) {
    throw malformed("fields");
  }
  return { formId: id(raw.formId, "form id"), fields: raw.fields.map(field) };
}

function values(raw: unknown): Record<string, string> {
  if (!isRecord(raw)) throw malformed("values");
  const entries = Object.entries(raw);
  if (entries.length > MAX_FIELDS) throw malformed("values");
  const out: Record<string, string> = {};
  for (const [k, v] of entries) {
    if (typeof v !== "string" || v.length > MAX_VALUE) throw malformed("value");
    out[id(k, "field id")] = v;
  }
  return out;
}

/** The event, place and frame fields every event has. */
function base(r: Record<string, unknown>): AutofillEventBase {
  if (typeof r.id !== "number" || !Number.isInteger(r.id) || r.id < 0) {
    throw malformed("id");
  }
  const frame = r.frame;
  if (!isRecord(frame) || typeof frame.origin !== "string" || !frame.origin) {
    throw malformed("frame");
  }
  if (r.partition !== null && r.partition !== undefined) {
    if (typeof r.partition !== "string") throw malformed("partition");
  }
  return {
    id: r.id,
    webviewId: denextId(r.webviewId, "web view id"),
    windowId: denextId(r.windowId, "window id"),
    ...(typeof r.partition === "string" ? { partition: r.partition } : {}),
    origin: frame.origin,
    ...(typeof frame.topOrigin === "string"
      ? { topOrigin: frame.topOrigin }
      : {}),
    sameOriginWithAncestors: frame.sameOriginWithAncestors === true,
  };
}

/** A hook event from its wire form. Throws a `TypeError` when it is malformed. */
export function autofillEventFromHook(raw: unknown): AutofillHookEvent {
  if (!isRecord(raw)) throw malformed("body");
  const b = base(raw);
  const activation = raw.userActivation === true;
  switch (raw.kind) {
    case "form-found": {
      if (!Array.isArray(raw.forms) || raw.forms.length > MAX_FORMS) {
        throw malformed("forms");
      }
      return { ...b, kind: "form-found", forms: raw.forms.map(form) };
    }
    case "focus":
      return {
        ...b,
        kind: "focus",
        formId: id(raw.formId, "form id"),
        fieldId: id(raw.fieldId, "field id"),
      };
    case "key-icon":
      return {
        ...b,
        kind: "key-icon",
        formId: id(raw.formId, "form id"),
        fieldId: id(raw.fieldId, "field id"),
        userActivation: activation,
      };
    case "pick":
      return {
        ...b,
        kind: "pick",
        formId: id(raw.formId, "form id"),
        accountId: id(raw.accountId, "account id"),
        userActivation: activation,
      };
    case "submit":
      return {
        ...b,
        kind: "submit",
        formId: id(raw.formId, "form id"),
        values: values(raw.values),
        userActivation: activation,
      };
    default:
      throw malformed("kind");
  }
}

/** What `onAutofillRefused` reports: an answer the event could not take. */
export interface AutofillRefusal {
  id: number;
  kind: AutofillEventKind;
  answer: AutofillAnswer["kind"];
}

/** A refusal from its wire form, or `undefined` when it is malformed. */
export function autofillRefusalFrom(raw: unknown): AutofillRefusal | undefined {
  const r = isRecord(raw) && isRecord(raw.detail) ? raw.detail : raw;
  if (!isRecord(r) || typeof r.id !== "number") return undefined;
  const kinds = ["form-found", "focus", "key-icon", "pick", "submit"];
  const answers = ["offer", "fill", "none"];
  if (typeof r.kind !== "string" || !kinds.includes(r.kind)) return undefined;
  if (typeof r.answer !== "string" || !answers.includes(r.answer)) {
    return undefined;
  }
  return {
    id: r.id,
    kind: r.kind as AutofillEventKind,
    answer: r.answer as AutofillAnswer["kind"],
  };
}

/** Whether a tile's storage partition is a private window's (lib/web/private.ts). */
export function isPrivatePartition(partition: string | undefined): boolean {
  return typeof partition === "string" && partition.startsWith("ephemeral:");
}
