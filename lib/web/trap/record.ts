/**
 * The web API trap's record (diagnostics only; docs/web-trap.md): what one engine's run of a
 * Google sign-in page wrote, and the pure helpers that keep it free of secrets. A run never types,
 * never submits, and never stores a cookie, a credential, a token or a challenge: header values
 * outside {@linkcode HEADER_VALUES} are reduced to their length, and URL parameters outside
 * {@linkcode PARAM_VALUES} too.
 *
 * Client-safe and pure: the self-test (desktop/webtrap-selftest.ts), the Chrome baseline
 * (scripts/web-trap-chrome.ts) and the report (scripts/web-trap-report.ts) share it.
 *
 * @module
 */

/** The public OAuth client the runs load: Google's OAuth 2.0 Playground, its account chooser. */
export const TRAP_URL = "https://accounts.google.com/o/oauth2/v2/auth?" +
  new URLSearchParams({
    redirect_uri: "https://developers.google.com/oauthplayground",
    prompt: "consent",
    response_type: "code",
    client_id: "407408718192.apps.googleusercontent.com",
    scope: "https://www.googleapis.com/auth/userinfo.email",
    access_type: "offline",
  });

/** The id of the opener page's log element ({@linkcode openerPageHtml}). */
export const OPENER_LOG_ID = "trap-log";

/**
 * The opener of a `popup` run, as a page script: a "Sign in with Google" button whose
 * `window.__trapOpen()` calls `window.open(target, "trap-signin", "popup,width=500,height=640")`,
 * as Google Identity Services and gapi.auth2 do in popup mode. Its log (JSON in `#trap-log`, which
 * it creates when the page has none; read from any world) says what `window.open` returned, when
 * the popup closed, and every `message` it got: origin, type, size and top-level keys, never the
 * data (an auth response carries tokens). Installing it twice keeps the first.
 */
export function openerScript(target: string): string {
  return `(() => {
if (window.__trapOpen) return;
const TARGET = ${JSON.stringify(target)};
const log = { opened: null, messages: [], closedAfterMs: null, page: location.href };
let pre = document.getElementById(${JSON.stringify(OPENER_LOG_ID)});
if (!pre) {
  pre = document.createElement("pre");
  pre.id = ${JSON.stringify(OPENER_LOG_ID)};
  (document.body || document.documentElement).append(pre);
}
const write = () => { pre.textContent = JSON.stringify(log); };
addEventListener("message", (e) => {
  let size = -1;
  try { size = JSON.stringify(e.data).length; } catch (_) {}
  log.messages.push({
    origin: e.origin,
    type: typeof e.data,
    size,
    keys: e.data && typeof e.data === "object" ? Object.keys(e.data).slice(0, 10) : undefined,
  });
  write();
});
window.__trapOpen = () => {
  const t0 = Date.now();
  let w = null;
  try {
    w = window.open(TARGET, "trap-signin", "popup,width=500,height=640");
    log.opened = w ? "a window" : "null";
  } catch (e) {
    log.opened = "threw " + e.name + ": " + e.message;
  }
  if (w) {
    const timer = setInterval(() => {
      let closed;
      try { closed = w.closed; } catch (e) { closed = "error " + e.name; }
      if (closed === true) { log.closedAfterMs = Date.now() - t0; clearInterval(timer); write(); }
    }, 250);
  }
  write();
  return log.opened;
};
const go = document.getElementById("go");
if (go) go.addEventListener("click", () => window.__trapOpen());
write();
})();`;
}

/** The local page of a `popup` run: a button and {@linkcode openerScript}. */
export function openerPageHtml(target: string): string {
  return `<!doctype html><meta charset="utf-8"><title>trap opener</title>
<button id="go">Sign in with Google</button><pre id="${OPENER_LOG_ID}">{}</pre>
<script>${openerScript(target)}</script>`;
}

/** How long a run waits for the page to settle (ms). */
export const SETTLE_MS = 10_000;

/** One API the page touched (first occurrence, then counted). */
export interface Probe {
  /** `Navigator.userAgent`, `PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable`… */
  api: string;
  /** `get` (a getter), `call` (a method), `has` / `keys` / `desc` (an `in`-like check), `toString`. */
  kind: string;
  /** `typeof` the result (`promise` for a promise; its outcome is `settled`). */
  type: string;
  /** The result was `undefined`. */
  missing: boolean;
  /** It threw: the error's name and message. */
  threw?: string;
  /** A coarse value: a short string, a number, a boolean, a constructor name, an argument. */
  value?: unknown;
  /** A promise's outcome: `fulfilled: <coarse value>` or `rejected: <name>: <message>`. */
  settled?: string;
  /** How often it was touched. */
  count: number;
  /** The frame's origin. */
  frame: string;
  /** The calling script (origin + path, no query), when the stack names one. */
  caller?: string;
}

