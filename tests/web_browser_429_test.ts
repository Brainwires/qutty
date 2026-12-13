import { assert, assertEquals, assertRejects } from "@std/assert";
import type {
  CreateWebViewOptions,
  WebViewEventMap as DenextEvents,
  WebViewPrivacyPolicyOptions,
} from "denext/desktop/window";
import {
  fileUrlLabel,
  isLocalHtmlFileUrl,
  localHtmlFilePath,
  localPathToFileUrl,
  parseLocalHtmlFileUrl,
  readAccessUrlForFile,
} from "../lib/web/file-url.ts";
import {
  certificateCommonName,
  certificateIssuerName,
  certValidityStatus,
  formatCertDate,
  formatCertErrorReason,
  formatProcessMemory,
  parseDistinguishedName,
  securityBadgeOf,
} from "../lib/web/security.ts";
import { bytesToBase64, suggestedPdfFilename } from "../lib/web/pdf.ts";
import { DEFAULT_LINKS, sanitizeLinks } from "../lib/links.ts";
import { addressToUrl, hostLabel, sanitizeWebPage } from "../lib/web/url.ts";
import {
  canEmbedNatively,
  createNativeEngine,
  type NativeCapabilities,
  type NativeWebViews,
  type RawWebView,
} from "../lib/web/native-engine.ts";

// ---------------------------------------------------------------------------
// 1. Native file:// HTML URLs
// ---------------------------------------------------------------------------

Deno.test("file-url: parses local HTML file:// URLs and rejects non-HTML or remote", () => {
  assertEquals(
    parseLocalHtmlFileUrl("file:///Users/alice/site/index.html")?.href,
    "file:///Users/alice/site/index.html",
  );
  assertEquals(
    parseLocalHtmlFileUrl("file://localhost/Users/alice/site/page.htm")?.href,
    "file:///Users/alice/site/page.htm",
  );
  assertEquals(
    parseLocalHtmlFileUrl("file:///C:/Users/alice/docs/guide.xhtml")?.href,
    "file:///C:/Users/alice/docs/guide.xhtml",
  );
  assert(isLocalHtmlFileUrl("file:///tmp/demo/index.html"));

  // Security refusals: system files, non-HTML, remote hosts, directories, NULs.
  for (
    const bad of [
      "file:///etc/passwd",
      "file://localhost/etc/passwd",
      "file:///Users/alice/secret.txt",
      "file:///Users/alice/site/",
      "file://evil.example/index.html",
      "file:///Users/alice/index.html\0.txt",
      "https://example.com/index.html",
      "javascript:alert(1)",
      "",
    ]
  ) {
    assertEquals(parseLocalHtmlFileUrl(bad), null, `should reject ${bad}`);
  }
});

Deno.test("file-url: converts POSIX & Windows paths to file:// URLs and back", () => {
  const posix = localPathToFileUrl("/Users/alice/my site/index.html");
  assertEquals(posix, "file:///Users/alice/my%20site/index.html");
  assertEquals(localHtmlFilePath(posix!), "/Users/alice/my site/index.html");
  assertEquals(fileUrlLabel(posix!), "index.html");

  const win = localPathToFileUrl("C:\\Users\\alice\\My Docs\\report.htm");
  assertEquals(win, "file:///C:/Users/alice/My%20Docs/report.htm");
  assertEquals(localHtmlFilePath(win!), "C:/Users/alice/My Docs/report.htm");

  // Non-HTML or relative paths are refused.
  assertEquals(localPathToFileUrl("relative/index.html"), null);
  assertEquals(localPathToFileUrl("/etc/passwd"), null);
});

Deno.test("file-url: readAccessUrlForFile scopes to parent dir and never widens to root/home", () => {
  assertEquals(
    readAccessUrlForFile("file:///Users/alice/projects/site/index.html"),
    "file:///Users/alice/projects/site/",
  );
  assertEquals(
    readAccessUrlForFile(
      "file:///Users/alice/projects/site/index.html?x=1#top",
    ),
    "file:///Users/alice/projects/site/",
  );
  // Shallow or root dirs fall back to the file itself, never directory-wide read access!
  assertEquals(
    readAccessUrlForFile("file:///index.html"),
    "file:///index.html",
  );
  assertEquals(
    readAccessUrlForFile("file:///Users/alice/index.html"),
    "file:///Users/alice/index.html",
  );
  assertEquals(
    readAccessUrlForFile("file:///tmp/index.html"),
    "file:///tmp/index.html",
  );
  assertEquals(
    readAccessUrlForFile("file:///C:/index.html"),
    "file:///C:/index.html",
  );
  assertEquals(
    readAccessUrlForFile("file:///C:/Users/alice/index.html"),
    "file:///C:/Users/alice/index.html",
  );
  assertEquals(
    readAccessUrlForFile("file:///C:/Users/alice/site/index.html"),
    "file:///C:/Users/alice/site/",
  );
});

