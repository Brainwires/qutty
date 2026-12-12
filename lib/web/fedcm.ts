// FedCM (Federated Credential Management) browser-role UI coordinator.
//
// Denext's runtime (3.0.0-denext.44 / laufey API 68) carries out a page's
// `navigator.credentials.get({ identity })` directly — fetching the IdP's config, accounts and
// assertion under FedCM's privacy rules — and delegates only the user-facing account chooser and
// sign-in-needed prompt to the app (`host.setFedcmHandler`).
//
// Like passkeys (desktop/passkeys.ts) and saved passwords (desktop/passwords.ts), Qutty answers
// through the OS's own native message box (`host.confirm`) owned by the requesting window, so no
// page script can spoof or answer the prompt, and Cancel is always the default button.
//
// Security:
// - Never log requests, accounts, emails, or answers.
// - Never fetch `idp.iconUrl` or `account.pictureUrl`.
// - Strip control and bidi-override characters from all IdP/account strings before displaying.
// - Only display or open `https:` URLs (plus loopback `http:` for local testing).

import type {
  DesktopConfirmOptions,
  DesktopFedcmAccount,
  DesktopFedcmAnswer,
  DesktopFedcmContext,
  DesktopFedcmRequest,
} from "denext/desktop";
import { hostLabel } from "./url.ts";

/** Maximum account buttons shown in one native chooser dialog. */
export const MAX_FEDCM_ACCOUNTS = 4;

const UNSAFE_TEXT_RE = /[\p{Cc}\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;

/**
 * Strip ASCII control characters and Unicode bidi-override controls from untrusted IdP / account
 * strings, collapse whitespace, and cap length.
 */
export function cleanFedcmText(text: string | undefined, max = 80): string {
  if (!text) return "";
  const clean = text.replace(UNSAFE_TEXT_RE, " ").replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function isLoopbackHost(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" ||
    hostname === "[::1]" || hostname === "::1";
}

/** Accept `https:` URLs (and loopback `http:` for local fixtures); reject everything else. */
export function safeFedcmUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (u.protocol === "https:") return u.href;
    if (u.protocol === "http:" && isLoopbackHost(u.hostname)) return u.href;
    return null;
  } catch {
    return null;
  }
}

/** Human-readable verb phrase for the page's FedCM `context`. */
export function fedcmContextVerb(context: DesktopFedcmContext): string {
  switch (context) {
    case "signup":
      return "Sign up for";
    case "use":
      return "Use";
    case "continue":
      return "Continue to";
    case "signin":
    default:
      return "Sign in to";
  }
}

function idpDisplayName(req: DesktopFedcmRequest): string {
  return cleanFedcmText(req.idp.name, 60) || hostLabel(req.idp.origin);
}

function accountPrimary(acct: DesktopFedcmAccount): string {
  return cleanFedcmText(acct.name, 48) ||
    cleanFedcmText(acct.givenName, 48) ||
    cleanFedcmText(acct.email, 48) ||
    cleanFedcmText(acct.username, 48) ||
    cleanFedcmText(acct.tel, 48) ||
    "Account";
}

function accountSecondary(acct: DesktopFedcmAccount, primary: string): string {
  for (const candidate of [acct.email, acct.username, acct.tel]) {
    const clean = cleanFedcmText(candidate, 48);
    if (clean && clean !== primary) return clean;
  }
  return "";
}

function accountButtonLabel(acct: DesktopFedcmAccount): string {
  const primary = accountPrimary(acct);
  const secondary = accountSecondary(acct, primary);
  return secondary ? `${primary} (${secondary})` : primary;
}

/** A native confirmation box and the typed answer each button maps to. */
export interface FedcmQuestion<A> {
  options: DesktopConfirmOptions;
  answers: A[];
}

