import { assertEquals } from "@std/assert";
import {
  PAGE_FIRST_CONTEXT_MENU_INSTALL_SCRIPT,
  PAGE_FIRST_CONTEXT_MENU_QUERY_SCRIPT,
  parseContextMenuVerdict,
  usesPageFirstContextMenuShim,
} from "../lib/web/context-menu-shim.ts";
import {
  createNativeEngine,
  type NativeCapabilities,
  type NativeWebViews,
  type RawWebView,
} from "../lib/web/native-engine.ts";
import type { CreateWebViewOptions } from "denext/desktop/window";

Deno.test("usesPageFirstContextMenuShim enables only for WKWebView with contextMenu + evaluate", () => {
  assertEquals(
    usesPageFirstContextMenuShim({
      contextMenu: true,
      evaluate: true,
      engines: ["wkwebview"],
    }),
    true,
  );
  assertEquals(
    usesPageFirstContextMenuShim({
      contextMenu: true,
      evaluate: true,
      engines: ["cef"],
    }),
    false,
  );
  assertEquals(
    usesPageFirstContextMenuShim({
      contextMenu: true,
      evaluate: true,
      engines: ["webview2"],
    }),
    false,
  );
  assertEquals(
    usesPageFirstContextMenuShim({
      contextMenu: true,
      evaluate: false,
      engines: ["wkwebview"],
    }),
    false,
  );
  assertEquals(
    usesPageFirstContextMenuShim({
      contextMenu: false,
      evaluate: true,
      engines: ["wkwebview"],
    }),
    false,
  );
  assertEquals(
    usesPageFirstContextMenuShim({
      contextMenu: true,
      evaluate: true,
    }),
    false,
  );
});

interface FakeContextEvent {
  isTrusted: boolean;
  defaultPrevented: boolean;
  propagationStopped: boolean;
  preventDefault(): void;
  stopPropagation(): void;
}

function createFakePageEnv() {
  const capture: ((e: FakeContextEvent) => void)[] = [];
  const bubble: ((e: FakeContextEvent) => void)[] = [];
  const ytMenu = {
    style: { display: "none", opacity: "1" },
    escapeCount: 0,
    getBoundingClientRect() {
      return this.style.display === "none"
        ? { width: 0, height: 0 }
        : { width: 220, height: 180 };
    },
    dispatchEvent(ev: { key?: string }) {
      if (ev.key === "Escape") this.escapeCount++;
      return true;
    },
  };
  const fakeWindow: Record<string, unknown> = {
    addEventListener(
      type: string,
      fn: (e: FakeContextEvent) => void,
      useCapture?: boolean,
    ) {
      if (type !== "contextmenu") return;
      if (useCapture) capture.push(fn);
      else bubble.push(fn);
    },
  };
  const dataset: Record<string, string> = {};
  const fakeDocument = {
    documentElement: { dataset },
    querySelectorAll(sel: string) {
      return sel === ".ytp-popup.ytp-contextmenu" ? [ytMenu] : [];
    },
  };
  const fakeGetComputedStyle = (el: typeof ytMenu) => ({
    display: el.style.display,
    visibility: "visible",
    opacity: el.style.opacity,
  });
  class FakeKeyboardEvent {
    key: string;
    constructor(_type: string, init?: { key?: string }) {
      this.key = init?.key ?? "";
    }
  }

  const evalInPage = (src: string, freshWindow = false): unknown => {
    const fn = new Function(
      "window",
      "document",
      "getComputedStyle",
      "KeyboardEvent",
      `return (${src});`,
    );
    // Simulate WKWebView's ephemeral WKContentWorld when freshWindow is true:
    // DOM listeners and document.documentElement.dataset persist, while `window` globals reset.
    const win = freshWindow
      ? { addEventListener: fakeWindow.addEventListener }
      : fakeWindow;
    return fn(
      win,
      fakeDocument,
      fakeGetComputedStyle,
      FakeKeyboardEvent,
    );
  };

  const dispatchRightClick = (
    pageHandler?: (e: FakeContextEvent) => void,
  ): FakeContextEvent => {
    const ev: FakeContextEvent = {
      isTrusted: true,
      defaultPrevented: false,
      propagationStopped: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {
        this.propagationStopped = true;
      },
    };
    for (const fn of capture) fn(ev);
    if (pageHandler) pageHandler(ev);
    if (!ev.propagationStopped) {
      for (const fn of bubble) fn(ev);
    }
    return ev;
  };

  return { evalInPage, dispatchRightClick, ytMenu };
}