/** One request the engine sent (CDP engines), its headers reduced. */
export interface TrapRequest {
  url: string;
  method: string;
  /** `Document`, `Script`, `XHR`, `Fetch`… */
  type: string;
  /** The response status, or the failure (`net::ERR_…`). */
  status?: number | string;
  /** Header name → value (allowed names) or `<n chars>`. */
  headers: Record<string, string>;
  /** Where a redirect went. */
  redirectedTo?: string;
}

/** What the page showed at the end. */
export interface PageVerdict {
  /** `blocked` (disallowed_useragent / "not secure" / rejected), `signin`, `challenge`, `error`, `unknown`. */
  verdict: "blocked" | "signin" | "challenge" | "error" | "unknown";
  /** The texts or URL parts that decided it. */
  signals: string[];
  /** The final URL, sanitized. */
  url: string;
  title: string;
  /** The first headings and short texts of the page. */
  headings: string[];
}

/** One engine's run. */
export interface TrapRun {
  /** `chrome-headless`, `chrome-headful`, `webview2`, `wkwebview`, `webkitgtk`. */
  engine: string;
  /**
   * How probes were caught: `cdp` (document start, every frame), `late-trap` (installed in the
   * page's world as soon as each document allowed it, so what ran before is missing) or `snapshot`
   * (the surface after load only).
   */
  mode: "cdp" | "snapshot" | "late-trap";
  startedAt: string;
  url: string;
  os: string;
  /** The user agent the view sent (its request to the local page, else the page's `navigator`). */
  userAgent: string;
  /**
   * Qutty's views: the engine's own user agent, before the web tile's (on macOS WKWebView the
   * Safari tokens are appended, lib/web/user-agent.ts). Unset for Chrome.
   */
  engineUserAgent?: string;
  /** Request headers to a local page (every engine) and to Google (CDP engines). */
  localHeaders?: Record<string, string>;
  probes: Probe[];
  requests: TrapRequest[];
  /** Static values of every API the trap covers (the surface script), per world. */
  surface: Record<string, unknown>;
  page?: PageVerdict;
  /**
   * How the sign-in was reached: `direct` (loaded in the view) or `popup` (a local page's
   * `window.open`, as "Sign in with Google" buttons in popup mode do).
   */
  entry?: "direct" | "popup";
  /** For `popup`: what `window.open` returned, the opener page's log and what followed. */
  popupFlow?: Record<string, unknown>;
  /** The web view's `allowPopups` mode (Qutty's web tiles use `deny`); unset for Chrome. */
  popups?: string;
  /** The view's `new-window` events: what a popup asked for while nothing opened in the view. */
  newWindows?: string[];
  /** What went wrong in the harness itself. */
  notes: string[];
}

/** Request headers whose values are kept; the rest keep only their length. */
const HEADER_VALUES = new Set([
  "user-agent",
  "accept",
  "accept-language",
  "accept-encoding",
  "upgrade-insecure-requests",
  "sec-fetch-site",
  "sec-fetch-mode",
  "sec-fetch-dest",
  "sec-fetch-user",
  "sec-fetch-storage-access",
  "sec-ch-ua",
  "sec-ch-ua-mobile",
  "sec-ch-ua-platform",
  "sec-ch-ua-platform-version",
  "sec-ch-ua-full-version",
  "sec-ch-ua-full-version-list",
  "sec-ch-ua-arch",
  "sec-ch-ua-bitness",
  "sec-ch-ua-model",
  "sec-ch-ua-wow64",
  "sec-ch-ua-form-factors",
  "sec-ch-prefers-color-scheme",
  "priority",
  "dnt",
  "sec-gpc",
  "origin",
  "referer",
  "content-type",
  "x-same-domain",
  "x-requested-with",
]);

/** Headers never kept in any form beyond their presence. */
const SECRET_HEADERS =
  /^(cookie|authorization|proxy-authorization|x-goog-.*auth.*)$/i;

/** URL parameters whose values are kept (Google's flow and error flags); the rest keep a length. */
const PARAM_VALUES = new Set([
  "authError",
  "flowName",
  "flowEntry",
  "ddm",
  "hl",
  "response_type",
  "prompt",
  "access_type",
  "client_id",
  "redirect_uri",
  "scope",
  "service",
  "o2v",
  "theme",
  "checkConnection",
  "checkedDomains",
  "pstMsg",
  "app_domain",
  "passive",
  "rip",
  "rejected",
  "error",
  "error_code",
  "errorCode",
  "errorMessage",
  "rpc",
  "rt",
  "bl",
  "f.sid",
  "_reqid",
  "soc-app",
  "soc-platform",
  "soc-device",
]);

