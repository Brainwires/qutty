/**
 * The web API trap's surface script (diagnostics only; docs/web-trap.md): after the page settled,
 * the values every engine gives for the APIs the trap covers, WebAuthn first. Where the trap can't
 * run at document start (WKWebView and WebKitGTK: Denext 4.25 has no init-script option, and its
 * `evaluate` runs in an isolated world), this is what is recorded for them, so the report compares
 * the values Chrome's page probed with what each engine would have answered.
 *
 * In an isolated world (`view.evaluate`) the script also tries the page's own world, by a
 * `<script>` element carrying the page's CSP nonce, because the page world is where the runtime's
 * shims and bridges live (`window.webkit.messageHandlers.__laufeyWebViewConsole`, the console and
 * clipboard wrappers). Whether that worked is part of the result (`main`).
 *
 * Active WebAuthn probes (`active: true`) call `navigator.credentials.get` twice with an empty
 * credential list and a random challenge, conditional and modal, each aborted after a few seconds,
 * and record how they end (the error's name and message and how long it took). They never complete
 * a ceremony: there is nothing to sign with, and no credential is ever entered.
 *
 * @module
 */

/** Options of {@linkcode surface}. */
interface SurfaceOptions {
  /** Run the active WebAuthn probes. */
  active: boolean;
  /** Also run in the page's world (from an isolated world): this script's own source. */
  source?: string;
  /** In the page's world: the event type to hand the result back with. */
  report?: string;
  /** A global of the evaluating world that holds the result as it grows (read on a timeout). */
  partial?: string;
}