Deno.test("WKWebView bubble shim: normal page right-click prevents native menu and opens Qutty menu", () => {
  const { evalInPage, dispatchRightClick } = createFakePageEnv();
  assertEquals(evalInPage(PAGE_FIRST_CONTEXT_MENU_INSTALL_SCRIPT), true);

  let pageSawDefaultPrevented = true;
  const ev = dispatchRightClick((e) => {
    pageSawDefaultPrevented = e.defaultPrevented;
  });

  // Page saw defaultPrevented === false (just like Chrome), and bubble listener suppressed native menu.
  assertEquals(pageSawDefaultPrevented, false);
  assertEquals(ev.defaultPrevented, true);
  assertEquals(
    parseContextMenuVerdict(evalInPage(PAGE_FIRST_CONTEXT_MENU_QUERY_SCRIPT)),
    { installed: true, handled: false },
  );
});

Deno.test("WKWebView bubble shim: YouTube 1st right-click opens YouTube menu; 2nd right-click opens Qutty menu", () => {
  const { evalInPage, dispatchRightClick, ytMenu } = createFakePageEnv();
  evalInPage(PAGE_FIRST_CONTEXT_MENU_INSTALL_SCRIPT);

  // Standard Chrome YouTube player behavior:
  // 1st right-click: menu is closed -> opens menu + preventDefault()
  // 2nd right-click: menu is open -> closes menu + does NOT preventDefault()
  const youtubePlayerHandler = (e: FakeContextEvent) => {
    assertEquals(e.defaultPrevented, false);
    if (ytMenu.style.display === "none") {
      ytMenu.style.display = "block";
      e.preventDefault();
    } else {
      ytMenu.style.display = "none";
    }
  };

  // 1st right-click: YouTube handles it -> Qutty suppresses its menu.
  dispatchRightClick(youtubePlayerHandler);
  assertEquals(ytMenu.style.display, "block");
  assertEquals(
    parseContextMenuVerdict(evalInPage(PAGE_FIRST_CONTEXT_MENU_QUERY_SCRIPT)),
    { installed: true, handled: true },
  );

  // 2nd right-click: YouTube closes its menu -> Qutty opens browser menu + suppresses native menu.
  const ev2 = dispatchRightClick(youtubePlayerHandler);
  assertEquals(ytMenu.style.display, "none");
  assertEquals(ev2.defaultPrevented, true);
  assertEquals(
    parseContextMenuVerdict(evalInPage(PAGE_FIRST_CONTEXT_MENU_QUERY_SCRIPT)),
    { installed: true, handled: false },
  );
});

Deno.test("WKWebView bubble shim: 2nd right-click directly on open YouTube menu closes it and opens Qutty menu", () => {
  const { evalInPage, dispatchRightClick, ytMenu } = createFakePageEnv();
  evalInPage(PAGE_FIRST_CONTEXT_MENU_INSTALL_SCRIPT);

  // 1st right-click opens YouTube menu.
  dispatchRightClick((e) => {
    ytMenu.style.display = "block";
    e.preventDefault();
  });
  assertEquals(
    parseContextMenuVerdict(evalInPage(PAGE_FIRST_CONTEXT_MENU_QUERY_SCRIPT)),
    { installed: true, handled: true },
  );

  // 2nd right-click where page still calls preventDefault() (and even stopPropagation()) while
  // YouTube's menu remained visible (including modern ytp-delhi-modern-contextmenu with opacity: 0
  // on the outer wrapper) -> shim dismisses YouTube's menu and yields to Qutty's menu.
  ytMenu.style.opacity = "0";
  dispatchRightClick((e) => {
    e.preventDefault();
    e.stopPropagation();
  });
  // Query from a freshly recreated WKContentWorld (simulating Laufey's unretained worldWithName).
  assertEquals(
    parseContextMenuVerdict(
      evalInPage(PAGE_FIRST_CONTEXT_MENU_QUERY_SCRIPT, true),
    ),
    { installed: true, handled: false },
  );
  assertEquals(ytMenu.escapeCount, 1);
  assertEquals(ytMenu.style.display, "none");
});

