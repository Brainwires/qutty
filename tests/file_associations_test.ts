// Tests for OS default document opener & file associations:
// - pure format registry, file classification & parent directory (lib/file-associations.ts)
// - macOS Info.plist CFBundleDocumentTypes XML merging (including idempotency)
// - incoming OS file routing & CLI arg extraction (desktop/open-file.ts)
// - cross-platform FileAssociationsService on macOS, Linux, and Windows (desktop/file-associations.ts)
// - DockCommand `{ openFile }` dispatch (app/use-dock-commands.ts)

import { assert, assertEquals } from "@std/assert";
import {
  ALL_ASSOCIATED_MIME_TYPES,
  ALL_FILE_ASSOCIATION_GROUP_IDS,
  classifyOpenedFile,
  createDemoFileAssociations,
  FILE_ASSOCIATION_GROUPS,
  fileAssociationsSummary,
  formatHandlerName,
  isQuttyHandlerId,
  mergeMacosDocumentTypesPlist,
  parentDirectoryOf,
  parseOpenedFileTarget,
  parseRegQueryValue,
  parseXdgMimeDefault,
  QUTTY_APP_ID,
  QUTTY_LINUX_DESKTOP,
  QUTTY_WINDOWS_PROGID,
  setAssociationsOutcomeText,
} from "../lib/file-associations.ts";
import {
  FileAssociationsService,
  findMacosQuttyApp,
  type MacosUtiBridge,
} from "../desktop/file-associations.ts";
import {
  extractLaunchFilePaths,
  fileUrlToLocalPath,
  installDesktopOpenFileListeners,
  openLocalFile,
} from "../desktop/open-file.ts";
import { runDockCommands } from "../app/use-dock-commands.ts";
import type { DockCommand } from "../desktop/dock-menu.ts";

Deno.test("file associations: format groups cover .txt, .md, source code, .html/.htm and data/hex", () => {
  assertEquals(ALL_FILE_ASSOCIATION_GROUP_IDS, [
    "text",
    "markdown",
    "source",
    "web",
    "data",
  ]);
  const allExts = new Set(FILE_ASSOCIATION_GROUPS.flatMap((g) => g.extensions));
  for (
    const ext of [
      "txt",
      "md",
      "markdown",
      "ts",
      "tsx",
      "js",
      "json",
      "yaml",
      "toml",
      "rs",
      "py",
      "go",
      "html",
      "htm",
      "svg",
      "csv",
      "wasm",
    ]
  ) {
    assert(allExts.has(ext), `missing extension .${ext}`);
  }
  assert(ALL_ASSOCIATED_MIME_TYPES.includes("text/plain"));
  assert(ALL_ASSOCIATED_MIME_TYPES.includes("text/markdown"));
  assert(ALL_ASSOCIATED_MIME_TYPES.includes("text/html"));
  assert(ALL_ASSOCIATED_MIME_TYPES.includes("application/json"));
});

Deno.test("file associations: classifyOpenedFile picks appropriate built-in Editor mode", () => {
  assertEquals(classifyOpenedFile("/tmp/README.md"), {
    groupId: "markdown",
    editorMode: "markdown-preview",
    isHtml: false,
  });
  assertEquals(classifyOpenedFile("/tmp/notes.txt"), {
    groupId: "text",
    editorMode: "code",
    isHtml: false,
  });
  assertEquals(classifyOpenedFile("/tmp/src/main.ts"), {
    groupId: "source",
    editorMode: "code",
    isHtml: false,
  });
  assertEquals(classifyOpenedFile("/tmp/index.html"), {
    groupId: "web",
    editorMode: "code",
    isHtml: true,
  });
  assertEquals(classifyOpenedFile("/tmp/module.wasm"), {
    groupId: "data",
    editorMode: "hex",
    isHtml: false,
  });
  assertEquals(classifyOpenedFile("/tmp/Makefile"), {
    groupId: null,
    editorMode: "code",
    isHtml: false,
  });
});

Deno.test("file associations: parentDirectoryOf handles POSIX and Windows paths", () => {
  assertEquals(
    parentDirectoryOf("/Users/dev/project/README.md"),
    "/Users/dev/project",
  );
  assertEquals(parentDirectoryOf("/README.md"), "/");
  assertEquals(parentDirectoryOf("C:\\Users\\dev\\a.txt"), "C:\\Users\\dev");
  assertEquals(parentDirectoryOf("C:\\a.txt"), "C:\\");
  assertEquals(parentDirectoryOf("README.md"), undefined);
});