Deno.test("file-url: addressToUrl, hostLabel, sanitizeWebPage accept HTML file:// and reject /etc/passwd", () => {
  assertEquals(
    addressToUrl("file:///Users/alice/site/index.html"),
    "file:///Users/alice/site/index.html",
  );
  assertEquals(addressToUrl("file:///etc/passwd"), null);
  assertEquals(
    hostLabel("file:///Users/alice/site/report.html"),
    "report.html",
  );
  assertEquals(
    sanitizeWebPage({ url: "file:///Users/alice/site/index.html" }),
    { url: "file:///Users/alice/site/index.html" },
  );
  assertEquals(sanitizeWebPage({ url: "file:///etc/passwd" }), undefined);
});

// ---------------------------------------------------------------------------
// 2. TLS Security Indicators, Certificate Viewer & Cert Errors
// ---------------------------------------------------------------------------

Deno.test("security: parses X.509 distinguished names and validity dates", () => {
  const dn = parseDistinguishedName(
    "CN=example.com, O=Example\\, Inc., OU=Engineering, C=US",
  );
  assertEquals(dn.CN, "example.com");
  assertEquals(dn.O, "Example, Inc.");
  assertEquals(dn.OU, "Engineering");
  assertEquals(dn.C, "US");

  assertEquals(
    certificateCommonName({ subject: "CN=qutty.dev, O=Brainwires" }),
    "qutty.dev",
  );
  assertEquals(
    certificateIssuerName({ issuer: "CN=R10, O=Let's Encrypt, C=US" }),
    "Let's Encrypt",
  );

  const now = Date.UTC(2026, 11, 13);
  assertEquals(
    certValidityStatus({ validFromMs: now - 1000, validToMs: now + 1000 }, now),
    "valid",
  );
  assertEquals(
    certValidityStatus({ validFromMs: now - 5000, validToMs: now - 1000 }, now),
    "expired",
  );
  assertEquals(
    certValidityStatus({ validFromMs: now + 1000, validToMs: now + 5000 }, now),
    "not_yet_valid",
  );
  assertEquals(
    formatCertDate(Date.UTC(2026, 0, 2, 3, 4, 5)),
    "2026-01-02 03:04:05 UTC",
  );
  assertEquals(formatCertDate(undefined), "Unknown");
});

Deno.test("security: formats cert error explanations and address bar badges", () => {
  assert(
    formatCertErrorReason(["expired"]).headline.toLowerCase().includes(
      "expired",
    ),
  );
  assert(
    formatCertErrorReason(["name_mismatch"]).headline.toLowerCase().includes(
      "match",
    ),
  );
  assert(
    formatCertErrorReason(["revoked"]).headline.toLowerCase().includes(
      "revoked",
    ),
  );
  assert(
    formatCertErrorReason(["self_signed"]).headline.toLowerCase().includes(
      "trusted",
    ),
  );

  const httpsSecure = securityBadgeOf("https://example.com/", {
    state: "secure",
    protocol: "TLS 1.3",
    cipher: "TLS_AES_256_GCM_SHA384",
  });
  assertEquals(httpsSecure?.kind, "secure");
  assertEquals(httpsSecure?.icon, "lock");
  assert(httpsSecure?.detail.includes("TLS 1.3"));

  const mixed = securityBadgeOf("https://example.com/", { state: "mixed" });
  assertEquals(mixed?.kind, "mixed");
  assertEquals(mixed?.shortLabel, "Mixed");

  const httpInsecure = securityBadgeOf("http://example.com/");
  assertEquals(httpInsecure?.kind, "insecure");
  assertEquals(httpInsecure?.shortLabel, "Not secure");

  const fileBadge = securityBadgeOf("file:///Users/alice/site/index.html");
  assertEquals(fileBadge?.kind, "local-file");
  assertEquals(fileBadge?.shortLabel, "File");
  assertEquals(fileBadge?.icon, "page");

  assertEquals(formatProcessMemory(512 * 1024), "512 KB");
  assertEquals(formatProcessMemory(48 * 1024 * 1024), "48.0 MB");
  assertEquals(formatProcessMemory(undefined), null);
});

// ---------------------------------------------------------------------------
// 3. Privacy settings (3P cookie blocking + GPC) & PDF helpers
// ---------------------------------------------------------------------------

