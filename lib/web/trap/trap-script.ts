/**
 * The web API trap's page script (diagnostics only; docs/web-trap.md): installed at document start,
 * before any page script, in every frame (CDP's `Page.addScriptToEvaluateOnNewDocument`), it wraps
 * the APIs a sign-in page may probe and records each touch as a {@linkcode Probe}
 * (lib/web/trap/record.ts). It never changes what an API answers: every wrapper calls the original
 * with the same `this` and arguments and returns its result (or rethrows its error).
 *
 * Staying invisible:
 *
 * - wrappers keep the original's `name`, `length`, property attributes and non-constructibility
 *   (object-literal methods and getters), and `Function.prototype.toString` answers the
 *   original's text for them (and for itself), so `fn.toString().includes("[native code]")`
 *   checks still pass;
 * - nothing new is reachable from the page: the log lives in a closure, and the harness reads it
 *   by dispatching a `CustomEvent` with a secret type on `document`, answered with another one
 *   whose `detail` is the JSON (no globals, no console calls, no `Runtime.enable`);
 * - what it cannot trap without becoming a tell (`'x' in navigator`, plain reads of `window.chrome`
 *   or `window.PublicKeyCredential`, which are data properties) it leaves alone; the surface
 *   script (lib/web/trap/surface.ts) records their values.
 *
 * Its stack frames still show in a page's `new Error().stack` (as `<anonymous>` lines): a page that
 * inspects its own stacks could see it.
 *
 * @module
 */

/** Options of {@linkcode installTrap}. */
interface TrapOptions {
  /** The secret event type the harness reads the log with. */
  secret: string;
  /** The most distinct probes a frame records. */
  max: number;
}

/**
 * The trap itself, run in the page as `(${installTrap})(options)`. Self-contained: it may use
 * nothing outside its body.
 */
