/**
 * A Coding tile's login, end to end: how the login card runs the backend's own CLI login so it
 * finishes without copying a code, where its sign-in page opens, how a login that finished clears
 * the card, and when the card asks the CLI again.
 *
 * What each CLI does (read from the binaries; none is run to learn it):
 *
 * - Claude Code (`claude auth login`) listens on a localhost port and opens the sign-in page
 *   with `$BROWSER <url>` (else macOS `open`, `xdg-open`; a `browser` key in its settings comes
 *   first). That page redirects to `http://localhost:<port>/callback`, which finishes the login by
 *   itself. The link it *prints* ("If the browser didn't open, visit: …") is the manual one:
 *   its redirect is `platform.claude.com/oauth/code/callback`, a page that shows a code to paste
 *   at its always-shown "Paste code here if prompted >". Clicking that printed link was the
 *   copy-and-paste login.
 * - Codex (`codex login`) listens on `http://localhost:1455/auth/callback`, opens the page with
 *   the `webbrowser` crate and prints the same localhost-redirect link. That crate reads
 *   `$BROWSER` on Linux only (macOS: LaunchServices; Windows: ShellExecute), so on Linux its page
 *   opens in a web tile, and on macOS and Windows it is left to the system browser Codex opens
 *   itself (its callback finishes the login there, no code to paste). `codex login
 *   --device-auth` is its paste-a-code flow (another device), never the default here.
 * - Antigravity (`agy acp --login`, "Log in with Google interactively, then exit") is
 *   out-of-band by design (for editors over SSH or without a browser): it prints a Google link
 *   whose redirect is `antigravity.google/oauth-callback` and reads the code (or the landing
 *   URL) back from the terminal. It opens no browser and has no localhost callback, and Google
 *   refuses OAuth in an embedded web view (`disallowed_useragent`), so its link goes to the
 *   system browser; the code still has to be pasted back into the login tile.
 *
 * The opener: a login tile that opens in a Qutty web tile gets `BROWSER=~/.qutty/bin/qutty-browser`
 * (desktop/hub.ts), which runs `qutty-hook open <url>`: the hub hands the URL to the window
 * that owns the tile, which opens it in a web tile beside the login tile. The localhost callback
 * then completes inside Qutty (web tiles show any http(s) page, loopback included).
 *
 * Client-safe and pure.
 *
 * @module
 */

import type { AgentKind } from "./adapter.ts";
import { loginCommand } from "./tile.ts";

/** Where a login's sign-in page opens: a Qutty web tile, or the system's default browser. */
export type LoginBrowser = "tile" | "system";

/** The OS the CLI runs on (what `$BROWSER` support depends on). */
export type LoginOs = "mac" | "linux" | "windows";

/** How the login card runs a backend's login. */
export interface LoginPlan {
  program: string;
  args: string[];
  /** The tile's label ("Claude Code login"). */
  label: string;
  /** Where its sign-in page opens. */
  browser: LoginBrowser;
  /**
   * The tile gets Qutty's opener as `$BROWSER` (the CLI hands it the URL; its localhost callback
   * finishes the login).
   */
  opener: boolean;
  /**
   * The tile's output is watched for the sign-in link ({@linkcode authUrlIn}), which opens where
   * {@linkcode LoginPlan.browser} says: the CLI cannot be handed an opener there.
   */
  watch: boolean;
}

/**
 * Where a backend's sign-in page opens by default on `os`: a Qutty web tile for Claude Code, and
 * for Codex on Linux (where it reads `$BROWSER`); the system browser for Codex on macOS and
 * Windows (it opens that itself, with no way to stop it, and its localhost callback finishes the
 * login there: a web tile too would only be a second tab), and for Antigravity (Google only,
 * which refuses embedded web views).
 */
export function defaultLoginBrowser(
  agent: AgentKind | undefined,
  os: LoginOs,
): LoginBrowser {
  switch (agent ?? "claude") {
    case "antigravity":
    case "gemini":
    case "opencode":
    case "goose":
    case "acp":
      return "system";
    case "codex":
      return os === "linux" ? "tile" : "system";
    default:
      return "tile";
  }
}

/**
 * Whether a backend's login can open a Qutty web tile at all on `os` (Antigravity's never;
 * Codex's only on Linux): the card offers "Log in with system browser" only then.
 */
export function canLoginInTile(
  agent: AgentKind | undefined,
  os: LoginOs,
): boolean {
  return defaultLoginBrowser(agent, os) === "tile";
}

/**
 * Whether the backend's login CLI opens its sign-in page with `$BROWSER` on `os`: Claude Code
 * everywhere Qutty installs its opener (macOS and Linux; the Windows hub has no shell shims),
 * Codex on Linux only (the `webbrowser` crate), Antigravity never.
 */
function readsBrowserEnv(
  agent: AgentKind | undefined,
  os: LoginOs,
): boolean {
  switch (agent ?? "claude") {
    case "claude":
      return os !== "windows";
    case "codex":
      return os === "linux";
    default:
      return false;
  }
}

/**
 * The login card's plan for `agent` (`browser`: the user's pick, else the backend's default):
 * its CLI login with Qutty's opener where the CLI reads `$BROWSER`, else its output watched for
 * the link. `undefined`: the backend has no CLI login.
 */
