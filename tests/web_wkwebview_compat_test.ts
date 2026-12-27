import { assertEquals, assertStringIncludes } from "@std/assert";
import {
  usesWkWebViewCompatShim,
  WKWEBVIEW_COMPAT_CSS,
  WKWEBVIEW_COMPAT_INSTALL_SCRIPT,
  WKWEBVIEW_COMPAT_STYLE_ID,
} from "../lib/web/wkwebview-compat.ts";
import {
  createNativeEngine,
  type NativeCapabilities,
  type NativeWebViews,
  type RawWebView,
} from "../lib/web/native-engine.ts";

Deno.test("usesWkWebViewCompatShim enables only on wkwebview with evaluate", () => {
  assertEquals(
    usesWkWebViewCompatShim({ evaluate: true, engines: ["wkwebview"] }),
    true,
  );
  assertEquals(
    usesWkWebViewCompatShim({ evaluate: false, engines: ["wkwebview"] }),
    false,
  );
  assertEquals(
    usesWkWebViewCompatShim({ evaluate: true, engines: ["cef"] }),
    false,
  );
  assertEquals(
    usesWkWebViewCompatShim({ evaluate: true, engines: ["webview2"] }),
    false,
  );
  assertEquals(
    usesWkWebViewCompatShim({ evaluate: true, engines: ["webkitgtk"] }),
    false,
  );
  assertEquals(usesWkWebViewCompatShim({ evaluate: true }), false);
});

Deno.test("WKWEBVIEW_COMPAT_CSS covers YouTube search textarea, popup/chip scrollbars, and YouTube Music dark color-scheme", () => {
  assertStringIncludes(WKWEBVIEW_COMPAT_CSS, "yt-searchbox textarea");
  assertStringIncludes(
    WKWEBVIEW_COMPAT_CSS,
    "textarea.ytSearchboxComponentInput",
  );
  assertStringIncludes(WKWEBVIEW_COMPAT_CSS, "scrollbar-width: none");
  assertStringIncludes(WKWEBVIEW_COMPAT_CSS, "::-webkit-scrollbar");
  assertStringIncludes(WKWEBVIEW_COMPAT_CSS, "ytmusic-menu-popup-renderer");
  assertStringIncludes(WKWEBVIEW_COMPAT_CSS, "ytmusic-chip-cloud-renderer");
  assertStringIncludes(WKWEBVIEW_COMPAT_CSS, "ytd-popup-container");
  assertStringIncludes(WKWEBVIEW_COMPAT_CSS, "html[dark][darker-dark-theme]");
  assertStringIncludes(WKWEBVIEW_COMPAT_CSS, "html:has(ytmusic-app)");
  assertStringIncludes(WKWEBVIEW_COMPAT_CSS, "color-scheme: dark;");
});

Deno.test("WKWEBVIEW_COMPAT_INSTALL_SCRIPT injects style once and is idempotent", () => {
  const appended: Array<
    { id: string; textContent: string; sheet: object | null; removed: boolean }
  > = [];
  const doc = {
    getElementById(id: string) {
      return appended.find((n) => !n.removed && n.id === id) ?? null;
    },
    createElement(tag: string) {
      assertEquals(tag, "style");
      const node = {
        id: "",
        textContent: "",
        sheet: {} as object | null,
        removed: false,
        remove() {
          node.removed = true;
        },
      };
      return node;
    },
    head: {
      appendChild(node: (typeof appended)[number]) {
        appended.push(node);
      },
    },
    documentElement: null,
    adoptedStyleSheets: [] as unknown[],
  };
  const win: Record<string, unknown> = {};
  const run = () =>
    new Function(
      "window",
      "document",
      `return ${WKWEBVIEW_COMPAT_INSTALL_SCRIPT}`,
    )(
      win,
      doc,
    );

  assertEquals(run(), true);
  assertEquals(appended.length, 1);
  assertEquals(appended[0].id, WKWEBVIEW_COMPAT_STYLE_ID);
  assertEquals(appended[0].textContent, WKWEBVIEW_COMPAT_CSS);

  // Second invocation is a no-op.
  assertEquals(run(), true);
  assertEquals(appended.length, 1);
});

