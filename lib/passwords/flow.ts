/**
 * The "Save password?" flow after a login form is submitted in a web tile.
 *
 * {@linkcode decideSave} turns one submission into what to ask, or why to ask nothing:
 *
 * - nothing in a private window, with "Offer to save passwords" off, for a site on the "Never
 *   save" list, without a password, or when the password is saved already;
 * - **save** for a user name (or, without one, a password) the site has none of;
 * - **update** when the site has the user name with another password, or (a change-password form
 *   without a user name) exactly one saved entry has the form's current password.
 *
 * {@linkcode applySaveAnswer} then does what the user picked: **Save** (or **Update**) stores it,
 * **Never for this site** adds the site to the list, **Not now** does nothing.
 *
 * The site is the origin the web engine reported for the form's frame (`EngineOrigin`).
 *
 * Pure apart from the store it is handed; client-safe.
 *
 * @module
 */

import type { EngineOrigin } from "../passkeys/engine-origin.ts";
import { siteOrigin } from "./match.ts";
import type { PasswordEntry, PasswordStore } from "./store.ts";

/** A submitted login form, as the autofill hook reports it. */
export interface Submission {
  username: string;
  /** The password field's value (a login form), or the current one (a change-password form). */
  password: string;
  /** A change-password or sign-up form's new password, when it has one. */
  newPassword?: string;
}

/** Why no question is asked. */
export type NoSaveReason =
  | "private"
  | "off"
  | "never"
  | "not-web"
  | "no-password"
  | "saved";

/** What to ask after a submission. */
export type SaveDecision =
  | { kind: "none"; reason: NoSaveReason }
  | { kind: "save"; origin: string; username: string; password: string }
  | {
    kind: "update";
    origin: string;
    entryId: string;
    username: string;
    password: string;
  };

/** The user's answer to the question. */
export type SaveAnswer = "save" | "never" | "not-now";

/** What {@linkcode decideSave} reads of the store. */
export interface SaveContext {
  /** The window is private: nothing is saved, and nothing is offered to be. */
  isPrivate: boolean;
  offerToSave: boolean;
  /** The "Never save" list (origins). */
  never: readonly string[];
  /** The entries saved for this exact origin, with their values. */
  saved: readonly { entry: PasswordEntry; password: string }[];
}

/** What to ask after `submission` on `page`. */
export function decideSave(
  page: EngineOrigin,
  submission: Submission,
  ctx: SaveContext,
): SaveDecision {
  if (ctx.isPrivate) return { kind: "none", reason: "private" };
  if (!ctx.offerToSave) return { kind: "none", reason: "off" };
  const site = siteOrigin(page.origin);
  if (!site || site.origin !== page.origin) {
    return { kind: "none", reason: "not-web" };
  }
  if (ctx.never.includes(site.origin)) return { kind: "none", reason: "never" };
  const password = submission.newPassword || submission.password;
  if (!password) return { kind: "none", reason: "no-password" };
  const origin = site.origin;
  let username = submission.username;
  let same = ctx.saved.find((s) => s.entry.username === username);
  if (!same && !username && submission.newPassword && submission.password) {
    // A change-password form with no user name field: the entry whose value it changes.
    const holders = ctx.saved.filter((s) => s.password === submission.password);
    if (holders.length === 1) {
      same = holders[0];
      username = same.entry.username;
    }
  }
  if (!same) return { kind: "save", origin, username, password };
  if (same.password === password) return { kind: "none", reason: "saved" };
  return { kind: "update", origin, entryId: same.entry.id, username, password };
}

/** Do what the user answered to `decision`'s question. */
export async function applySaveAnswer(
  store: PasswordStore,
  decision: SaveDecision,
  answer: SaveAnswer,
): Promise<void> {
  if (decision.kind === "none" || answer === "not-now") return;
  if (answer === "never") {
    await store.addNever(decision.origin);
    return;
  }
  if (decision.kind === "save") {
    await store.add({
      origin: decision.origin,
      username: decision.username,
      password: decision.password,
    });
    return;
  }
  await store.update(decision.entryId, { password: decision.password });
}