Deno.test("file associations: handler name formatting and OS parsers", () => {
  assert(isQuttyHandlerId(QUTTY_APP_ID));
  assert(isQuttyHandlerId(QUTTY_LINUX_DESKTOP));
  assert(isQuttyHandlerId(QUTTY_WINDOWS_PROGID));
  assert(!isQuttyHandlerId("com.apple.TextEdit"));
  assertEquals(formatHandlerName("com.apple.TextEdit"), "TextEdit");
  assertEquals(formatHandlerName("com.microsoft.VSCode"), "VS Code");
  assertEquals(formatHandlerName("org.qutty.Qutty"), "Qutty");
  assertEquals(
    formatHandlerName("org.gnome.TextEditor.desktop"),
    "GNOME Text Editor",
  );
  assertEquals(formatHandlerName("custom-app.desktop"), "Custom-app");

  assertEquals(
    parseXdgMimeDefault("org.qutty.Qutty.desktop\n"),
    "org.qutty.Qutty.desktop",
  );
  assertEquals(parseXdgMimeDefault("\n"), null);

  const regOut = [
    "",
    "HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\.md\\UserChoice",
    "    Hash    REG_SZ    abc123",
    "    ProgId    REG_SZ    Qutty.Document",
    "",
  ].join("\r\n");
  assertEquals(parseRegQueryValue(regOut, "ProgId"), "Qutty.Document");
  assertEquals(parseRegQueryValue(regOut, "Missing"), null);
});

Deno.test("file associations: mergeMacosDocumentTypesPlist adds, preserves existing, and is idempotent", () => {
  const barePlist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
\t<key>CFBundleIdentifier</key>
\t<string>org.qutty.Qutty</string>
</dict>
</plist>
`;
  const once = mergeMacosDocumentTypesPlist(barePlist);
  assert(once.includes("<key>CFBundleDocumentTypes</key>"));
  assert(once.includes("<string>Qutty Plain Text Document</string>"));
  assert(once.includes("<string>Qutty Markdown Document</string>"));
  assert(once.includes("<string>net.daringfireball.markdown</string>"));
  assert(once.includes("<string>Qutty Source Code Document</string>"));
  assert(once.includes("<string>Qutty Web Document</string>"));
  assert(once.includes("<string>Qutty Data &amp; Hex Document</string>"));
  // Idempotent on second merge.
  const twice = mergeMacosDocumentTypesPlist(once);
  assertEquals(
    twice.split("<string>Qutty Markdown Document</string>").length - 1,
    1,
  );

  // Preserves existing Denext webBrowser document type entry.
  const withExisting = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
\t<key>CFBundleDocumentTypes</key>
\t<array>
\t\t<dict>
\t\t\t<key>CFBundleTypeName</key>
\t\t\t<string>HTML Document</string>
\t\t</dict>
\t</array>
</dict>
</plist>
`;
  const merged = mergeMacosDocumentTypesPlist(withExisting);
  assert(merged.includes("<string>HTML Document</string>"));
  assert(merged.includes("<string>Qutty Plain Text Document</string>"));
});

Deno.test("file associations: findMacosQuttyApp detects running .app or installed app", async () => {
  assertEquals(
    await findMacosQuttyApp(
      "/Applications/Qutty.app/Contents/MacOS/Qutty",
      "/Users/test",
      () => Promise.resolve(false),
    ),
    "/Applications/Qutty.app",
  );
  assertEquals(
    await findMacosQuttyApp(
      "/usr/local/bin/deno",
      "/Users/test",
      (p) => Promise.resolve(p === "/Users/test/Applications/Qutty.app"),
    ),
    "/Users/test/Applications/Qutty.app",
  );
  assertEquals(
    await findMacosQuttyApp(
      "/usr/local/bin/deno",
      "/Users/test",
      () => Promise.resolve(false),
    ),
    null,
  );
});