/** The surface, run in the page as `(${surface})(options)`: self-contained. */
async function surface(opts: SurfaceOptions): Promise<Record<string, unknown>> {
  // deno-lint-ignore no-explicit-any
  type Any = any;
  const W = globalThis as Any;
  const out: Record<string, Any> = {};
  if (opts.partial) W[opts.partial] = out;
  const nativeText = Function.prototype.toString;
  const short = (v: Any): Any => {
    if (v === null || v === undefined) return v;
    const t = typeof v;
    if (t === "boolean" || t === "number") return v;
    if (t === "string") return v.slice(0, 300);
    if (t === "function") {
      let native = false;
      try {
        native = nativeText.call(v).includes("[native code]");
      } catch { /* not a function to toString */ }
      return `function ${v.name}${native ? "" : " (not native)"}`;
    }
    if (Array.isArray(v)) {
      return v.length <= 12 && v.every((x) => typeof x !== "object")
        ? v
        : `Array(${v.length})`;
    }
    try {
      const proto = Object.getPrototypeOf(v);
      if (proto === Object.prototype || proto === null) {
        const o: Record<string, Any> = {};
        for (const k of Object.keys(v).slice(0, 30)) {
          const x = v[k];
          o[k] = typeof x === "object" && x !== null ? `[object]` : short(x);
        }
        return o;
      }
      return `[${proto?.constructor?.name ?? "object"}]`;
    } catch {
      return "[object]";
    }
  };
  const take = (name: string, f: () => Any) => {
    try {
      const v = f();
      out[name] = v === undefined ? { missing: true } : { value: short(v) };
    } catch (e: Any) {
      out[name] = { threw: `${e?.name}: ${String(e?.message).slice(0, 200)}` };
    }
  };
  const settle = async (name: string, f: () => Any, ms = 4000) => {
    const t0 = Date.now();
    try {
      const v = await Promise.race([
        Promise.resolve(f()),
        new Promise((_, rej) =>
          setTimeout(() => rej(new Error("no answer (harness timeout)")), ms)
        ),
      ]);
      out[name] = v === undefined
        ? { missing: true, ms: Date.now() - t0 }
        : { value: short(v), ms: Date.now() - t0 };
    } catch (e: Any) {
      out[name] = {
        threw: `${e?.name}: ${String(e?.message).slice(0, 300)}`,
        ms: Date.now() - t0,
      };
    }
  };
  const isNative = (f: () => Any) => () => {
    const fn = f();
    return typeof fn === "function"
      ? nativeText.call(fn).includes("[native code]")
      : undefined;
  };

  out.world = { value: opts.report ? "page (injected)" : "as evaluated" };
  const N = W.navigator;
  const PKC = W.PublicKeyCredential;

  // -- WebAuthn. -------------------------------------------------------------------------------
  take("PublicKeyCredential", () => PKC);
  take("navigator.credentials", () => N.credentials);
  take("CredentialsContainer.get native", isNative(() => N.credentials?.get));
  await settle(
    "PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()",
    () => PKC?.isUserVerifyingPlatformAuthenticatorAvailable?.(),
  );
  await settle(
    "PublicKeyCredential.isConditionalMediationAvailable()",
    () => PKC?.isConditionalMediationAvailable?.(),
  );
  await settle(
    "PublicKeyCredential.getClientCapabilities()",
    () => PKC?.getClientCapabilities?.(),
  );
  take(
    "PublicKeyCredential.parseRequestOptionsFromJSON",
    () => PKC?.parseRequestOptionsFromJSON,
  );
  take("window.isSecureContext", () => W.isSecureContext);
  take("document.hasFocus()", () => W.document.hasFocus());

  // -- The user agent and its hints. -----------------------------------------------------------
  take("navigator.userAgent", () => N.userAgent);
  take("navigator.appVersion", () => N.appVersion);
  take("navigator.platform", () => N.platform);
  take("navigator.vendor", () => N.vendor);
  take("navigator.product", () => N.product);
  take("navigator.productSub", () => N.productSub);
  take("navigator.userAgentData", () => N.userAgentData);
  take(
    "navigator.userAgentData.brands",
    () => N.userAgentData?.brands?.map((b: Any) => `${b.brand} ${b.version}`),
  );
  take("navigator.userAgentData.mobile", () => N.userAgentData?.mobile);
  take("navigator.userAgentData.platform", () => N.userAgentData?.platform);
  await settle("navigator.userAgentData.getHighEntropyValues()", async () => {
    const v = await N.userAgentData?.getHighEntropyValues?.([
      "platformVersion",
      "fullVersionList",
      "architecture",
      "bitness",
      "model",
      "wow64",
      "formFactors",
    ]);
    return v && {
      ...v,
      fullVersionList: v.fullVersionList?.map((b: Any) =>
        `${b.brand} ${b.version}`
      ).join(", "),
      brands: undefined,
      formFactors: v.formFactors?.join(","),
    };
  });
  for (
    const k of [
      "webdriver",
      "languages",
      "language",
      "hardwareConcurrency",
      "deviceMemory",
      "maxTouchPoints",
      "cookieEnabled",
      "doNotTrack",
      "pdfViewerEnabled",
      "onLine",
      "globalPrivacyControl",
    ]
  ) take(`navigator.${k}`, () => N[k]);
  take("navigator.plugins.length", () => N.plugins?.length);
  take(
    "navigator.plugins",
    () => N.plugins && Array.from(N.plugins, (p: Any) => p.name),
  );
  take("navigator.mimeTypes.length", () => N.mimeTypes?.length);
  for (
    const k of [
      "permissions",
      "mediaDevices",
      "serviceWorker",
      "storage",
      "storageBuckets",
      "locks",
      "clipboard",
      "connection",
      "keyboard",
      "hid",
      "usb",
      "serial",
      "bluetooth",
      "xr",
      "gpu",
      "wakeLock",
      "managed",
      "login",
      "identity",
    ]
  ) take(`navigator.${k}`, () => N[k]);
  take("navigator.connection.effectiveType", () => N.connection?.effectiveType);
  take("navigator.connection.rtt", () => N.connection?.rtt);

  // -- Permissions and notifications. ----------------------------------------------------------
  take("Notification.permission", () => W.Notification?.permission);
  for (
    const name of [
      "notifications",
      "geolocation",
      "camera",
      "microphone",
      "clipboard-read",
      "storage-access",
      "top-level-storage-access",
      "identity-credentials-get",
      "publickey-credentials-get",
    ]
  ) {
    await settle(
      `permissions.query(${name})`,
      async () =>
        (await N.permissions?.query?.(
          name === "top-level-storage-access"
            ? { name, requestedOrigin: W.location.origin }
            : { name },
        ))?.state,
      2000,
    );
  }

  // -- Storage and partitioning. ---------------------------------------------------------------
  take("window.indexedDB", () => W.indexedDB);
  take("window.caches", () => W.caches);
  take("window.localStorage", () => W.localStorage);
  take("window.sessionStorage", () => W.sessionStorage);
  await settle(
    "document.hasStorageAccess()",
    () => W.document.hasStorageAccess?.(),
  );
  take("document.requestStorageAccess", () => W.document.requestStorageAccess);
  await settle(
    "document.hasUnpartitionedCookieAccess()",
    () => W.document.hasUnpartitionedCookieAccess?.(),
  );
  await settle(
    "navigator.storage.estimate().quota",
    async () => (await N.storage?.estimate?.())?.quota,
  );
  await settle("navigator.storage.persisted()", () => N.storage?.persisted?.());
  take("window.crossOriginIsolated", () => W.crossOriginIsolated);
  take("window.top === window", () => W.top === W);
  take("window.opener", () => W.opener);

  // -- Screen, window, media queries. ----------------------------------------------------------
  for (
    const k of [
      "width",
      "height",
      "availWidth",
      "availHeight",
      "availLeft",
      "availTop",
      "colorDepth",
      "pixelDepth",
      "isExtended",
    ]
  ) take(`screen.${k}`, () => W.screen?.[k]);
  take("screen.orientation.type", () => W.screen?.orientation?.type);
  for (
    const k of [
      "devicePixelRatio",
      "innerWidth",
      "innerHeight",
      "outerWidth",
      "outerHeight",
      "screenX",
      "screenY",
    ]
  ) take(`window.${k}`, () => W[k]);
  for (
    const q of [
      "(prefers-color-scheme: dark)",
      "(prefers-reduced-motion: reduce)",
      "(pointer: fine)",
      "(hover: hover)",
      "(display-mode: browser)",
      "(display-mode: standalone)",
      "(any-pointer: coarse)",
      "(forced-colors: active)",
    ]
  ) take(`matchMedia${q}`, () => W.matchMedia?.(q)?.matches);

  // -- Intl. -----------------------------------------------------------------------------------
  take("Intl.DateTimeFormat().resolvedOptions()", () => {
    const o = new Intl.DateTimeFormat().resolvedOptions();
    return {
      locale: o.locale,
      timeZone: o.timeZone,
      calendar: o.calendar,
      numberingSystem: o.numberingSystem,
    };
  });
  take(
    "Intl.NumberFormat().resolvedOptions().locale",
    () => new Intl.NumberFormat().resolvedOptions().locale,
  );
  take("Date.getTimezoneOffset", () => new Date().getTimezoneOffset());

  // -- Graphics and audio. ---------------------------------------------------------------------
  take("WebGL UNMASKED_VENDOR/RENDERER", () => {
    const gl = W.document.createElement("canvas").getContext("webgl");
    if (!gl) return null;
    const ext = gl.getExtension("WEBGL_debug_renderer_info");
    return {
      vendor: gl.getParameter(0x1f00),
      renderer: gl.getParameter(0x1f01),
      unmaskedVendor: ext ? gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) : null,
      unmaskedRenderer: ext
        ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)
        : null,
      extensions: gl.getSupportedExtensions()?.length,
    };
  });
  take(
    "canvas 2d",
    () => !!W.document.createElement("canvas").getContext("2d"),
  );
  take("AudioContext", () => W.AudioContext);
  take("OfflineAudioContext", () => W.OfflineAudioContext);
  take("speechSynthesis", () => W.speechSynthesis);

  // -- window.chrome, bridges and injected globals. --------------------------------------------
  take("window.chrome", () => W.chrome);
  take("window.chrome keys", () => W.chrome && Object.keys(W.chrome));
  for (const k of ["app", "runtime", "csi", "loadTimes", "webview"]) {
    take(`chrome.${k}`, () => W.chrome?.[k]);
  }
  take("chrome.webview.postMessage", () => W.chrome?.webview?.postMessage);
  take("chrome.webview.hostObjects", () => W.chrome?.webview?.hostObjects);
  take("window.external", () => W.external);
  take("window.external.toString()", () => String(W.external));
  take("window.webkit", () => W.webkit);
  take("window.webkit.messageHandlers", () => W.webkit?.messageHandlers);
  for (const h of ["__laufeyWebViewConsole", "__laufeyWebViewContextMenu"]) {
    take(`webkit.messageHandlers.${h}`, () => W.webkit?.messageHandlers?.[h]);
  }
  take("console.log native", isNative(() => W.console.log));
  take("console.error native", isNative(() => W.console.error));
  take(
    "Clipboard.readText native",
    isNative(() => W.Clipboard?.prototype.readText),
  );
  take(
    "Clipboard.writeText native",
    isNative(() => W.Clipboard?.prototype.writeText),
  );
  take(
    "Document.execCommand native",
    isNative(() => W.Document?.prototype.execCommand),
  );
  take(
    "Function.prototype.toString native",
    isNative(() => Function.prototype.toString),
  );
  take(
    "unusual window globals",
    () =>
      Object.getOwnPropertyNames(W).filter((k) =>
        /laufey|qutty|denext|webkit|^cdc_|^\$cdc|__|webview|domAutomation|callPhantom|_selenium|__nightmare|Deno|electron|tauri|ipc/i
          .test(k)
      ),
  );

  // -- The page's world, from an isolated one. --------------------------------------------------
  if (opts.source && !opts.report) {
    const report = `surface-${Math.random().toString(36).slice(2)}`;
    const main = new Promise<Any>((resolve) => {
      W.document.addEventListener(report, (e: Any) => resolve(e.detail), {
        once: true,
      });
      setTimeout(() => resolve(null), 10_000);
    });
    let injected = "not tried";
    try {
      const s = W.document.createElement("script");
      const nonced = W.document.querySelector("script[nonce]");
      const nonce = nonced?.nonce || nonced?.getAttribute("nonce") || "";
      if (nonce) s.nonce = nonce;
      const code = `(${opts.source})(${
        JSON.stringify({ active: false, report })
      }).then((r) => document.dispatchEvent(new CustomEvent(${
        JSON.stringify(report)
      }, { detail: JSON.stringify(r) })));`;
      // Under Trusted Types (Google's pages) a script's text must come from a policy; the
      // page's CSP may refuse a policy of this name, which the record then says.
      let text: Any = code;
      if (W.trustedTypes?.createPolicy) {
        try {
          text = W.trustedTypes.createPolicy(
            `qutty-trap-${Math.random().toString(36).slice(2)}`,
            { createScript: (x: string) => x },
          ).createScript(code);
        } catch (e: Any) {
          injected = `no Trusted Types policy: ${e?.name}: ${e?.message}; `;
        }
      }
      s.textContent = text;
      (W.document.head ?? W.document.documentElement).append(s);
      s.remove();
      injected = (injected === "not tried" ? "" : injected) +
        (nonce ? "with the page's nonce" : "without a nonce");
    } catch (e: Any) {
      injected = `${
        injected === "not tried" ? "" : injected
      }failed: ${e?.name}: ${e?.message}`;
    }
    const detail = await main;
    out["main.injection"] = { value: injected };
    out.main = detail
      ? { value: JSON.parse(String(detail)) }
      : { missing: true, note: "no answer: the page's CSP refused it?" };
  }
  if (opts.active && PKC && N.credentials?.get) {
    const host = String(W.location.hostname);
    const rpId = host.endsWith("google.com") ? "google.com" : host;
    const challenge = crypto.getRandomValues(new Uint8Array(32));
    const ask = (mediation: string | undefined, ms: number) => () => {
      const ctl = new AbortController();
      setTimeout(() => ctl.abort(), ms);
      return N.credentials.get({
        ...(mediation ? { mediation } : {}),
        signal: ctl.signal,
        publicKey: {
          challenge,
          rpId,
          allowCredentials: [],
          userVerification: "preferred",
          timeout: ms,
        },
      });
    };
    out["active.rpId"] = { value: rpId };
    await settle(
      "active: credentials.get (conditional, aborted after 3 s)",
      ask("conditional", 3000),
      6000,
    );
    await settle(
      "active: credentials.get (modal, empty allowCredentials, aborted after 3 s)",
      ask(undefined, 3000),
      6000,
    );
  }
  return out;
}

