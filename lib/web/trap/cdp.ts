/**
 * The web API trap over the Chrome DevTools Protocol (diagnostics only; docs/web-trap.md): one
 * page target of a Chromium browser (Chrome itself, or WebView2 started with
 * `--remote-debugging-port`), with the trap installed at document start in it and in every
 * out-of-process frame (`Target.setAutoAttach`, flattened, each paused until its script is in),
 * its requests observed (`Network`), and the page loaded, left to settle and read.
 *
 * `Runtime.enable` is never sent: pages can detect it (an object logged to the console whose
 * getters the protocol's serializer runs). The log is read with `Runtime.evaluate` instead, every
 * second, so a document replaced by a navigation loses at most its last second.
 *
 * @module
 */

import {
  classifyPage,
  OPENER_LOG_ID,
  type PageState,
  pageStateScript,
  type Probe,
  sanitizeHeaders,
  sanitizeUrl,
  type TrapRequest,
  type TrapRun,
} from "./record.ts";
import { trapReadScript, trapScript } from "./trap-script.ts";
import { popupScript, surfaceAwaitScript } from "./surface.ts";

type Params = Record<string, unknown>;
// deno-lint-ignore no-explicit-any
type Any = any;

/** A flattened CDP connection to a browser endpoint. */
class Cdp {
  #ws: WebSocket;
  #next = 1;
  #pending = new Map<
    number,
    { resolve: (v: Any) => void; reject: (e: Error) => void }
  >();
  #listeners: ((method: string, params: Any, session?: string) => void)[] = [];

  private constructor(ws: WebSocket) {
    this.#ws = ws;
    ws.onmessage = (e) => {
      const msg = JSON.parse(String(e.data));
      if (msg.id !== undefined) {
        const p = this.#pending.get(msg.id);
        this.#pending.delete(msg.id);
        if (msg.error) p?.reject(new Error(`${msg.error.message}`));
        else p?.resolve(msg.result);
      } else {
        for (const l of this.#listeners) {
          l(msg.method, msg.params, msg.sessionId);
        }
      }
    };
    ws.onclose = () => {
      for (const p of this.#pending.values()) p.reject(new Error("closed"));
      this.#pending.clear();
    };
  }

  static connect(url: string): Promise<Cdp> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      ws.onopen = () => resolve(new Cdp(ws));
      ws.onerror = () => reject(new Error(`cannot connect to ${url}`));
    });
  }

  send(method: string, params: Params = {}, sessionId?: string): Promise<Any> {
    const id = this.#next++;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      this.#ws.send(
        JSON.stringify({
          id,
          method,
          params,
          ...(sessionId ? { sessionId } : {}),
        }),
      );
    });
  }

  on(fn: (method: string, params: Any, session?: string) => void): void {
    this.#listeners.push(fn);
  }

  close(): void {
    try {
      this.#ws.close();
    } catch { /* gone */ }
  }
}

/** Where the browser's DevTools endpoint is: `http://127.0.0.1:<port>`. */
export async function browserWebSocket(httpBase: string): Promise<string> {
  const res = await fetch(`${httpBase}/json/version`);
  const info = await res.json();
  return info.webSocketDebuggerUrl;
}

/** Options of {@linkcode runCdpTrap}. */
interface CdpTrapOptions {
  /** The browser's DevTools WebSocket. */
  browserWs: string;
  /** Attach to the page target whose URL starts with this (else a new tab is opened). */
  attachTo?: string;
  url: string;
  settleMs: number;
  /** Run the surface's active WebAuthn probes. */
  active: boolean;
  /**
   * Reach the sign-in through a popup: load this opener page (record.ts `openerPageHtml`) and
   * click its button (`window.__trapOpen()` with a user gesture); the popup is then the page
   * recorded.
   */
  opener?: string;
  log: (m: string) => void;
}

/** What a CDP run adds to a {@linkcode TrapRun}. */
type CdpResult = Pick<
  TrapRun,
  | "probes"
  | "requests"
  | "surface"
  | "page"
  | "userAgent"
  | "notes"
  | "popupFlow"
>;