Deno.test("file associations: FileAssociationsService works on macOS (unpackaged & packaged)", async () => {
  const handlers = new Map<string, string>([
    ["public.plain-text", "com.apple.TextEdit"],
    ["public.log", "com.apple.TextEdit"],
    ["net.daringfireball.markdown", "com.microsoft.VSCode"],
    ["public.markdown", "com.microsoft.VSCode"],
  ]);
  const registeredBundles: string[] = [];
  let bundlePath: string | null = null;
  const macos: MacosUtiBridge = {
    getDefaultHandler: (uti) => handlers.get(uti) ?? null,
    setDefaultHandler: (uti, id) => {
      handlers.set(uti, id);
      return 0;
    },
    appBundlePath: () => Promise.resolve(bundlePath),
    registerBundle: (p) => {
      registeredBundles.push(p);
      return Promise.resolve();
    },
  };
  const svc = new FileAssociationsService({
    os: "darwin",
    macos,
    runner: { run: () => Promise.resolve({ code: 0, out: "" }) },
  });

  // Unpackaged run: reads current defaults, reports canSet=false with reason.
  const unpackaged = await svc.status();
  assertEquals(unpackaged.platform, "darwin");
  assertEquals(unpackaged.canSet, false);
  assert(unpackaged.reason?.includes("Qutty.app"));
  assertEquals(unpackaged.groups[0].currentHandler, "TextEdit");
  assertEquals((await svc.set(["markdown"])).result, "not-supported");

  // Packaged run: registers bundle and sets requested UTIs.
  bundlePath = "/Applications/Qutty.app";
  const res = await svc.set(["text", "markdown"]);
  assertEquals(res.result, "ok");
  assertEquals(registeredBundles, ["/Applications/Qutty.app"]);
  assertEquals(res.status.groups.find((g) => g.id === "text")?.isDefault, true);
  assertEquals(
    res.status.groups.find((g) => g.id === "markdown")?.isDefault,
    true,
  );
  assertEquals(res.status.allDefault, false);
  assert(fileAssociationsSummary(res.status).includes("2 of 5"));
});

Deno.test("file associations: FileAssociationsService works on Linux via xdg-mime", async () => {
  const defaults = new Map<string, string>([
    ["text/plain", "org.gnome.TextEditor.desktop"],
    ["text/markdown", "code.desktop"],
    ["text/x-markdown", "code.desktop"],
  ]);
  const calls: string[][] = [];
  const svc = new FileAssociationsService({
    os: "linux",
    find: (name) =>
      Promise.resolve(name === "xdg-mime" ? "/usr/bin/xdg-mime" : undefined),
    runner: {
      run: (cmd, args) => {
        calls.push([cmd, ...args]);
        if (args[0] === "query" && args[1] === "default") {
          return Promise.resolve({
            code: 0,
            out: (defaults.get(args[2]) ?? "") + "\n",
          });
        }
        if (args[0] === "default") {
          const desktop = args[1];
          for (const mime of args.slice(2)) defaults.set(mime, desktop);
          return Promise.resolve({ code: 0, out: "" });
        }
        return Promise.resolve({ code: 1, out: "" });
      },
    },
  });

  const before = await svc.status();
  assertEquals(before.platform, "linux");
  assertEquals(before.canSet, true);
  assertEquals(
    before.groups.find((g) => g.id === "text")?.currentHandler,
    "GNOME Text Editor",
  );

  const after = await svc.set(["markdown"]);
  assertEquals(after.result, "ok");
  assertEquals(
    after.status.groups.find((g) => g.id === "markdown")?.isDefault,
    true,
  );
  assert(
    calls.some((c) =>
      c[1] === "default" && c[2] === QUTTY_LINUX_DESKTOP &&
      c.includes("text/markdown")
    ),
  );
});

Deno.test("file associations: FileAssociationsService works on Windows via reg.exe + Settings", async () => {
  const regAdds: string[][] = [];
  let openedSettings = false;
  const svc = new FileAssociationsService({
    os: "windows",
    execPath: "C:\\Program Files\\Qutty\\Qutty.exe",
    find: (name) => Promise.resolve(name === "reg.exe" ? "reg.exe" : undefined),
    openWindowsSettings: () => {
      openedSettings = true;
    },
    runner: {
      run: (_cmd, args) => {
        if (args[0] === "query") {
          if (args[1].includes("\\.txt\\")) {
            return Promise.resolve({
              code: 0,
              out: "    ProgId    REG_SZ    txtfile\r\n",
            });
          }
          return Promise.resolve({ code: 1, out: "" });
        }
        if (args[0] === "add") {
          regAdds.push(args);
          return Promise.resolve({ code: 0, out: "" });
        }
        return Promise.resolve({ code: 1, out: "" });
      },
    },
  });

  const st = await svc.status();
  assertEquals(st.platform, "windows");
  assertEquals(st.canSet, true);
  assertEquals(
    st.groups.find((g) => g.id === "text")?.currentHandler,
    "Notepad",
  );

  const res = await svc.set(["text", "markdown"]);
  assertEquals(res.result, "settings-opened");
  assertEquals(openedSettings, true);
  assert(setAssociationsOutcomeText(res).includes("Settings → Default apps"));
  assert(
    regAdds.some((a) =>
      a[1] ===
        `HKCU\\Software\\Classes\\${QUTTY_WINDOWS_PROGID}\\shell\\open\\command`
    ),
  );
  assert(
    regAdds.some((a) =>
      a[1] === "HKCU\\Software\\Classes\\.md\\OpenWithProgids"
    ),
  );
  assert(
    regAdds.some((a) => a[1] === "HKCU\\Software\\RegisteredApplications"),
  );
});