/**
 * The surface as one expression whose promise answers its JSON (CDP's `awaitPromise`, or a
 * Denext `evaluate` where the isolated world may eval). `pageWorld`: from an isolated world, also
 * run it in the page's world.
 */
export function surfaceAwaitScript(active: boolean, pageWorld = false): string {
  const src = surface.toString();
  return `(${src})(${
    JSON.stringify({ active, ...(pageWorld ? { source: src } : {}) })
  }).then((r) => JSON.stringify(r))`;
}

/**
 * The popup probe, on its own because in a `same-view` web view the popup replaces the page: a
 * `window.open` without a user gesture, then (if a window came back) whether it is open, whether
 * its `opener` is this window, its URL and whether a `postMessage` reaches it.
 */
async function popupProbe(): Promise<Record<string, unknown>> {
  // deno-lint-ignore no-explicit-any
  type Any = any;
  const W = globalThis as Any;
  const t0 = Date.now();
  let w: Any;
  try {
    w = W.open(
      `${W.location.origin}/robots.txt?qutty-trap`,
      "_blank",
      "popup,width=420,height=420",
    );
  } catch (e: Any) {
    return { threw: `${e?.name}: ${e?.message}` };
  }
  if (!w) return { value: "null (nothing opened)", ms: Date.now() - t0 };
  const res: Record<string, Any> = { returned: "a window" };
  await new Promise((r) => setTimeout(r, 2500));
  for (
    const [k, f] of [
      ["closed", () => w.closed],
      ["openerIsThisWindow", () => w.opener === W],
      ["url", () => String(w.location.href).slice(0, 120)],
    ] as [string, () => Any][]
  ) {
    try {
      res[k] = f();
    } catch (e: Any) {
      res[k] = `${e?.name}: ${String(e?.message).slice(0, 80)}`;
    }
  }
  try {
    res.postMessage = await new Promise((r) => {
      w.addEventListener("message", (e: Any) => r(String(e.data)));
      setTimeout(() => r("no message"), 1500);
      w.postMessage("qutty-trap-ping", "*");
    });
  } catch (e: Any) {
    res.postMessage = `${e?.name}: ${String(e?.message).slice(0, 80)}`;
  }
  try {
    w.close();
  } catch { /* gone */ }
  return { value: res, ms: Date.now() - t0 };
}

