/**
 * Settings → Links & web → Browser → Default browser: whether Qutty is the OS's default web
 * browser, and the words for what "Make Qutty the default browser" did. The calls are Denext's
 * (`defaultBrowserStatus` / `setAsDefaultBrowser` from `denext/desktop/app`, over the
 * `defaultBrowser` capability that `desktop.app.webBrowser` turns on; runtime 3.0.0-denext.43).
 * Pure and client-safe (tests/web_default_browser_test.ts).
 *
 * @module
 */

import type {
  DefaultBrowserStatus,
  SetDefaultBrowserOutcome,
} from "denext/desktop/app";

/** What the section shows: nothing (not the desktop app), a note, or the status. */
export type DefaultBrowserView =
  | { kind: "hidden" }
  | { kind: "loading" }
  | { kind: "note"; text: string }
  | { kind: "status"; status: DefaultBrowserStatus };

/**
 * The view for a failed status call: hidden off the desktop app (`unavailable`: the browser demo,
 * a build without `desktop.app.webBrowser`), else a note (`unsupported`: an older runtime).
 */
export function defaultBrowserFailure(err: unknown): DefaultBrowserView {
  const code = (err as { code?: unknown } | null)?.code;
  if (code === "unsupported") {
    return {
      kind: "note",
      text:
        "Making Qutty the default browser needs a runtime update: this copy's runtime cannot ask the system.",
    };
  }
  return { kind: "hidden" };
}

/** The status in a sentence. */
export function defaultBrowserText(status: DefaultBrowserStatus): string {
  if (status.isDefault) return "Qutty is your default browser.";
  const { http, https } = status.schemes;
  if (http || https) {
    return `Qutty opens ${
      http ? "http" : "https"
    } links only: another browser opens the others.`;
  }
  return "Another browser is your default browser.";
}

/**
 * What the button's request came to, in a sentence (`""` when Qutty is the default now: the
 * status says so).
 */
export function setOutcomeText(outcome: SetDefaultBrowserOutcome): string {
  const reason = outcome.status.reason;
  switch (outcome.result) {
    case "ok":
      return "";
    case "declined":
      return "You kept your current default browser.";
    case "settings-opened":
      return "Pick Qutty as the web browser in Settings → Default apps, then come back to Qutty.";
    case "not-supported":
      return reason ??
        "This copy of Qutty cannot be the default browser (install the packaged app).";
    case "failed":
      return reason
        ? `The system could not change the default browser: ${reason}`
        : "The system could not change the default browser.";
  }
}

/** Whether the button shows: Qutty is not the default, and the OS lets it ask (or opens Settings). */
export function canAskToBeDefault(
  status: DefaultBrowserStatus,
  os: "mac" | "other" | "win",
): boolean {
  // Windows lets only the user choose: `canSet` is always false there and the call opens Settings.
  return !status.isDefault && (status.canSet || os === "win");
}