Deno.test("WKWebView bubble shim: custom-menu apps (Google Docs/Figma) keep their menu even with stopPropagation", () => {
  const { evalInPage, dispatchRightClick } = createFakePageEnv();
  evalInPage(PAGE_FIRST_CONTEXT_MENU_INSTALL_SCRIPT);

  dispatchRightClick((e) => {
    e.preventDefault();
    e.stopPropagation();
  });
  assertEquals(
    parseContextMenuVerdict(evalInPage(PAGE_FIRST_CONTEXT_MENU_QUERY_SCRIPT)),
    { installed: true, handled: true },
  );
});

Deno.test("WKWebView bubble shim: quttyCtxConsumedSeq prevents stale verdict from being misread on subsequent query", () => {
  const { evalInPage, dispatchRightClick } = createFakePageEnv();
  evalInPage(PAGE_FIRST_CONTEXT_MENU_INSTALL_SCRIPT);

  // Before any top-level right-click (e.g. click inside cross-origin subframe): do not misread seq=0 as handled.
  assertEquals(
    parseContextMenuVerdict(evalInPage(PAGE_FIRST_CONTEXT_MENU_QUERY_SCRIPT)),
    { installed: true, handled: false },
  );

  // 1st click handled by custom-menu page -> consumed seq=1, handled=true.
  dispatchRightClick((e) => {
    e.preventDefault();
    e.stopPropagation();
  });
  assertEquals(
    parseContextMenuVerdict(evalInPage(PAGE_FIRST_CONTEXT_MENU_QUERY_SCRIPT)),
    { installed: true, handled: true },
  );

  // Re-querying without a fresh right-click must NOT misread the stale seq=1 handled=true verdict.
  assertEquals(
    parseContextMenuVerdict(
      evalInPage(PAGE_FIRST_CONTEXT_MENU_QUERY_SCRIPT, true),
    ),
    { installed: true, handled: false },
  );
});