export function loginPlan(
  agent: AgentKind | undefined,
  os: LoginOs,
  browser?: LoginBrowser,
): LoginPlan | undefined {
  const cmd = loginCommand(agent);
  if (!cmd) return undefined;
  const where = canLoginInTile(agent, os)
    ? browser ?? defaultLoginBrowser(agent, os)
    : "system";
  const opener = where === "tile" && readsBrowserEnv(agent, os);
  // The system browser: Claude Code and Codex open it themselves (with their localhost
  // callback); Antigravity only prints its link, which is opened for it.
  const watch = where === "tile"
    ? !opener
    : (agent ?? "claude") === "antigravity";
  return { ...cmd, browser: where, opener, watch };
}

/** A redirect to this machine (`http://localhost:<port>/…`, `127.0.0.1`, `[::1]`). */
function loopbackRedirect(url: URL): boolean {
  const raw = url.searchParams.get("redirect_uri");
  if (!raw) return false;
  try {
    const to = new URL(raw);
    return (to.protocol === "http:" || to.protocol === "https:") &&
      (to.hostname === "localhost" || to.hostname === "127.0.0.1" ||
        to.hostname === "[::1]");
  } catch {
    return false;
  }
}

/** Whether `url` is the sign-in link of `agent`'s login that Qutty may open for it. */
function isLoginUrl(agent: AgentKind | undefined, url: URL): boolean {
  // https, or plain http to this machine (a local sign-in page; the demo's).
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
    return false;
  }
  if ((agent ?? "claude") === "antigravity") {
    // Its out-of-band Google link (`accounts.google.com/o/oauth2/v2/auth?…`).
    return url.hostname === "accounts.google.com" &&
      url.pathname.startsWith("/o/oauth2/");
  }
  // Claude Code and Codex: only a link whose redirect comes back to this machine. Claude Code's
  // printed manual link (a code to paste) is never opened for it.
  return loopbackRedirect(url);
}

/** CSI / OSC escape sequences and the other C0 controls but line ends. */
const ESCAPES = new RegExp(
  [
    "\\x1b\\[[0-?]*[ -/]*[@-~]", // CSI
    "\\x1b\\][^\\x07\\x1b]*(?:\\x07|\\x1b\\\\)", // OSC (BEL or ST)
    "\\x1b[@-Z\\\\-_]", // other ESC sequences
    "[\\x00-\\x08\\x0b\\x0c\\x0e-\\x1f\\x7f]", // C0 controls but tab and line ends
  ].join("|"),
  "g",
);

/** A URL followed by whitespace (one cut off at the end of `text` is not complete yet). */
const URL_RE = /https?:\/\/[^\s"'<>`]+(?=\s)/g;

/** How much of a login tile's output is kept for {@linkcode authUrlIn} (its tail). */
export const LOGIN_OUTPUT_KEEP = 16_384;

/**
 * The fallback: the sign-in link `agent`'s login printed in `output` (its terminal output so far,
 * escapes and all), the first one complete; `undefined` when there is none yet. Only links that
 * finish the login without a code (a localhost redirect), or Antigravity's Google link.
 */
export function authUrlIn(
  output: string,
  agent: AgentKind | undefined,
): string | undefined {
  const text = output.replace(ESCAPES, "");
  for (const m of text.matchAll(URL_RE)) {
    let url: URL;
    try {
      url = new URL(m[0]);
    } catch {
      continue;
    }
    if (isLoginUrl(agent, url)) return m[0];
  }
  return undefined;
}

/**
 * The CLI's own "am I logged in" command, read by its exit status (0: logged in):
 * `claude auth status` (it exits 1 when not logged in), `codex login status` (likewise);
 * Antigravity has none (`undefined`).
 */
export function authStatusCommand(
  agent: AgentKind | undefined,
): { program: string; args: string[] } | undefined {
  switch (agent ?? "claude") {
    case "claude":
      return { program: "claude", args: ["auth", "status"] };
    case "codex":
      return { program: "codex", args: ["login", "status"] };
    default:
      return undefined;
  }
}

// ---- Asking again: the login card's state machine ---------------------------------------------

/** Why the card asks the CLI again. */
export type RecheckReason = "login" | "focus";

/** One tile's re-check bookkeeping. */
export interface RecheckState {
  /** A check is under way. */
  inFlight: boolean;
  /** When the last one started (ms). */
  lastAt?: number;
}

/** A focus or an app activation asks again at most this often per tile. */
export const RECHECK_GAP_MS = 5_000;

/**
 * Whether to ask the CLI again: only while the card shows; a finished login always does; a focus
 * (the tile, or the app coming back) not while a check runs, nor within
 * {@linkcode RECHECK_GAP_MS} of the last one. No timers: the caller asks on each event.
 */
export function shouldRecheck(
  state: RecheckState | undefined,
  reason: RecheckReason,
  card: boolean,
  now: number,
): boolean {
  if (!card) return false;
  if (reason === "login") return true;
  if (state?.inFlight) return false;
  return state?.lastAt === undefined || now - state.lastAt >= RECHECK_GAP_MS;
}

/**
 * What the card does with the answer: `status` is the CLI's (`true` logged in, `false` not,
 * `undefined` no way to ask). Logged in clears it, logged out keeps it; with no answer, a login
 * that exited 0 (Antigravity's "log in, then exit") clears it, a focus keeps it.
 */
export function recheckVerdict(
  status: boolean | undefined,
  reason: RecheckReason,
  loginOk: boolean,
): "clear" | "keep" {
  if (status !== undefined) return status ? "clear" : "keep";
  return reason === "login" && loginOk ? "clear" : "keep";
}