Deno.test("links: sanitizes blockThirdPartyCookies and globalPrivacyControl (default true)", () => {
  assertEquals(DEFAULT_LINKS.blockThirdPartyCookies, true);
  assertEquals(DEFAULT_LINKS.globalPrivacyControl, true);
  const off = sanitizeLinks({
    blockThirdPartyCookies: false,
    globalPrivacyControl: false,
  });
  assertEquals(off.blockThirdPartyCookies, false);
  assertEquals(off.globalPrivacyControl, false);
  const junk = sanitizeLinks({
    blockThirdPartyCookies: "yes",
    globalPrivacyControl: 1,
  });
  assertEquals(junk.blockThirdPartyCookies, true);
  assertEquals(junk.globalPrivacyControl, true);
});

Deno.test("pdf: suggests safe filenames and encodes bytes to base64", () => {
  assertEquals(
    suggestedPdfFilename("Qutty: Docs / Guide?", "https://qutty.dev/docs"),
    "Qutty Docs Guide.pdf",
  );
  assertEquals(
    suggestedPdfFilename("", "file:///Users/alice/site/report.html"),
    "report.pdf",
  );
  assertEquals(
    suggestedPdfFilename("Report.pdf", "https://example.com/"),
    "Report.pdf",
  );
  const bytes = new TextEncoder().encode("%PDF-1.7\nhello");
  assertEquals(atob(bytesToBase64(bytes)), "%PDF-1.7\nhello");
});

// ---------------------------------------------------------------------------
// 4. NativeEngine wiring for all 6 Denext 4.29.0 browser capabilities
// ---------------------------------------------------------------------------