/** {@linkcode popupProbe} as an expression whose promise answers its JSON. */
export function popupScript(): string {
  return `(${popupProbe.toString()})().then((r) => JSON.stringify(r))`;
}

/**
 * The surface for an engine whose `evaluate` may not await a promise: starts it, keeping the
 * result in the evaluating world's global `key` (an isolated world's: the page never sees it), and
 * answers `0`. {@linkcode surfaceReadScript} reads it later.
 */
export function surfaceStartScript(key: string, active: boolean): string {
  const src = surface.toString();
  const k = JSON.stringify(key);
  return `globalThis[${k}] = null; (${src})(${
    JSON.stringify({ active, source: src, partial: `${key}:partial` })
  }).then((r) => { globalThis[${k}] = JSON.stringify(r); },
  (e) => { globalThis[${k}] = JSON.stringify({ error: String(e) }); }); 0`;
}

/**
 * What {@linkcode surfaceStartScript} has so far, as JSON `{ done, data }`: the result once it
 * ended, else what it recorded until now.
 */
export function surfaceReadScript(key: string): string {
  const k = JSON.stringify(key);
  const p = JSON.stringify(`${key}:partial`);
  return `globalThis[${k}] ? JSON.stringify({ done: true, data: JSON.parse(globalThis[${k}]) })
  : JSON.stringify({ done: false, data: globalThis[${p}] ?? null })`;
}