/** URL parameters that hold a URL of their own. */
const NESTED_URLS = new Set(["continue", "followup", "return_to", "next"]);

/** `headers` with secrets dropped to their presence and other unlisted values to a length. */
export function sanitizeHeaders(
  headers: Record<string, string>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [raw, value] of Object.entries(headers)) {
    const name = raw.toLowerCase();
    if (name.startsWith(":")) continue;
    if (SECRET_HEADERS.test(name)) out[name] = "<present>";
    else if (HEADER_VALUES.has(name)) out[name] = String(value).slice(0, 400);
    else out[name] = `<${String(value).length} chars>`;
  }
  return out;
}

/** `url` with parameter values outside the flow / error flags reduced to their length. */
export function sanitizeUrl(url: string, depth = 0): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return url.slice(0, 200);
  }
  if (u.protocol === "data:" || u.protocol === "blob:") {
    return `${u.protocol}<${url.length} chars>`;
  }
  const params = [...u.searchParams].map(([k, v]) => {
    // A URL inside a parameter (`continue`, `followup`) is sanitized the same way.
    if (NESTED_URLS.has(k) && depth < 2) {
      return `${k}=[${sanitizeUrl(v, depth + 1)}]`;
    }
    return `${k}=${PARAM_VALUES.has(k) ? v.slice(0, 300) : `<${v.length}>`}`;
  });
  const hash = u.hash ? `#<${u.hash.length - 1}>` : "";
  return `${u.origin}${u.pathname}${
    params.length ? `?${params.join("&")}` : ""
  }${hash}`;
}

/** What the page script for the verdict reads (see {@linkcode pageStateScript}). */
export interface PageState {
  url: string;
  title: string;
  text: string;
  headings: string[];
  identifierField: boolean;
  passwordField: boolean;
  errorCodes: string[];
}

/**
 * A script (a classic script whose completion value is the JSON of a {@linkcode PageState}) that
 * reads the page as it is: its URL, title, visible text and Google's error markers. It reads only
 * the DOM, so it runs in the page's world or an isolated one alike.
 */
export function pageStateScript(): string {
  return `(() => {
  const q = (s) => Array.from(document.querySelectorAll(s));
  const text = document.body ? String(document.body.innerText || "") : "";
  const headings = q("h1, h2, [role=heading]").map((e) => String(e.textContent || "").trim())
    .filter(Boolean).slice(0, 8).map((s) => s.slice(0, 160));
  const errorCodes = q("[data-error-code], [data-errorcode], [jsname][data-error], [data-challengetype], [data-challengeid]")
    .slice(0, 20).map((e) => Array.from(e.attributes).filter((a) => /error|challenge/i.test(a.name))
    .map((a) => a.name + "=" + String(a.value).slice(0, 80)).join(" "));
  return JSON.stringify({
    url: location.href,
    title: document.title,
    text: text.slice(0, 3000),
    headings,
    identifierField: !!document.querySelector("input[type=email], #identifierId, input[name=identifier]"),
    passwordField: !!document.querySelector("input[type=password]"),
    errorCodes,
  });
})()`;
}

/** The texts that mean Google refused the engine. */
const BLOCKED = [
  /disallowed_useragent/i,
  /This browser or app may not be secure/i,
  /Couldn.t sign you in/i,
  /Access blocked/i,
  /\/signin\/rejected/i,
  /\/signin\/oauth\/error/i,
];
const CHALLENGE = [
  /unusual traffic/i,
  /verify it.s you/i,
  /captcha/i,
  /\/sorry\//i,
  /\/challenge\//i,
];
const ERROR = [/Something went wrong/i, /Bluetooth/i, /Error 4\d\d/i];

/** Classify what the page showed at the end of a run. */
export function classifyPage(state: PageState): PageVerdict {
  const signals: string[] = [];
  const hay = `${state.url}\n${state.title}\n${state.text}`;
  const hit = (list: RegExp[]) =>
    list.filter((r) => r.test(hay)).map((r) => r.source);
  const blocked = hit(BLOCKED);
  const challenge = hit(CHALLENGE);
  const error = hit(ERROR);
  signals.push(...blocked, ...challenge, ...error);
  if (state.errorCodes.length) signals.push(...state.errorCodes);
  let verdict: PageVerdict["verdict"] = "unknown";
  if (blocked.length) verdict = "blocked";
  else if (challenge.length) verdict = "challenge";
  else if (error.length) verdict = "error";
  else if (state.identifierField || state.passwordField) {
    verdict = "signin";
    signals.push(
      state.identifierField ? "identifier field" : "password field",
    );
  }
  return {
    verdict,
    signals,
    url: sanitizeUrl(state.url),
    title: state.title.slice(0, 200),
    headings: state.headings,
  };
}
