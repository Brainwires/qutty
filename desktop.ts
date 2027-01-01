// Entry for `deno desktop` — serves the static export in `out/` inside a native window (run
// `deno task export` first, or `deno task desktop`, which exports then launches the window). The
// serve + window plumbing lives in denext's desktop runtime; pass `import.meta.url` so `out/`
// resolves relative to this entry (works from the packaged app too).
//
// Native capabilities (`denext desktop add <cap>`) are read from `desktop.capabilities` in the
// config and served through the gated bridge — default deny when `desktop` is absent; a backend
// reverse proxy is `spa.proxy`. Both arrive through `.deno-desktop/config.json`, the runtime part
// of `denext.config.ts` that every export, build and `denext desktop` command rewrites: the config
// module itself (and any plugin it imports) is never compiled into the app.
//
// Windows are views of workspaces (desktop/workspace-host.ts): a window's key is its workspace's
// id. Here: the native menus (desktop/menus.ts: Shell, View, Help) are set, Shell → New Window
// (Cmd+N) opens a fresh workspace, a Dock click with no window showing
// reopens the workspace detached last (or a fresh one), and an ended workspace's key is
// forgotten, so Reopen Closed Window, the Dock and the next launch's restored session never offer
// it again (desktop/windows.ts). The quit guard (Cmd+Q asks first when an agent is busy) is the
// `session` extension's (desktop/session.ts).
//
// Tray mode (desktop/tray.ts): the tray icon (the macOS menu bar, the Linux / Windows tray) lists
// the workspaces with terminals, reopens or focuses one, opens a new window and quits. With the
// last window closed and terminals running, the app lives there (no Dock icon on macOS). Opening
// Qutty again while it runs brings back a window: on macOS a Finder or Spotlight relaunch is the
// Dock's reopen (`onDockReopen`); on Linux and Windows the single-instance lock hands the launch to
// this one (`onSecondInstance`). Both open the same window, and the window's opening takes tray
// mode back to a regular app (the `session` extension's `followWindows`).
//
// The Dock menu (desktop/dock-menu.ts, macOS): the open workspace windows, New Window, New
// Terminal, "Claude Code (chat)", "Codex (chat)" and Reopen Closed Window ▸, set here so it works with no window
// open and outlives page reloads. On Windows its app-wide items are the taskbar button's jump list
// (desktop/jump-list.ts), where the runtime has one; its clicks are heard from here on, before the
// windows are up, since a task can start the app.
import config from "./.deno-desktop/config.json" with { type: "json" };
import { resolveDesktopCapabilities, runDesktop } from "denext/desktop";
import { workspaces } from "./desktop/workspace-host.ts";
import {
  dockReopenWindow,
  forgetEndedWorkspaces,
  reopenLastSession,
  revealStartupWindow,
  shareRuntimeWindows,
  type StartupWindowRef,
} from "./desktop/windows.ts";
import { startupKeeper } from "./desktop/layouts.ts";
import { trayIcons, trayMenu, trayMode } from "./desktop/tray.ts";
import {
  dockCommands,
  dockMenuController,
  type DockMenuHost,
} from "./desktop/dock-menu.ts";
import {
  jumpListClicks,
  jumpListHost,
  runtimeJumpList,
} from "./desktop/jump-list.ts";
import { resolveProgram } from "./desktop/pty.ts";
import { detachSelfTest } from "./desktop/selftest.ts";
import { moveSelfTest } from "./desktop/move-selftest.ts";
import { webviewSelfTest } from "./desktop/webview-selftest.ts";
import { webTrapSelfTest } from "./desktop/webtrap-selftest.ts";
import { installNativeMenus } from "./desktop/menus.ts";
import { menusSelfTest } from "./desktop/menus-selftest.ts";
import { focusKeeper } from "./desktop/focus-after-close.ts";
import { openWebLink } from "./desktop/open-url.ts";
import {
  type DesktopOpenFileEventTarget,
  extractLaunchFilePaths,
  fileUrlToLocalPath,
  installDesktopOpenFileListeners,
  openLocalFile,
} from "./desktop/open-file.ts";
import {
  cleanupBrokenWakeLaunchAgent,
  runStandaloneWakeDaemon,
  startInProcessWakeListener,
  startWakeTriggerWatcher,
  WAKE_DAEMON_ARG,
} from "./desktop/wake-daemon.ts";
import {
  cleanupBrokenSchedulerLaunchAgent,
  runHeadlessSchedulerTick,
  SCHEDULER_TICK_ARG,
} from "./desktop/scheduler.ts";
import { emitWakeTrigger } from "./desktop/voice.ts";
import { sharedTileApiServer } from "./desktop/tile-api.ts";
import {
  launchInstalledPwaById,
  startPwaLaunchWatcher,
} from "./desktop/pwa.ts";
import { extractPwaLaunchId } from "./lib/web/pwa.ts";