Deno.test("file associations: extractLaunchFilePaths, fileUrlToLocalPath, and openLocalFile", async () => {
  assertEquals(
    fileUrlToLocalPath("file:///Users/dev/hello%20world.md", "darwin"),
    "/Users/dev/hello world.md",
  );
  assertEquals(
    fileUrlToLocalPath("file:///C:/Users/dev/readme.md", "windows"),
    "C:\\Users\\dev\\readme.md",
  );
  assertEquals(
    fileUrlToLocalPath("https://example.com/a.html", "darwin"),
    null,
  );

  assertEquals(
    extractLaunchFilePaths(
      [
        "--new-window",
        "https://qutty.org",
        "notes.md",
        "file:///tmp/a%20b.txt",
        "--",
        "-weird-name.txt",
      ],
      "/work/proj",
      { os: "darwin", home: "/Users/dev" },
    ),
    ["/work/proj/notes.md", "/tmp/a b.txt", "/work/proj/-weird-name.txt"],
  );

  // openLocalFile routes existing documents to the frontmost non-private window and refuses installers.
  const pushed: { window: string; command: DockCommand }[] = [];
  const shown: string[] = [];
  const deps = {
    registry: {
      focusOrder: () => ["w1"],
      workspaceOfWindow: (id: string) => id === "w1" ? "main" : undefined,
      isPrivateWindow: () => false,
    },
    windows: {
      list: () => [{ id: "w1", kind: "normal" as const }],
      order: () => ({ ids: ["w1"] }),
      get: () => undefined,
    } as unknown as Parameters<typeof openLocalFile>[1]["windows"],
    showWorkspace: (id: string) => {
      shown.push(id);
    },
    newWindow: () => "w2",
    commands: {
      push: (window: string, command: DockCommand) => {
        pushed.push({ window, command });
      },
    },
    stat: (p: string) =>
      Promise.resolve(
        p.endsWith("missing.md") ? null : { isFile: true, mode: 0o755 },
      ),
  };

  // Allows opening executable scripts for editing (Qutty never executes them).
  assertEquals(await openLocalFile("/work/deploy.sh", deps), true);
  assertEquals(shown, ["main"]);
  assertEquals(pushed, [{
    window: "w1",
    command: { openFile: "/work/deploy.sh" },
  }]);

  // Refuses missing files and binary installers.
  assertEquals(await openLocalFile("/work/missing.md", deps), false);
  assertEquals(await openLocalFile("/work/setup.exe", deps), false);
  assertEquals(await openLocalFile("/work/Qutty.dmg", deps), false);
});

Deno.test("file associations: demo backend & runDockCommands openFile dispatch", async () => {
  const demo = createDemoFileAssociations();
  assertEquals((await demo.status()).allDefault, false);
  const res = await demo.set(ALL_FILE_ASSOCIATION_GROUP_IDS);
  assertEquals(res.result, "ok");
  assertEquals(res.status.allDefault, true);
  assert(fileAssociationsSummary(res.status).includes("all supported"));

  const openedFiles: string[] = [];
  const openedUrls: string[] = [];
  runDockCommands(
    [{ openFile: "/tmp/README.md" }, { openUrl: "https://qutty.org" }],
    {
      newTerminal: () => {},
      agentChat: () => {},
      codexChat: () => {},
      agentTerminal: () => {},
      openUrl: (u) => openedUrls.push(u),
      openFile: (p) => openedFiles.push(p),
    },
    true, // even while a modal is open, OS-opened files and URLs are not dropped
  );
  assertEquals(openedFiles, ["/tmp/README.md"]);
  assertEquals(openedUrls, ["https://qutty.org"]);
});