function buildQuestion<A>(
  title: string,
  message: string,
  detail: string,
  choices: [string, A][],
  cancel: [string, A],
  windowId: string,
): FedcmQuestion<A> {
  const all: [string, A][] = [...choices, cancel];
  const cancelId = all.length - 1;
  return {
    options: {
      title,
      message,
      detail,
      buttons: all.map(([label]) => label),
      // Cancel is always the default button so a stray Return never signs into a site.
      defaultId: cancelId,
      cancelId,
      kind: "info",
      ...(windowId ? { window: windowId } : {}),
    },
    answers: all.map(([, answer]) => answer),
  };
}

/** Order accounts for the chooser: returning accounts first when truncating past the button cap. */
function pickAccounts(
  accounts: readonly DesktopFedcmAccount[],
): { shown: DesktopFedcmAccount[]; omitted: number } {
  if (accounts.length <= MAX_FEDCM_ACCOUNTS) {
    return { shown: [...accounts], omitted: 0 };
  }
  const returning = accounts.filter((a) => a.returning);
  const fresh = accounts.filter((a) => !a.returning);
  const ordered = [...returning, ...fresh];
  return {
    shown: ordered.slice(0, MAX_FEDCM_ACCOUNTS),
    omitted: ordered.length - MAX_FEDCM_ACCOUNTS,
  };
}

/** Build the native account chooser dialog for a `"choose"` FedCM request (`null` if no accounts). */
export function fedcmChooseQuestion(
  req: Extract<DesktopFedcmRequest, { kind: "choose" }>,
): FedcmQuestion<DesktopFedcmAnswer> | null {
  if (req.accounts.length === 0) return null;
  const rpHost = hostLabel(req.rp.origin);
  const topHost = hostLabel(req.rp.topOrigin);
  const idpName = idpDisplayName(req);
  const idpHost = hostLabel(req.idp.origin);
  const verb = fedcmContextVerb(req.context);
  const { shown, omitted } = pickAccounts(req.accounts);

  const lines: string[] = [];
  if (req.rp.origin !== req.rp.topOrigin) {
    lines.push(`Requested by ${rpHost} inside ${topHost}.`);
  }
  lines.push(
    `Choose a ${idpName} (${idpHost}) account to share with ${rpHost}:`,
  );
  for (const acct of shown) {
    const label = accountButtonLabel(acct);
    lines.push(`• ${label}${acct.returning ? " (returning)" : ""}`);
  }
  if (omitted > 0) {
    lines.push(
      `(${omitted} more account${omitted === 1 ? "" : "s"} not shown.)`,
    );
  }

  const hasNewAccount = shown.some((a) => !a.returning);
  const termsUrl = safeFedcmUrl(req.idp.termsUrl);
  const privacyUrl = safeFedcmUrl(req.idp.privacyUrl);
  const disclosureShown = hasNewAccount;
  if (disclosureShown) {
    lines.push(
      "",
      `To continue with a new account, ${idpName} will share your name, email address, and profile picture with ${rpHost}.`,
    );
    if (privacyUrl) lines.push(`Privacy policy: ${privacyUrl}`);
    if (termsUrl) lines.push(`Terms of service: ${termsUrl}`);
  }

  const choices: [string, DesktopFedcmAnswer][] = shown.map((acct) => [
    accountButtonLabel(acct),
    acct.returning
      ? { accountId: acct.id }
      : { accountId: acct.id, disclosureTextShown: true },
  ]);

  return buildQuestion<DesktopFedcmAnswer>(
    `Sign in with ${idpName}`,
    `${verb} ${rpHost} with ${idpName}?`,
    lines.join("\n"),
    choices,
    ["Cancel", { cancel: true }],
    req.window,
  );
}

/** Build the native prompt when the IdP has no signed-in account (`"signin-needed"`). */
export function fedcmSigninNeededQuestion(
  req: Extract<DesktopFedcmRequest, { kind: "signin-needed" }>,
): FedcmQuestion<"open" | "cancel"> {
  const rpHost = hostLabel(req.rp.origin);
  const idpName = idpDisplayName(req);
  const idpHost = hostLabel(req.idp.origin);
  const verb = fedcmContextVerb(req.context);
  const lines = [
    `You aren't signed in to ${idpName} (${idpHost}) in this profile.`,
    `Open ${idpHost} in a new web tile to sign in, then continue.`,
  ];
  if (req.rp.origin !== req.rp.topOrigin) {
    lines.unshift(
      `Requested by ${rpHost} inside ${hostLabel(req.rp.topOrigin)}.`,
    );
  }
  return buildQuestion<"open" | "cancel">(
    `Sign in to ${idpName}`,
    `${verb} ${rpHost} with ${idpName}?`,
    lines.join("\n"),
    [["Open Sign-In Page", "open"]],
    ["Cancel", "cancel"],
    req.window,
  );
}