Deno.test("native-engine 4.29.0: fileUrl, TLS/cert error, privacy policy, process lifecycle, inspectable, printToPdf", async () => {
  const createdOpts: CreateWebViewOptions[] = [];
  const privacyCalls: WebViewPrivacyPolicyOptions[] = [];
  const loadedFiles: Array<[string, string]> = [];
  const certResponses: Array<[number, boolean]> = [];
  let inspectableVal = false;
  let devToolsOpened = false;
  let terminated = false;

  const listeners = new Map<string, Set<(e: unknown) => void>>();
  const emit = <K extends keyof DenextEvents>(k: K, ev: DenextEvents[K]) => {
    for (const fn of listeners.get(k) ?? []) fn(ev);
  };

  const fakeRaw: RawWebView = {
    setBounds: () => Promise.resolve(),
    setVisible: () => Promise.resolve(),
    navigate: () => Promise.resolve(),
    loadFile: (f, r) => {
      loadedFiles.push([f, r]);
      return Promise.resolve();
    },
    back: () => Promise.resolve(),
    forward: () => Promise.resolve(),
    reload: () => Promise.resolve(),
    stop: () => Promise.resolve(),
    focus: () => Promise.resolve(),
    blur: () => Promise.resolve(),
    state: () =>
      Promise.resolve({
        url: "file:///Users/alice/site/index.html",
        title: "Local",
        load: "complete",
        canGoBack: false,
        canGoForward: false,
        zOrder: 0,
      }),
    capture: () => Promise.resolve(new Blob()),
    evaluate: <T>() => Promise.resolve(null as T),
    setZOrder: () => Promise.resolve(),
    setForwardKeys: () => Promise.resolve(),
    setZoom: () => Promise.resolve(),
    getZoom: () => Promise.resolve(1),
    find: () => Promise.resolve(),
    stopFind: () => Promise.resolve(),
    print: () => Promise.resolve(),
    openDevTools: () => {
      devToolsOpened = true;
      return Promise.resolve();
    },
    setPermissionRequestHandler: () => {},
    securityInfo: () =>
      Promise.resolve({ state: "secure", protocol: "TLS 1.3" }),
    respondToCertificateError: (id, allow) => {
      certResponses.push([id, allow]);
      return Promise.resolve();
    },
    terminate: () => {
      terminated = true;
      emit("process-terminated", { reason: "killed", exitCode: 9 });
      return Promise.resolve();
    },
    processInfo: () => Promise.resolve({ pid: 4242, memoryBytes: 32_000_000 }),
    setInspectable: (v) => {
      inspectableVal = v;
      return Promise.resolve();
    },
    isInspectable: () => Promise.resolve(inspectableVal),
    printToPdf: () =>
      Promise.resolve(new TextEncoder().encode("%PDF-1.7\nfake")),
    on: (ev, fn) => {
      let set = listeners.get(ev);
      if (!set) listeners.set(ev, set = new Set());
      set.add(fn as (e: unknown) => void);
      return () => set!.delete(fn as (e: unknown) => void);
    },
    close: () => Promise.resolve(),
  };

  const caps: NativeCapabilities = {
    supported: true,
    capture: true,
    evaluate: true,
    zOrder: true,
    forwardKeys: true,
    devTools: true,
    fileUrl: true,
    tlsInfo: true,
    certError: true,
    processLifecycle: true,
    processResponsive: true,
    processInfo: true,
    thirdPartyCookies: true,
    gpcJs: true,
    gpcHeader: true,
    inspectable: true,
    printToPdf: true,
  };

  const fakeViews: NativeWebViews = {
    capabilities: () => Promise.resolve(caps),
    create: (opts) => {
      createdOpts.push(opts);
      return Promise.resolve(fakeRaw);
    },
    attach: () => ({ detach: () => {}, relayout: () => {} }),
    focusPage: () => Promise.resolve(),
    onWindowActive: () => () => {},
    frame: () => Promise.resolve(),
    scale: () => 1,
    snapshot: () => ({
      element: {} as Node,
      ready: Promise.resolve(),
      dispose: () => {},
    }),
    setPrivacyPolicy: (opts) => {
      privacyCalls.push(opts);
      return Promise.resolve();
    },
  };

  // canEmbedNatively respects allowFileUrls and blocks /etc/passwd even when true.
  assert(
    !canEmbedNatively("file:///Users/alice/site/index.html", undefined, false),
  );
  assert(
    canEmbedNatively("file:///Users/alice/site/index.html", undefined, true),
  );
  assert(!canEmbedNatively("file:///etc/passwd", undefined, true));

  const engine = createNativeEngine(
    fakeViews,
    caps,
    "app://localhost",
    "webview:default",
  );
  assertEquals(engine.capabilities.fileUrl, true);
  assertEquals(engine.capabilities.tlsInfo, true);
  assertEquals(engine.capabilities.certError, true);
  assertEquals(engine.capabilities.processLifecycle, true);
  assertEquals(engine.capabilities.processResponsive, true);
  assertEquals(engine.capabilities.processInfo, true);
  assertEquals(engine.capabilities.thirdPartyCookies, true);
  assertEquals(engine.capabilities.gpcJs, true);
  assertEquals(engine.capabilities.gpcHeader, true);
  assertEquals(engine.capabilities.inspectable, true);
  assertEquals(engine.capabilities.printToPdf, true);

  // Set privacy policy before mounting: calls setWebViewPrivacyPolicy AND propagates to create().
  await engine.setPrivacyPolicy!({
    blockThirdPartyCookies: true,
    globalPrivacyControl: true,
  });
  assertEquals(privacyCalls, [{
    partition: "webview:default",
    blockThirdPartyCookies: true,
    globalPrivacyControl: true,
  }]);

  // Mount a local HTML file:// URL: uses fileUrl + scoped readAccessUrl + inspectable + privacy.
  const view = await engine.mount(
    {} as HTMLElement,
    "file:///Users/alice/site/index.html",
  );
  assertEquals(createdOpts.length, 1);
  assertEquals(createdOpts[0].fileUrl, "file:///Users/alice/site/index.html");
  assertEquals(createdOpts[0].readAccessUrl, "file:///Users/alice/site/");
  assertEquals(createdOpts[0].url, undefined);
  assertEquals(createdOpts[0].inspectable, true);
  assertEquals(createdOpts[0].blockThirdPartyCookies, true);
  assertEquals(createdOpts[0].globalPrivacyControl, true);

  // Navigating to another HTML file calls loadFile; /etc/passwd rejects!
  await view.navigate("file:///Users/alice/site/about.html");
  assertEquals(loadedFiles, [[
    "file:///Users/alice/site/about.html",
    "file:///Users/alice/site/",
  ]]);
  await assertRejects(() => view.navigate("file:///etc/passwd"));

  // TLS security info & certificate error event + response.
  assertEquals((await view.securityInfo!()).protocol, "TLS 1.3");
  let sawCertErr = 0;
  view.on("certificate-error", (ev) => {
    sawCertErr = ev.id;
  });
  emit("certificate-error", {
    id: 7,
    state: "requested",
    host: "expired.badssl.com",
    errors: ["expired"],
  });
  assertEquals(sawCertErr, 7);
  await view.respondToCertificateError!(7, false);
  assertEquals(certResponses, [[7, false]]);

  // Inspect Element ensures inspectable=true then opens DevTools.
  await view.openDevTools();
  assertEquals(inspectableVal, true);
  assertEquals(devToolsOpened, true);

  // Save Page as PDF returns raw PDF bytes.
  const pdf = await view.printToPdf!({ printBackground: true });
  assertEquals(new TextDecoder().decode(pdf), "%PDF-1.7\nfake");

  // Process info + responsive + process termination events.
  assertEquals((await view.processInfo!()).pid, 4242);
  let sawResponsive: boolean | null = null;
  let sawTermReason = "";
  view.on("responsive", (ev) => {
    sawResponsive = ev.responsive;
  });
  view.on("process-terminated", (ev) => {
    sawTermReason = ev.reason;
  });
  emit("responsive", { responsive: false });
  assertEquals(sawResponsive, false);
  await view.terminate!();
  assertEquals(terminated, true);
  assertEquals(sawTermReason, "killed");

  await view.close();
});