Deno.test("NativeEngine uses contextMenu:'native' + bubble query on WKWebView and 'app' on CEF", async () => {
  const makeHarness = (caps: NativeCapabilities) => {
    const createdOpts: CreateWebViewOptions[] = [];
    const evals: string[] = [];
    let queryResult: unknown = { installed: true, handled: false };
    const listeners = new Map<string, ((e: unknown) => void)[]>();

    const raw = {
      id: "wv-1",
      navigate: () => Promise.resolve(),
      back: () => Promise.resolve(),
      forward: () => Promise.resolve(),
      reload: () => Promise.resolve(),
      stop: () => Promise.resolve(),
      setBounds: () => Promise.resolve(),
      setVisible: () => Promise.resolve(),
      focus: () => Promise.resolve(),
      blur: () => Promise.resolve(),
      capture: () => Promise.resolve(new Blob()),
      evaluate: (script: string) => {
        evals.push(script);
        if (script === PAGE_FIRST_CONTEXT_MENU_QUERY_SCRIPT) {
          return Promise.resolve(queryResult);
        }
        return Promise.resolve(true);
      },
      setForwardKeys: () => Promise.resolve(),
      setZoom: () => Promise.resolve(),
      find: () => Promise.resolve(),
      stopFind: () => Promise.resolve(),
      print: () => Promise.resolve(),
      openDevTools: () => Promise.resolve(),
      setPermissionRequestHandler: () => {},
      close: () => Promise.resolve(),
      on: (event: string, fn: (e: unknown) => void) => {
        const arr = listeners.get(event) ?? [];
        arr.push(fn);
        listeners.set(event, arr);
        return () => {};
      },
    } as unknown as RawWebView;

    const views: NativeWebViews = {
      capabilities: () => Promise.resolve(caps),
      create: (opts) => {
        createdOpts.push(opts);
        return Promise.resolve(raw);
      },
      attach: () => ({ detach() {}, relayout() {} }),
      focusPage: () => Promise.resolve(),
      onWindowActive: () => () => {},
      frame: () => Promise.resolve(),
      scale: () => 1,
      snapshot: () => ({
        element: {} as Node,
        ready: Promise.resolve(),
        dispose() {},
      }),
    };

    const emitRaw = (event: string, payload: unknown) => {
      for (const fn of listeners.get(event) ?? []) fn(payload);
    };

    return {
      views,
      createdOpts,
      evals,
      emitRaw,
      setQueryResult(v: unknown) {
        queryResult = v;
      },
    };
  };

  // WKWebView path
  const wk = makeHarness({
    supported: true,
    capture: true,
    evaluate: true,
    zOrder: true,
    forwardKeys: true,
    contextMenu: true,
    engines: ["wkwebview"],
  });
  const wkEngine = createNativeEngine(wk.views, {
    supported: true,
    capture: true,
    evaluate: true,
    zOrder: true,
    forwardKeys: true,
    contextMenu: true,
    engines: ["wkwebview"],
  });
  const wkView = await wkEngine.mount({} as HTMLElement, "https://youtube.com");
  assertEquals(wk.createdOpts[0].contextMenu, "native");
  assertEquals(wk.evals[0], PAGE_FIRST_CONTEXT_MENU_INSTALL_SCRIPT);

  const received: { x: number; y: number }[] = [];
  wkView.on("context-menu", (e) => received.push({ x: e.x, y: e.y }));

  // 1st right-click handled by YouTube -> suppressed.
  wk.setQueryResult({ installed: true, handled: true });
  wk.emitRaw("context-menu", { x: 100, y: 120, isEditable: false });
  await Promise.resolve();
  await Promise.resolve();
  assertEquals(received.length, 0);

  // 2nd right-click not handled by YouTube -> emitted to Qutty (after verdict + video hit-test).
  wk.setQueryResult({
    installed: true,
    handled: false,
    selectionText: "selected from shadow dom",
  });
  const receivedFull: { x: number; y: number; selectionText?: string }[] = [];
  wkView.on("context-menu", (e) =>
    receivedFull.push({
      x: e.x,
      y: e.y,
      ...(e.selectionText ? { selectionText: e.selectionText } : {}),
    }));
  wk.emitRaw("context-menu", { x: 100, y: 120, isEditable: false });
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  assertEquals(received, [{ x: 100, y: 120 }]);
  assertEquals(receivedFull, [{
    x: 100,
    y: 120,
    selectionText: "selected from shadow dom",
  }]);
  await wkView.close();

  // CEF path: keeps contextMenu: "app" and emits directly without shim evaluate.
  const cef = makeHarness({
    supported: true,
    capture: true,
    evaluate: true,
    zOrder: true,
    forwardKeys: true,
    contextMenu: true,
    engines: ["cef"],
  });
  const cefEngine = createNativeEngine(cef.views, {
    supported: true,
    capture: true,
    evaluate: true,
    zOrder: true,
    forwardKeys: true,
    contextMenu: true,
    engines: ["cef"],
  });
  const cefView = await cefEngine.mount(
    {} as HTMLElement,
    "https://youtube.com",
  );
  assertEquals(cef.createdOpts[0].contextMenu, "app");
  assertEquals(cef.evals.length, 0);
  const cefReceived: { x: number; y: number }[] = [];
  cefView.on("context-menu", (e) => cefReceived.push({ x: e.x, y: e.y }));
  cef.emitRaw("context-menu", { x: 42, y: 84, isEditable: false });
  await Promise.resolve();
  await Promise.resolve();
  assertEquals(cefReceived, [{ x: 42, y: 84 }]);
  await cefView.close();
});