/** Build the follow-up prompt after opening `loginUrl` so the user can retry FedCM. */
export function fedcmRetryQuestion(
  req: Extract<DesktopFedcmRequest, { kind: "signin-needed" }>,
): FedcmQuestion<"retry" | "cancel"> {
  const rpHost = hostLabel(req.rp.origin);
  const idpName = idpDisplayName(req);
  return buildQuestion<"retry" | "cancel">(
    `Sign in with ${idpName}`,
    `Finished signing in to ${idpName}?`,
    `Choose Continue Sign-In to check your ${idpName} accounts for ${rpHost}.`,
    [["Continue Sign-In", "retry"]],
    ["Cancel", "cancel"],
    req.window,
  );
}

/** Dependencies injected into {@linkcode FedcmCoordinator} (pure, testable without native windows). */
export interface FedcmCoordinatorDeps {
  /** Show an OS-native confirmation dialog; returns the pressed button index or `null`. */
  confirm(options: DesktopConfirmOptions): Promise<number | null>;
  /** Open the IdP's sign-in URL in a new web tile of the requesting window (same partition). */
  openLoginUrl(windowId: string, url: string): void;
}

/**
 * Coordinates FedCM requests from Denext's runtime, tracking page cancellations so stale dialogs
 * never submit an answer after a page aborts or navigates.
 */
export class FedcmCoordinator {
  readonly #deps: FedcmCoordinatorDeps;
  readonly #cancelled = new Set<number>();

  constructor(deps: FedcmCoordinatorDeps) {
    this.#deps = deps;
  }

  /** Record that the page ended request `id` first (`host.onFedcmCancel`). */
  cancel(id: number): void {
    this.#cancelled.add(id);
  }

  /** Handle one FedCM request and return the answer (or `undefined` if already cancelled). */
  async handle(
    req: DesktopFedcmRequest,
  ): Promise<DesktopFedcmAnswer | undefined> {
    if (this.#cancelled.has(req.id)) {
      this.#cancelled.delete(req.id);
      return undefined;
    }
    try {
      if (req.kind === "choose") {
        const q = fedcmChooseQuestion(req);
        if (!q) return { cancel: true };
        const picked = await this.#ask(
          q,
          { cancel: true } as DesktopFedcmAnswer,
        );
        if (this.#takeCancelled(req.id)) return undefined;
        return picked;
      }

      if (!req.canRetry) return { cancel: true };
      const loginUrl = safeFedcmUrl(req.loginUrl);
      if (!loginUrl) return { cancel: true };

      const openDecision = await this.#ask(
        fedcmSigninNeededQuestion(req),
        "cancel",
      );
      if (this.#takeCancelled(req.id)) return undefined;
      if (openDecision !== "open") return { cancel: true };

      this.#deps.openLoginUrl(req.window, loginUrl);

      const retryDecision = await this.#ask(
        fedcmRetryQuestion(req),
        "cancel",
      );
      if (this.#takeCancelled(req.id)) return undefined;
      return retryDecision === "retry" ? { retry: true } : { cancel: true };
    } catch {
      if (this.#takeCancelled(req.id)) return undefined;
      return { cancel: true };
    }
  }

  #takeCancelled(id: number): boolean {
    return this.#cancelled.delete(id);
  }

  async #ask<A>(q: FedcmQuestion<A>, fallback: A): Promise<A> {
    const idx = await this.#deps.confirm(q.options);
    if (idx === null || idx < 0 || idx >= q.answers.length) return fallback;
    return q.answers[idx];
  }
}