function installTrap(opts: TrapOptions): void {
  // deno-lint-ignore no-explicit-any
  type Any = any;
  const W = globalThis as Any;
  if (!W.document) return;
  const R = Reflect;
  const O = Object;
  const getDesc = O.getOwnPropertyDescriptor;
  const define = O.defineProperty;
  const JSONs = JSON.stringify;
  const nativeToString = Function.prototype.toString;
  const originals = new WeakMap<object, Any>();
  const probes = new Map<string, Any>();
  let frame = "";
  try {
    frame = W.location.origin;
  } catch {
    frame = "?";
  }

  const callerOf = (): string | undefined => {
    let stack = "";
    try {
      stack = String(new Error().stack);
    } catch {
      return undefined;
    }
    for (const line of stack.split("\n").slice(2)) {
      const m = /(https?:\/\/[^\s?#:)]+(?::\d+)?[^\s?#:)]*)/.exec(line);
      if (m) return m[1].slice(0, 200);
    }
    return undefined;
  };
  const coarse = (v: Any): Any => {
    if (v === null || v === undefined) return v;
    const t = typeof v;
    if (t === "boolean" || t === "number") return v;
    if (t === "string") return v.slice(0, 200);
    if (t === "function") return `function ${v.name}`;
    if (Array.isArray(v)) return `Array(${v.length})`;
    try {
      const name = O.getPrototypeOf(v)?.constructor?.name;
      if (name === "MediaQueryList") return `matches=${v.matches}`;
      if (name === "PermissionStatus") return `state=${v.state}`;
      return name ? `[${name}]` : "[object]";
    } catch {
      return "[object]";
    }
  };
  const errText = (e: Any) => {
    try {
      return `${e?.name ?? "Error"}: ${String(e?.message ?? e).slice(0, 200)}`;
    } catch {
      return "Error";
    }
  };
  const record = (
    api: string,
    kind: string,
    result: { value?: Any; threw?: Any; arg?: Any },
  ): Any => {
    const key = `${kind} ${api}${
      result.arg !== undefined ? ` ${JSONs(result.arg)}` : ""
    }`;
    const seen = probes.get(key);
    if (seen) {
      seen.count++;
      return seen;
    }
    if (probes.size >= opts.max) return undefined;
    const v = result.value;
    const isPromise = !!v && typeof v.then === "function" &&
      O.prototype.toString.call(v) === "[object Promise]";
    const p: Any = {
      api,
      kind,
      type: "threw" in result
        ? "threw"
        : isPromise
        ? "promise"
        : v === null
        ? "null"
        : typeof v,
      missing: !("threw" in result) && v === undefined,
      count: 1,
      frame,
    };
    if ("threw" in result) p.threw = errText(result.threw);
    else if (!isPromise) p.value = coarse(v);
    if (result.arg !== undefined) p.arg = result.arg;
    const caller = callerOf();
    if (caller) p.caller = caller;
    if (isPromise) {
      // Observing the outcome marks the page's promise as handled; nothing else changes.
      v.then(
        (x: Any) => p.settled = `fulfilled: ${JSONs(coarseDeep(x))}`,
        (e: Any) => p.settled = `rejected: ${errText(e)}`,
      );
    }
    probes.set(key, p);
    return p;
  };
  /** A little more than coarse for promise outcomes (capabilities objects, small records). */
  const coarseDeep = (x: Any): Any => {
    if (x && typeof x === "object" && !Array.isArray(x)) {
      const proto = O.getPrototypeOf(x);
      if (proto === O.prototype || proto === null) {
        const out: Any = {};
        for (const k of O.keys(x).slice(0, 40)) out[k] = coarse(x[k]);
        return out;
      }
    }
    return coarse(x);
  };

  /** Makes `wrapper` look like `original` to `Function.prototype.toString`, `name`, `length`. */
  const disguise = (wrapper: Any, original: Any) => {
    originals.set(wrapper, original);
    try {
      define(wrapper, "name", getDesc(original, "name")!);
      define(wrapper, "length", getDesc(original, "length")!);
    } catch { /* keep the wrapper's own */ }
    return wrapper;
  };

  /** Wraps the getter of `holder[key]`; `label` names it in the log. */
  const trapGetter = (holder: Any, key: string, label: string) => {
    const d = holder && getDesc(holder, key);
    if (!d || typeof d.get !== "function" || originals.has(d.get)) return;
    const get = d.get;
    const w = {
      get [key](): Any {
        let v;
        try {
          v = R.apply(get, this, []);
        } catch (e) {
          record(label, "get", { threw: e });
          throw e;
        }
        record(label, "get", { value: v });
        return v;
      },
    };
    const wrapped = disguise(getDesc(w, key)!.get, get);
    try {
      define(holder, key, { ...d, get: wrapped });
    } catch { /* not configurable: left alone */ }
  };

  /**
   * Wraps the method `holder[key]`; `arg` picks what of the arguments to log, `after` may look at
   * the result.
   */
  const trapMethod = (
    holder: Any,
    key: string,
    label: string,
    arg?: (args: Any[]) => Any,
  ) => {
    const d = holder && getDesc(holder, key);
    if (!d || typeof d.value !== "function" || originals.has(d.value)) return;
    const fn = d.value;
    const w = {
      [key](...args: Any[]) {
        let a: Any;
        try {
          a = arg ? arg(args) : undefined;
        } catch {
          a = "?";
        }
        let v;
        try {
          v = R.apply(fn, this, args);
        } catch (e) {
          record(label, "call", { threw: e, arg: a });
          throw e;
        }
        record(label, "call", { value: v, arg: a });
        return v;
      },
    };
    const wrapped = disguise(w[key], fn);
    try {
      define(holder, key, { ...d, value: wrapped });
    } catch { /* not configurable */ }
  };

  /** Every own getter of `proto` (e.g. `Navigator.prototype`), logged as `Name.key`. */
  const trapAllGetters = (proto: Any, name: string) => {
    if (!proto) return;
    for (const key of O.getOwnPropertyNames(proto)) {
      trapGetter(proto, key, `${name}.${key}`);
    }
  };

  /** The object on `obj`'s prototype chain that owns `key`. */
  const ownerOf = (obj: Any, key: string): Any => {
    for (let o = obj; o; o = O.getPrototypeOf(o)) {
      if (getDesc(o, key)) return o;
    }
    return undefined;
  };

  const C = (name: string): Any => {
    try {
      return W[name];
    } catch {
      return undefined;
    }
  };
  const P = (name: string): Any => C(name)?.prototype;

  // -- Function.prototype.toString: answers the original's text for every wrapper. ------------
  const toStringW = {
    toString(this: Any) {
      const original = originals.get(this);
      if (original !== undefined) {
        record(`toString(${original.name || "?"})`, "toString", {
          value: "native-looking",
        });
        return R.apply(nativeToString, original, []);
      }
      return R.apply(nativeToString, this, []);
    },
  }.toString;
  disguise(toStringW, nativeToString);
  define(Function.prototype, "toString", {
    ...getDesc(Function.prototype, "toString")!,
    value: toStringW,
  });

  // -- WebAuthn first. ---------------------------------------------------------------------------
  const PKC = C("PublicKeyCredential");
  for (
    const k of [
      "isUserVerifyingPlatformAuthenticatorAvailable",
      "isConditionalMediationAvailable",
      "getClientCapabilities",
      "parseCreationOptionsFromJSON",
      "parseRequestOptionsFromJSON",
      "signalUnknownCredential",
      "signalAllAcceptedCredentials",
      "signalCurrentUserDetails",
    ]
  ) trapMethod(PKC, k, `PublicKeyCredential.${k}`);
  /** What a credentials.get / create asked for (never ids, challenges or user data). */
  const credentialArgs = (args: Any[]) => {
    const o = args[0] ?? {};
    const pk = o.publicKey;
    const out: Any = {
      mediation: o.mediation,
      kinds: O.keys(o).filter((k) => k !== "signal" && k !== "mediation"),
      signal: !!o.signal,
    };
    if (pk) {
      out.rpId = pk.rpId ?? pk.rp?.id;
      out.allowCredentials = pk.allowCredentials?.length;
      out.excludeCredentials = pk.excludeCredentials?.length;
      out.userVerification = pk.userVerification ??
        pk.authenticatorSelection?.userVerification;
      out.authenticatorAttachment = pk.authenticatorSelection
        ?.authenticatorAttachment;
      out.residentKey = pk.authenticatorSelection?.residentKey;
      out.hints = pk.hints;
      out.timeout = pk.timeout;
      out.attestation = pk.attestation;
      out.extensions = pk.extensions ? O.keys(pk.extensions) : undefined;
      out.transports = pk.allowCredentials?.flatMap((c: Any) =>
        c.transports ?? []
      ).slice(0, 10);
      out.challengeBytes = pk.challenge?.byteLength;
    }
    return out;
  };
  for (const k of ["get", "create", "store", "preventSilentAccess"]) {
    trapMethod(
      P("CredentialsContainer"),
      k,
      `CredentialsContainer.${k}`,
      k === "get" || k === "create" ? credentialArgs : undefined,
    );
  }

  // -- Navigator and the window's own surface. ---------------------------------------------------
  trapAllGetters(P("Navigator"), "Navigator");
  for (
    const k of [
      "getBattery",
      "javaEnabled",
      "getGamepads",
      "requestMediaKeySystemAccess",
      "registerProtocolHandler",
      "share",
      "canShare",
    ]
  ) {
    trapMethod(
      P("Navigator"),
      k,
      `Navigator.${k}`,
      k === "requestMediaKeySystemAccess" ? (a) => a[0] : undefined,
    );
  }
  trapAllGetters(P("NavigatorUAData"), "NavigatorUAData");
  trapMethod(
    P("NavigatorUAData"),
    "getHighEntropyValues",
    "NavigatorUAData.getHighEntropyValues",
    (a) => a[0],
  );
  trapMethod(
    P("Permissions"),
    "query",
    "Permissions.query",
    (a) => a[0]?.name,
  );
  trapGetter(C("Notification"), "permission", "Notification.permission");
  trapMethod(
    C("Notification"),
    "requestPermission",
    "Notification.requestPermission",
  );
  for (
    const k of [
      "indexedDB",
      "caches",
      "localStorage",
      "sessionStorage",
      "external",
      "devicePixelRatio",
      "outerWidth",
      "outerHeight",
      "innerWidth",
      "innerHeight",
      "screenX",
      "screenY",
      "visualViewport",
      "isSecureContext",
      "crossOriginIsolated",
      "originAgentCluster",
      "speechSynthesis",
      "styleMedia",
      "clientInformation",
      "trustedTypes",
      "crypto",
      "performance",
      "history",
      "opener",
      "frameElement",
      "parent",
      "top",
    ]
  ) trapGetter(ownerOf(W, k), k, `window.${k}`);
  trapMethod(
    ownerOf(W, "matchMedia"),
    "matchMedia",
    "matchMedia",
    (a) => String(a[0]).slice(0, 120),
  );
  // -- Popups: every window.open (the URL without its query), and what came back. -------------
  trapMethod(ownerOf(W, "open"), "open", "window.open", (a) => {
    let url = String(a[0] ?? "");
    try {
      const u = new URL(url, W.location.href);
      url = `${u.origin}${u.pathname}${
        u.search ? `?<${u.search.length}>` : ""
      }`;
    } catch { /* kept short below */ }
    return [url.slice(0, 160), a[1], a[2]];
  });
  // Unloads and pagehides: whether something (a popup's handling) navigates the page away.
  for (const type of ["beforeunload", "pagehide"]) {
    R.apply(W.EventTarget.prototype.addEventListener, W, [
      type,
      () => record(`window.${type}`, "event", { value: W.location?.pathname }),
      { capture: true, passive: true },
    ]);
  }
  trapAllGetters(P("Screen"), "Screen");
  trapAllGetters(P("ScreenOrientation"), "ScreenOrientation");
  trapMethod(
    P("Document"),
    "hasStorageAccess",
    "Document.hasStorageAccess",
  );
  trapMethod(
    P("Document"),
    "requestStorageAccess",
    "Document.requestStorageAccess",
  );
  trapMethod(
    P("Document"),
    "hasUnpartitionedCookieAccess",
    "Document.hasUnpartitionedCookieAccess",
  );
  trapGetter(P("Document"), "hidden", "Document.hidden");
  trapGetter(P("Document"), "visibilityState", "Document.visibilityState");
  trapGetter(P("Document"), "referrer", "Document.referrer");
  trapMethod(P("Document"), "hasFocus", "Document.hasFocus");
  trapMethod(
    P("StorageManager"),
    "estimate",
    "StorageManager.estimate",
  );
  trapMethod(P("StorageManager"), "persisted", "StorageManager.persisted");
  trapMethod(
    P("MediaDevices"),
    "enumerateDevices",
    "MediaDevices.enumerateDevices",
  );

  // -- Intl and time. ----------------------------------------------------------------------------
  const I = C("Intl");
  for (
    const k of ["DateTimeFormat", "NumberFormat", "Collator", "PluralRules"]
  ) {
    trapMethod(
      I?.[k]?.prototype,
      "resolvedOptions",
      `Intl.${k}.resolvedOptions`,
    );
  }
  trapMethod(
    Date.prototype,
    "getTimezoneOffset",
    "Date.getTimezoneOffset",
  );

  // -- Canvas, WebGL, audio fingerprints. -------------------------------------------------------
  const canvas = P("HTMLCanvasElement");
  trapMethod(canvas, "getContext", "HTMLCanvasElement.getContext", (a) => a[0]);
  trapMethod(canvas, "toDataURL", "HTMLCanvasElement.toDataURL", (a) => a[0]);
  trapMethod(canvas, "toBlob", "HTMLCanvasElement.toBlob");
  const c2d = P("CanvasRenderingContext2D");
  for (
    const k of ["getImageData", "measureText", "fillText", "isPointInPath"]
  ) {
    trapMethod(c2d, k, `CanvasRenderingContext2D.${k}`);
  }
  const GL_NAMES: Record<number, string> = {
    0x9245: "UNMASKED_VENDOR_WEBGL",
    0x9246: "UNMASKED_RENDERER_WEBGL",
    0x1f00: "VENDOR",
    0x1f01: "RENDERER",
    0x1f02: "VERSION",
    0x8b8c: "SHADING_LANGUAGE_VERSION",
  };
  for (const gl of ["WebGLRenderingContext", "WebGL2RenderingContext"]) {
    const proto = P(gl);
    trapMethod(
      proto,
      "getParameter",
      `${gl}.getParameter`,
      (a) => GL_NAMES[a[0]] ?? a[0],
    );
    trapMethod(proto, "getExtension", `${gl}.getExtension`, (a) => a[0]);
    trapMethod(
      proto,
      "getSupportedExtensions",
      `${gl}.getSupportedExtensions`,
    );
    trapMethod(
      proto,
      "getShaderPrecisionFormat",
      `${gl}.getShaderPrecisionFormat`,
    );
  }
  const audio = P("BaseAudioContext");
  for (
    const k of [
      "createOscillator",
      "createDynamicsCompressor",
      "createAnalyser",
    ]
  ) trapMethod(audio, k, `BaseAudioContext.${k}`);
  trapMethod(
    P("OfflineAudioContext"),
    "startRendering",
    "OfflineAudioContext.startRendering",
  );
  trapMethod(P("AudioBuffer"), "getChannelData", "AudioBuffer.getChannelData");

  // -- `in`-like checks of navigator and window, through Object / Reflect. ------------------------
  const watched = new Map<object, string>();
  const watch = (o: Any, name: string) => {
    if (o && (typeof o === "object" || typeof o === "function")) {
      watched.set(o, name);
    }
  };
  watch(W, "window");
  watch(W.navigator, "navigator");
  watch(P("Navigator"), "Navigator.prototype");
  watch(PKC, "PublicKeyCredential");
  const keyed = (kind: string, statics: Any, key: string, label: string) => {
    const d = getDesc(statics, key);
    if (!d || typeof d.value !== "function") return;
    const fn = d.value;
    const w = {
      [key](...args: Any[]) {
        const v: Any = R.apply(fn, this, args);
        try {
          const target = kind === "own" ? this : args[0];
          const name = watched.get(target);
          if (name !== undefined) {
            const prop = kind === "keys" ? undefined : String(
              kind === "own" ? args[0] : args[1],
            );
            record(
              `${name}${prop !== undefined ? `.${prop}` : ""}`,
              `${label}`,
              { value: kind === "keys" ? `Array(${v?.length})` : v },
            );
          }
        } catch { /* logging only */ }
        return v;
      },
    };
    const wrapped = disguise(w[key], fn);
    define(statics, key, { ...d, value: wrapped });
  };
  keyed("keys", O, "getOwnPropertyNames", "keys");
  keyed("keys", O, "keys", "keys");
  keyed("keys", R, "ownKeys", "keys");
  keyed("arg", O, "getOwnPropertyDescriptor", "desc");
  keyed("arg", R, "getOwnPropertyDescriptor", "desc");
  keyed("arg", R, "has", "has");
  keyed("arg", O, "hasOwn", "has");
  keyed("own", O.prototype, "hasOwnProperty", "has");

  // -- window.chrome and the bridges: a Proxy that logs its subkeys (and `in` on it). -------------
  const chromeDesc = getDesc(W, "chrome");
  if (chromeDesc && "value" in chromeDesc && chromeDesc.value) {
    const target = chromeDesc.value;
    const proxy = new Proxy(target, {
      get(t, k, r) {
        const v = R.get(t, k, t === r ? t : r);
        if (typeof k === "string") record(`chrome.${k}`, "get", { value: v });
        return v;
      },
      has(t, k) {
        const v = R.has(t, k);
        if (typeof k === "string") record(`chrome.${k}`, "has", { value: v });
        return v;
      },
      ownKeys(t) {
        const v = R.ownKeys(t);
        record("chrome", "keys", { value: `Array(${v.length})` });
        return v;
      },
    });
    try {
      define(W, "chrome", { ...chromeDesc, value: proxy });
      watch(proxy, "chrome");
    } catch { /* left alone */ }
  }

  // -- Requests and responses (fetch, XHR, sendBeacon) and the view, in order. ---------------
  // Each is its own entry (`t`: the time, ms since 1970). Never a body: a URL's origin and path
  // with its parameter names (and `rpcids`), the status, the size, and the numeric codes of a
  // batchexecute error envelope (`["er", …]`, `"af.httprm", n`), which carry no user data.
  const now = () => Date.now();
  const where = (url: Any) => {
    try {
      const u = new URL(String(url), W.location.href);
      const names = [...u.searchParams.keys()].slice(0, 12);
      const rpc = u.searchParams.get("rpcids");
      return `${u.origin}${u.pathname}${
        names.length ? `?${names.join("&")}` : ""
      }${rpc ? ` rpcids=${rpc.slice(0, 60)}` : ""}`;
    } catch {
      return String(url).slice(0, 120);
    }
  };
  const codesOf = (text: string) => {
    const out: string[] = [];
    try {
      for (
        const m of text.matchAll(/\["er"(?:,[^\]\[]{0,60}?)?((?:,\d{3,5})+)/g)
      ) {
        out.push(`er${m[1]}`);
      }
      for (const m of text.matchAll(/"af\.httprm",(\d+)/g)) {
        out.push(`httprm ${m[1]}`);
      }
      for (
        const m of text.matchAll(
          /"(?:error|errorCode|reason)"\s*:\s*"?([A-Z_a-z0-9.]{1,40})/g,
        )
      ) {
        out.push(m[1]);
      }
    } catch { /* no codes */ }
    return out.slice(0, 10);
  };
  const net = (method: string, url: Any, detail: Any) =>
    record(`${method} ${where(url)}`, "net", {
      value: detail.status,
      arg: { t: now(), ...detail },
    });
  const fetchHolder = ownerOf(W, "fetch");
  const fetchDesc = fetchHolder && getDesc(fetchHolder, "fetch");
  if (fetchDesc && typeof fetchDesc.value === "function") {
    const orig = fetchDesc.value;
    const w = {
      fetch(this: Any, ...args: Any[]) {
        const input = args[0];
        const method = String(args[1]?.method ?? input?.method ?? "GET")
          .toUpperCase();
        const url = typeof input === "string" || input instanceof URL
          ? input
          : input?.url;
        const p: Any = R.apply(orig, this, args);
        p.then(
          (res: Any) => {
            res.clone().text().then(
              (text: string) =>
                net(method, url, {
                  status: res.status,
                  size: text.length,
                  codes: codesOf(text),
                  via: "fetch",
                }),
              () => net(method, url, { status: res.status, via: "fetch" }),
            );
          },
          (e: Any) =>
            net(method, url, { status: `failed: ${errText(e)}`, via: "fetch" }),
        );
        return p;
      },
    };
    disguise(w.fetch, orig);
    try {
      define(fetchHolder, "fetch", { ...fetchDesc, value: w.fetch });
    } catch { /* left alone */ }
  }
  const XHR = P("XMLHttpRequest");
  const opened = new WeakMap<object, [string, Any]>();
  const xOpen = XHR && getDesc(XHR, "open");
  const xSend = XHR && getDesc(XHR, "send");
  if (xOpen && xSend) {
    const o = {
      open(this: Any, ...args: Any[]) {
        opened.set(this, [String(args[0]).toUpperCase(), args[1]]);
        return R.apply(xOpen.value, this, args);
      },
      send(this: Any, ...args: Any[]) {
        // deno-lint-ignore no-this-alias
        const xhr = this;
        const [method, url] = opened.get(xhr) ?? ["?", "?"];
        R.apply(W.EventTarget.prototype.addEventListener, xhr, [
          "loadend",
          () => {
            let text = "";
            try {
              if (xhr.responseType === "" || xhr.responseType === "text") {
                text = String(xhr.responseText);
              }
            } catch { /* not text */ }
            net(method, url, {
              status: xhr.status,
              size: text.length,
              codes: codesOf(text),
              via: "xhr",
            });
          },
        ]);
        return R.apply(xSend.value, xhr, args);
      },
    };
    disguise(o.open, xOpen.value);
    disguise(o.send, xSend.value);
    define(XHR, "open", { ...xOpen, value: o.open });
    define(XHR, "send", { ...xSend, value: o.send });
  }
  const beacon = P("Navigator") && getDesc(P("Navigator"), "sendBeacon");
  if (beacon && typeof beacon.value === "function") {
    const b = {
      sendBeacon(this: Any, ...args: Any[]) {
        const v = R.apply(beacon.value, this, args);
        net("BEACON", args[0], {
          status: v ? "queued" : "refused",
          via: "beacon",
        });
        return v;
      },
    };
    disguise(b.sendBeacon, beacon.value);
    define(P("Navigator"), "sendBeacon", { ...beacon, value: b.sendBeacon });
  }
  // The view: the page's headings (emails masked) each time they change, so the moment an
  // error view is shown lines up with the requests before it.
  let lastView = "";
  const viewNow = () => {
    try {
      const text = Array.from(
        W.document.querySelectorAll("h1, h2, [role=heading]"),
      )
        .map((e: Any) => String(e.textContent || "").trim()).filter(Boolean)
        .slice(0, 6)
        .join(" / ").replace(/[^\s@]+@[^\s@]+/g, "<email>").slice(0, 300);
      if (text !== lastView) {
        lastView = text;
        record("view", "view", {
          value: text,
          arg: { t: now(), path: W.location.pathname },
        });
      }
    } catch { /* not yet */ }
  };
  let viewTimer: Any;
  const MO = W.MutationObserver;
  if (MO) {
    new MO(() => {
      clearTimeout(viewTimer);
      viewTimer = setTimeout(viewNow, 150);
    }).observe(W.document, {
      subtree: true,
      childList: true,
      characterData: true,
    });
  }
  viewNow();

  // -- The harness reads the log. ---------------------------------------------------------------
  const doc = W.document;
  const addListener = W.EventTarget.prototype.addEventListener;
  const dispatch = W.EventTarget.prototype.dispatchEvent;
  const Custom = W.CustomEvent;
  R.apply(addListener, doc, [
    opts.secret,
    () => {
      R.apply(dispatch, doc, [
        new Custom(`${opts.secret}:out`, {
          detail: JSONs([...probes.values()]),
        }),
      ]);
    },
  ]);
}

/** The trap as a script for `Page.addScriptToEvaluateOnNewDocument`. */
export function trapScript(secret: string, max = 2000): string {
  return `(${installTrap.toString()})(${JSON.stringify({ secret, max })});`;
}

/**
 * A script whose completion value is the JSON list of the probes of this frame and of every
 * same-origin frame it can reach (`[]` where the trap is not installed). It runs in the page's
 * world, like the trap.
 */
export function trapReadScript(secret: string): string {
  const s = JSON.stringify(secret);
  return `(() => { const all = [];
  const visit = (w, depth) => {
    let d; try { d = w.document; d.nodeType; } catch (_) { return; }
    const h = (e) => { try { all.push(...JSON.parse(e.detail)); } catch (_) {} };
    d.addEventListener(${s} + ":out", h);
    d.dispatchEvent(new w.CustomEvent(${s}));
    d.removeEventListener(${s} + ":out", h);
    if (depth < 4) for (let i = 0; i < (w.frames?.length ?? 0); i++) visit(w.frames[i], depth + 1);
  };
  visit(globalThis, 0);
  return JSON.stringify(all); })()`;
}

/**
 * For an engine without document-start scripts (WKWebView, WebKitGTK through Denext): a script
 * for the isolated world (`evaluate`) that installs the trap in the page's world as soon as it can,
 * by a `<script>` carrying the page's CSP nonce (through a Trusted Types policy where the page
 * enforces them). Everything the page does from then on is recorded: requests and responses, the
 * view's changes, WebAuthn calls. Its completion value: `"installed"`, `"present"` (this document
 * has it already) or why it could not.
 */
export function trapInjectScript(secret: string, max = 2000): string {
  const s = JSON.stringify(secret);
  return `(() => {
  let present = false;
  const h = () => { present = true; };
  document.addEventListener(${s} + ":out", h);
  document.dispatchEvent(new CustomEvent(${s}));
  document.removeEventListener(${s} + ":out", h);
  if (present) return "present";
  if (location.protocol !== "https:") return "not an https page";
  try {
    const el = document.createElement("script");
    const nonced = document.querySelector("script[nonce]");
    const nonce = (nonced && (nonced.nonce || nonced.getAttribute("nonce"))) || "";
    if (nonce) el.nonce = nonce;
    let text = ${JSON.stringify(trapScript(secret, max))};
    if (window.trustedTypes && window.trustedTypes.createPolicy) {
      text = window.trustedTypes.createPolicy(
        "qutty-trap-" + Math.random().toString(36).slice(2),
        { createScript: (x) => x },
      ).createScript(text);
    }
    el.textContent = text;
    (document.head || document.documentElement).append(el);
    el.remove();
  } catch (e) {
    return "failed: " + e.name + ": " + e.message;
  }
  let now = false;
  const g = () => { now = true; };
  document.addEventListener(${s} + ":out", g);
  document.dispatchEvent(new CustomEvent(${s}));
  document.removeEventListener(${s} + ":out", g);
  return now ? "installed" : "refused (the page's CSP?)";
})()`;
}