Deno.test("file associations: macOS ignores unregistered alias UTIs (e.g. public.markdown)", async () => {
  // On macOS, `net.daringfireball.markdown` is registered while `public.markdown` returns null / -50.
  const registered = new Map<string, string>([
    ["net.daringfireball.markdown", "com.microsoft.VSCode"],
  ]);
  const macos: MacosUtiBridge = {
    getDefaultHandler: (uti) => registered.get(uti) ?? null,
    setDefaultHandler: (uti, id) => {
      if (!registered.has(uti)) return -50; // paramErr for unregistered alias UTI
      registered.set(uti, id);
      return 0;
    },
    appBundlePath: () => Promise.resolve("/Applications/Qutty.app"),
    registerBundle: () => Promise.resolve(),
  };
  const svc = new FileAssociationsService({
    os: "darwin",
    macos,
    runner: { run: () => Promise.resolve({ code: 0, out: "" }) },
  });

  const before = await svc.status();
  const mdBefore = before.groups.find((g) => g.id === "markdown")!;
  assertEquals(mdBefore.isDefault, false);
  assertEquals(mdBefore.currentHandler, "VS Code");

  const res = await svc.set(["markdown"]);
  assertEquals(res.result, "ok");
  const mdAfter = res.status.groups.find((g) => g.id === "markdown")!;
  assertEquals(mdAfter.isDefault, true);
  assertEquals(mdAfter.partial, false);
  assertEquals(mdAfter.currentHandler, "Qutty");
});

Deno.test("file associations: parseOpenedFileTarget handles dot-dirs, file:// URLs, percent-encoding, and #L fragments", () => {
  assertEquals(
    parseOpenedFileTarget(
      "file:///Users/nightness/.gemini/antigravity-cli/brain/574d381e/cnsa2_launch_kit.md",
    ),
    {
      path:
        "/Users/nightness/.gemini/antigravity-cli/brain/574d381e/cnsa2_launch_kit.md",
    },
  );
  assertEquals(
    parseOpenedFileTarget(
      "file:///Users/dev/My%20Docs/notes.md#L42-L55",
    ),
    { path: "/Users/dev/My Docs/notes.md", line: 42 },
  );
  assertEquals(
    parseOpenedFileTarget("/Users/dev/.config/app.md#L12"),
    { path: "/Users/dev/.config/app.md", line: 12 },
  );
  assertEquals(parseOpenedFileTarget("   "), null);
});

Deno.test("file associations: installDesktopOpenFileListeners routes cold-start launchUrls/launchFiles, local-host file:// URLs, and runtime events", () => {
  const target = Object.assign(new EventTarget(), {
    launchUrls: [
      "file://Joshs-Mac-Mini.lan/Users/nightness/.gemini/antigravity-cli/brain/574d381e/cnsa2_launch_kit.md",
      "https://qutty.org",
    ],
    launchFiles: ["/Users/nightness/README.md"],
  });
  const seen: string[] = [];
  const off = installDesktopOpenFileListeners(
    target,
    (p) => seen.push(p),
    "darwin",
  );
  // Cold-start `file://` URL (with macOS Bonjour/LAN hostname) and `launchFiles` are replayed immediately.
  assertEquals(seen, [
    "/Users/nightness/.gemini/antigravity-cli/brain/574d381e/cnsa2_launch_kit.md",
    "/Users/nightness/README.md",
  ]);
  // Remote domain hostnames are still rejected on POSIX.
  assertEquals(
    fileUrlToLocalPath("file://example.com/etc/passwd", "darwin"),
    null,
  );
  assertEquals(
    fileUrlToLocalPath(
      "file://Joshs-Mac-Mini.local/Users/nightness/doc.md",
      "darwin",
    ),
    "/Users/nightness/doc.md",
  );
  target.dispatchEvent(
    new CustomEvent("openfile", {
      detail: {
        path:
          "/Users/nightness/.gemini/antigravity-cli/brain/574d381e/cnsa2_launch_kit.md",
      },
    }),
  );
  target.dispatchEvent(
    new CustomEvent("openurl", {
      detail: {
        url:
          "file:///Users/nightness/.gemini/antigravity-cli/brain/574d381e/cnsa2_launch_kit.md#L10-L20",
      },
    }),
  );
  // Regular http(s) URLs are ignored here (handled by openWebLink).
  target.dispatchEvent(
    new CustomEvent("openurl", { detail: { url: "https://qutty.org" } }),
  );
  assertEquals(seen.length, 4);
  off();
  target.dispatchEvent(
    new CustomEvent("openfile", { detail: { path: "/tmp/after-off.md" } }),
  );
  assertEquals(seen.length, 4);
});