// Headless singleton OS wake-word daemon mode (`qutty --qutty-wake-daemon`).
// Runs with zero GUI window and exits cleanly if another singleton listener is already active.
if (Deno.args.includes(WAKE_DAEMON_ARG)) {
  await runStandaloneWakeDaemon();
  Deno.exit(0);
}

// Headless single-shot OS scheduler tick (`qutty --qutty-scheduler-tick`).
// Runs due scheduled tasks without launching the GUI window and exits cleanly.
if (Deno.args.includes(SCHEDULER_TICK_ARG)) {
  await runHeadlessSchedulerTick();
  Deno.exit(0);
}

// The Windows jump list's clicks (desktop/jump-list.ts): a task that started the app is delivered
// as soon as something listens, so listen before anything else.
const jumpList = runtimeJumpList();
if (jumpList) jumpListClicks.listen(jumpList);

const app = await runDesktop({
  importMetaUrl: import.meta.url,
  ...(await resolveDesktopCapabilities(config, { base: import.meta.url })),
  onDockReopen: () => dockReopenWindow(workspaces, app.windows),
  onSecondInstance: () => dockReopenWindow(workspaces, app.windows),
  tray: {
    ...trayIcons(Deno.build.os),
    tooltip: "Qutty",
    menu: trayMenu(workspaces.list(), Deno.build.os),
  },
});