/** Run the trap on one page target; see the module's documentation. */
export async function runCdpTrap(opts: CdpTrapOptions): Promise<CdpResult> {
  const notes: string[] = [];
  const secret = `t${crypto.randomUUID().replaceAll("-", "")}`;
  const source = trapScript(secret);
  const cdp = await Cdp.connect(opts.browserWs);
  const sessions = new Set<string>();
  const requests = new Map<string, TrapRequest>();
  const finished: TrapRequest[] = [];
  const probes = new Map<string, Probe>();
  let topTarget = "";
  let popupSession: string | undefined;
  let popupUrl = "";
  let rootAutoAttach = false;

  const keep = (r: TrapRequest) => {
    if (finished.length < 600) finished.push(r);
  };
  cdp.on((method, p, session) => {
    const key = `${session}:${p?.requestId}`;
    switch (method) {
      case "Network.requestWillBeSent": {
        const prior = requests.get(key);
        // The extra info (the headers really sent) may come first.
        const early = prior && prior.url === "?" ? prior.headers : {};
        if (prior && prior.url !== "?" && p.redirectResponse) {
          prior.status = p.redirectResponse.status;
          prior.redirectedTo = sanitizeUrl(p.request.url);
          keep(prior);
        }
        requests.set(key, {
          url: sanitizeUrl(p.request.url),
          method: p.request.method,
          type: p.type ?? "?",
          headers: { ...sanitizeHeaders(p.request.headers ?? {}), ...early },
        });
        break;
      }
      case "Network.requestWillBeSentExtraInfo": {
        const r = requests.get(key);
        // The headers really sent (cookies, client hints); the entry may not exist yet.
        const headers = sanitizeHeaders(p.headers ?? {});
        if (r) r.headers = { ...r.headers, ...headers };
        else {
          requests.set(key, {
            url: "?",
            method: "?",
            type: "?",
            headers,
          });
        }
        break;
      }
      case "Network.responseReceived": {
        const r = requests.get(key);
        if (r) r.status = p.response.status;
        break;
      }
      case "Network.loadingFinished": {
        const r = requests.get(key);
        if (r) {
          keep(r);
          requests.delete(key);
        }
        break;
      }
      case "Network.loadingFailed": {
        const r = requests.get(key);
        if (r) {
          r.status = p.errorText ?? "failed";
          keep(r);
          requests.delete(key);
        }
        break;
      }
      case "Target.attachedToTarget": {
        const child = p.sessionId as string;
        const type = p.targetInfo?.type;
        if (!session) {
          // Root level: our own attachToTarget (its caller has the session), or in a popup run
          // the browser-wide auto-attach, of which only the popup our page opened is kept.
          if (!rootAutoAttach || p.targetInfo?.targetId === topTarget) break;
          if (
            type !== "page" || p.targetInfo.openerId !== topTarget ||
            popupSession
          ) {
            cdp.send("Runtime.runIfWaitingForDebugger", {}, child).catch(
              () => {},
            );
            cdp.send("Target.detachFromTarget", { sessionId: child }).catch(
              () => {},
            );
            break;
          }
          popupSession = child;
          popupUrl = sanitizeUrl(p.targetInfo.url ?? "");
        }
        sessions.add(child);
        setup(child, type === "iframe" || type === "page").catch((e) =>
          notes.push(`setup of a ${type}: ${e.message}`)
        ).finally(() =>
          cdp.send("Runtime.runIfWaitingForDebugger", {}, child).catch(() => {})
        );
        break;
      }
      case "Target.detachedFromTarget":
        sessions.delete(p.sessionId);
        break;
    }
  });

  async function setup(session: string, frame: boolean) {
    await cdp.send("Network.enable", {}, session).catch(() => {});
    if (frame) {
      await cdp.send("Page.enable", {}, session);
      await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
        source,
        runImmediately: true,
      }, session);
    }
    await cdp.send("Target.setAutoAttach", {
      autoAttach: true,
      waitForDebuggerOnStart: true,
      flatten: true,
    }, session).catch(() => {});
  }

  try {
    let targetId: string;
    if (opts.attachTo) {
      const { targetInfos } = await cdp.send("Target.getTargets");
      const t = targetInfos.find((t: Any) =>
        t.type === "page" && String(t.url).startsWith(opts.attachTo!)
      );
      if (!t) {
        throw new Error(
          `no page target at ${opts.attachTo}: ${
            targetInfos.map((t: Any) => `${t.type} ${t.url}`).join(", ")
          }`,
        );
      }
      targetId = t.targetId;
    } else {
      targetId = (await cdp.send("Target.createTarget", { url: "about:blank" }))
        .targetId;
    }
    const { sessionId: top } = await cdp.send("Target.attachToTarget", {
      targetId,
      flatten: true,
    });
    sessions.add(top);
    topTarget = targetId;
    await setup(top, true);
    let popupFlow: Record<string, unknown> | undefined;
    if (opts.opener) {
      opts.log(`attached to ${targetId}; loading the opener ${opts.opener}`);
      await cdp.send("Page.navigate", { url: opts.opener }, top);
      await new Promise((r) => setTimeout(r, 2000));
      // New pages wait for us (waitForDebuggerOnStart), so the trap is in the popup first.
      rootAutoAttach = true;
      await cdp.send("Target.setAutoAttach", {
        autoAttach: true,
        waitForDebuggerOnStart: true,
        flatten: true,
      });
      const clicked = await cdp.send("Runtime.evaluate", {
        expression: "window.__trapOpen()",
        returnByValue: true,
        userGesture: true,
      }, top);
      for (let i = 0; i < 100 && !popupSession; i++) {
        await new Promise((r) => setTimeout(r, 100));
      }
      popupFlow = {
        "window.open returned": clicked.result?.value ?? "?",
        "popup target": popupSession ? popupUrl || "attached" : "none",
      };
      opts.log(`popup: ${JSON.stringify(popupFlow)}`);
    } else {
      opts.log(`attached to ${targetId}; loading ${opts.url}`);
      await cdp.send("Page.navigate", { url: opts.url }, top);
    }

    const read = async () => {
      for (const s of [...sessions]) {
        try {
          const r = await cdp.send("Runtime.evaluate", {
            expression: trapReadScript(secret),
            returnByValue: true,
          }, s);
          for (const p of JSON.parse(r.result?.value ?? "[]") as Probe[]) {
            const k = `${p.frame} ${p.kind} ${p.api} ${
              JSON.stringify((p as Any).arg)
            }`;
            const was = probes.get(k);
            if (!was || was.count <= p.count) probes.set(k, p);
          }
        } catch { /* a frame going away */ }
      }
    };
    const end = Date.now() + opts.settleMs;
    while (Date.now() < end) {
      await new Promise((r) => setTimeout(r, 1000));
      await read();
    }
    await read();
    // The page recorded: the popup when there is one.
    const recorded = popupSession ?? top;
    const evaluate = async (
      expression: string,
      awaitPromise = false,
      session = recorded,
    ) => {
      const r = await cdp.send("Runtime.evaluate", {
        expression,
        returnByValue: true,
        awaitPromise,
      }, session);
      if (r.exceptionDetails) {
        throw new Error(
          r.exceptionDetails.exception?.description ??
            r.exceptionDetails.text,
        );
      }
      return r.result?.value;
    };
    const state = JSON.parse(await evaluate(pageStateScript())) as PageState;
    const page = classifyPage(state);
    opts.log(`page: ${page.verdict} ${page.url} ${page.signals.join("; ")}`);
    let surface: Record<string, unknown> = {};
    try {
      surface = JSON.parse(
        await evaluate(surfaceAwaitScript(opts.active), true),
      );
    } catch (e) {
      notes.push(`surface: ${(e as Error).message}`);
    }
    if (opts.active) {
      // Last: in a same-view web view the popup replaces the page.
      try {
        surface["active: window.open (no user gesture)"] = JSON.parse(
          await evaluate(popupScript(), true),
        );
      } catch (e) {
        notes.push(`popup probe: ${(e as Error).message}`);
      }
    }
    if (popupFlow) {
      try {
        popupFlow["opener page log"] = JSON.parse(
          await evaluate(
            `document.getElementById(${
              JSON.stringify(OPENER_LOG_ID)
            })?.textContent ?? "null"`,
            false,
            top,
          ),
        );
      } catch (e) {
        popupFlow["opener page log"] = `unreadable: ${(e as Error).message}`;
      }
    }
    for (const r of requests.values()) keep(r);
    const ua = (surface["navigator.userAgent"] as Any)?.value ?? "";
    return {
      probes: [...probes.values()],
      requests: finished,
      surface,
      page,
      userAgent: ua,
      notes,
      ...(popupFlow ? { popupFlow } : {}),
    };
  } finally {
    cdp.close();
  }
}