Deno.test("WKWEBVIEW_COMPAT_INSTALL_SCRIPT falls back to adoptedStyleSheets under strict CSP", () => {
  const appended: Array<
    { id: string; textContent: string; sheet: object | null; removed: boolean }
  > = [];
  class FakeSheet {
    css = "";
    replaceSync(text: string) {
      this.css = text;
    }
  }
  const dataset: Record<string, string> = {};
  const doc = {
    getElementById() {
      return null;
    },
    createElement() {
      const node = {
        id: "",
        textContent: "",
        // Simulate CSP blocking inline <style> sheet parsing.
        sheet: null as object | null,
        removed: false,
        remove() {
          node.removed = true;
        },
      };
      return node;
    },
    head: {
      appendChild(node: (typeof appended)[number]) {
        appended.push(node);
      },
    },
    documentElement: { dataset },
    adoptedStyleSheets: [] as FakeSheet[],
  };
  const win: Record<string, unknown> = {};
  const run = () =>
    new Function(
      "window",
      "document",
      "CSSStyleSheet",
      `return ${WKWEBVIEW_COMPAT_INSTALL_SCRIPT}`,
    )(win, doc, FakeSheet);

  assertEquals(run(), true);
  assertEquals(appended[0].removed, true);
  assertEquals(doc.adoptedStyleSheets.length, 1);
  assertEquals(doc.adoptedStyleSheets[0].css, WKWEBVIEW_COMPAT_CSS);
  assertEquals(dataset.quttyWkCompatAdopted, "1");

  // Second invocation is a no-op once adopted.
  assertEquals(run(), true);
  assertEquals(doc.adoptedStyleSheets.length, 1);
});

Deno.test("NativeEngine installs WKWebView compat shim on mount/url/load only on wkwebview", async () => {
  const runFor = async (engines: NativeCapabilities["engines"]) => {
    const evals: string[] = [];
    const handlers = new Map<string, Set<(ev: unknown) => void>>();
    const caps: NativeCapabilities = {
      supported: true,
      capture: true,
      evaluate: true,
      zOrder: true,
      forwardKeys: true,
      contextMenu: true,
      engines,
    };
    const views: NativeWebViews = {
      capabilities: () => Promise.resolve(caps),
      create: () =>
        Promise.resolve(
          {
            setBounds: () => Promise.resolve(),
            setVisible: () => Promise.resolve(),
            navigate: () => Promise.resolve(),
            back: () => Promise.resolve(),
            forward: () => Promise.resolve(),
            reload: () => Promise.resolve(),
            stop: () => Promise.resolve(),
            focus: () => Promise.resolve(),
            blur: () => Promise.resolve(),
            state: () =>
              Promise.resolve({
                url: "https://youtube.com",
                title: "YouTube",
                load: "complete" as const,
                canGoBack: false,
                canGoForward: false,
              }),
            capture: () => Promise.resolve(new Blob()),
            evaluate: <T>(script: string) => {
              evals.push(script);
              return Promise.resolve(true as T);
            },
            setZOrder: () => Promise.resolve(),
            setForwardKeys: () => Promise.resolve(),
            setZoom: () => Promise.resolve(),
            getZoom: () => Promise.resolve(1),
            find: () => Promise.resolve(),
            stopFind: () => Promise.resolve(),
            print: () => Promise.resolve(),
            openDevTools: () => Promise.resolve(),
            setPermissionRequestHandler: () => {},
            on: (event: string, fn: (ev: unknown) => void) => {
              let set = handlers.get(event);
              if (!set) {
                set = new Set();
                handlers.set(event, set);
              }
              set.add(fn);
              return () => set?.delete(fn);
            },
            close: () => Promise.resolve(),
          } as unknown as RawWebView,
        ),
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
    const engine = createNativeEngine(views, caps);
    const view = await engine.mount({} as HTMLElement, "https://youtube.com");
    for (const fn of handlers.get("load") ?? []) {
      fn({ state: "complete", url: "https://youtube.com" });
    }
    await view.close();
    return evals;
  };

  const wkEvals = await runFor(["wkwebview"]);
  assertEquals(
    wkEvals.filter((s) => s === WKWEBVIEW_COMPAT_INSTALL_SCRIPT).length,
    2,
  );

  const cefEvals = await runFor(["cef"]);
  assertEquals(cefEvals.length, 0);
});