if (!app.sidecarChild) {
  // Settings → Startup (desktop/layouts.ts): restore the windows open at the last quit (each with
  // all of its saved tabs), or open a saved layout / one empty window in the first window instead.
  // The main window starts hidden (`show: false` in denext.config.ts) with fallback defaultWidth /
  // defaultHeight so Denext restores its saved bounds and we apply any restored maximized state
  // BEFORE showing it — eliminating the visible normal-size -> maximize jump at launch.
  const mainWin = (app.windows.byKey("main") ?? app.windows.list()[0]) as
    | StartupWindowRef
    | undefined;
  void startupKeeper().decide(app.windows.lastSession().map((w) => w.key))
    .then((action) => {
      const shouldMax = (action.kind === "layout" &&
        action.layout.window.maximized === true) ||
        (action.kind === "restore" && startupKeeper().peekMaximized("main"));
      revealStartupWindow(mainWin, { maximize: shouldMax });
      if (action.kind === "restore") {
        reopenLastSession(app.windows, startupKeeper().reopenTargets());
      }
    }, (err) => {
      console.error("startup: could not restore the session", err);
      revealStartupWindow(mainWin);
    });
  forgetEndedWorkspaces(workspaces, app.windows);

  shareRuntimeWindows(app.windows);
  // A window closing hands the keyboard to the one used last (desktop/focus-after-close.ts): the
  // `session` extension follows the windows opened from now on, these were open before.
  for (const w of app.windows.list()) focusKeeper.follow(w.id, w.window);
  trayMode.install(app, workspaces);
  // Defer non-critical background watchers & CLI PATH probes slightly so the Deno event loop
  // prioritizes revealing the window, answering `session.join()`, and spawning the first webview.
  setTimeout(() => {
    // Auto-heal any legacy macOS LaunchAgent plists that pointed at the packaged `.app` binary
    // (which caused launchd to relaunch Qutty in a loop).
    void cleanupBrokenWakeLaunchAgent().catch(() => {});
    void cleanupBrokenSchedulerLaunchAgent().catch(() => {});
    // Singleton main-process wake listener & trigger watcher: shares ONE mic listener across all
    // Qutty windows and delivers each wake trigger once without ever respawning Qutty after quit.
    const handleWakeTrigger = (ev: Parameters<typeof emitWakeTrigger>[0]) => {
      dockReopenWindow(workspaces, app.windows);
      emitWakeTrigger(ev);
    };
    startWakeTriggerWatcher(handleWakeTrigger);
    startInProcessWakeListener(handleWakeTrigger);
    // Local per-user Tile API socket so `qutty tile list / inspect / call` can inspect & drive live tiles.
    void sharedTileApiServer().start().catch(() => {});
    // Watch for macOS installed PWA `.app` bundle launches while Qutty is already running.
    startPwaLaunchWatcher((id) => void launchInstalledPwaById(id));
  }, 150);
  // Qutty as the web browser (`desktop.app.webBrowser`) and default document opener: an http(s)
  // link opens in a web tile; a local `file://` URL or CLI/second-instance file path opens in a
  // built-in editor tile of the window used last, or a new window (desktop/open-url.ts,
  // desktop/open-file.ts).
  const openDeps = {
    registry: workspaces,
    windows: app.windows,
    showWorkspace: (id: string) => trayMode.showWorkspace(id),
    newWindow: () => trayMode.newWindow(),
    commands: dockCommands,
  };
  app.onOpenUrl(({ url }) => {
    const localPath = fileUrlToLocalPath(url);
    if (localPath) {
      void openLocalFile(localPath, openDeps);
      return;
    }
    void openWebLink(url, openDeps);
  });
  // Native macOS `openfile` events and `file://` `openurl` events (Denext's `onOpenUrl` filters to
  // http/https only, and tray mode has no mounted page subscribed to `onOpenFile`).
  installDesktopOpenFileListeners(
    (Deno as unknown as { desktop?: DesktopOpenFileEventTarget }).desktop,
    (path) => void openLocalFile(path, openDeps),
  );
  // Files (and `--qutty-pwa=<id>` launches) passed to a second launch.
  app.onSecondInstance(({ args, cwd }) => {
    const pwaId = extractPwaLaunchId(args);
    if (pwaId) {
      void launchInstalledPwaById(pwaId);
      return;
    }
    for (const p of extractLaunchFilePaths(args, cwd)) {
      void openLocalFile(p, openDeps);
    }
  });
  // Files (and `--qutty-pwa=<id>` launches) passed on the initial launch.
  if (!Deno.env.get("QUTTY_PTY_SELFTEST") && Deno.args.length > 0) {
    const pwaId = extractPwaLaunchId(Deno.args);
    if (pwaId) {
      void launchInstalledPwaById(pwaId);
    }
    let cwd: string | undefined;
    try {
      cwd = Deno.cwd();
    } catch { /* ignore */ }
    for (const p of extractLaunchFilePaths(Deno.args, cwd)) {
      void openLocalFile(p, openDeps);
    }
  }
  installNativeMenus(app);
  // The Dock menu (macOS; desktop/dock-menu.ts): Denext's backend Dock menu (`setDockMenu`). On
  // Windows the same items, flat, are the jump list's tasks (desktop/jump-list.ts).
  const dock: DockMenuHost | undefined = Deno.build.os === "darwin"
    ? app
    : jumpList && jumpListHost(jumpList, jumpListClicks);
  if (dock) {
    dockMenuController.install({
      dock,
      windows: app.windows,
      registry: workspaces,
      showWorkspace: (id) => trayMode.showWorkspace(id),
      newWindow: () => trayMode.newWindow(),
      commands: dockCommands,
      agentChat: async () => (await resolveProgram("claude")) !== undefined,
      codexChat: async () => (await resolveProgram("codex")) !== undefined,
    });
  }

  if (Deno.env.get("QUTTY_PTY_SELFTEST") === "detach") {
    detachSelfTest(app).then(() => Deno.exit(0), (e) => {
      console.error(`detach self-test: FAILED: ${e?.message ?? e}`);
      Deno.exit(1);
    });
  }
  // `QUTTY_PTY_SELFTEST=move`: a shell's tile moved to another window (desktop/move-selftest.ts).
  if (Deno.env.get("QUTTY_PTY_SELFTEST") === "move") {
    moveSelfTest(app).then(() => Deno.exit(0), (e) => {
      console.error(`move self-test: FAILED: ${e?.message ?? e}`);
      Deno.exit(1);
    });
  }
  // `QUTTY_PTY_SELFTEST=webview`: the native web view behind the web tiles (it needs a window).
  if (Deno.env.get("QUTTY_PTY_SELFTEST") === "webview") {
    webviewSelfTest(app).then(() => Deno.exit(0), (e) => {
      console.error(`webview self-test: FAILED: ${e?.message ?? e}`);
      Deno.exit(1);
    });
  }
  // `QUTTY_PTY_SELFTEST=webtrap`: the web API trap on Google's sign-in, diagnostics only
  // (desktop/webtrap-selftest.ts, docs/web-trap.md; it needs a window and the network).
  if (Deno.env.get("QUTTY_PTY_SELFTEST") === "webtrap") {
    webTrapSelfTest(app).then(() => Deno.exit(0), (e) => {
      console.error(`webtrap self-test: FAILED: ${e?.message ?? e}`);
      Deno.exit(1);
    });
  }
  // `QUTTY_PTY_SELFTEST=menus`: the native menu bar as the runtime gets it (run it headless).
  if (Deno.env.get("QUTTY_PTY_SELFTEST") === "menus") {
    menusSelfTest(app).then(() => Deno.exit(0), (e) => {
      console.error(`menus self-test: FAILED: ${e?.message ?? e}`);
      Deno.exit(1);
    });
  }
}
