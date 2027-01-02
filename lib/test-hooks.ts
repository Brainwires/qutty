// Test-only hooks for the end-to-end suite (tests/e2e/). Installed only when the page is opened
// with `?test=1`; a normal run never touches any of this.
//
// - `window.__e2e.terminal(id)`: a terminal's buffer text, grid size, PTY id and exit state, read
//   straight from xterm (the DOM/WebGL renderers are not a reliable text source).
// - `window.__e2e.kills`: every PTY id the backend was asked to kill, in order.
// - `window.__e2e.resizes`: every PTY resize the backend was asked for, in order.
// - `window.__e2e.links`: every link the backend was asked to open or edit, in order, and
//   `window.__e2e.linkState(id)`: what terminal `id`'s pointer is over (lib/terminal-links.ts).
// - `window.__e2e.badges`: every app badge count the page set (lib/hub/badge.ts), in order.
// - `window.__e2e.setClock(ms | null)`: move the app's clock (`clockNow`), for the companion's
// night.
// - `window.dispatchEvent(new Event("qutty:encourage"))` (ENCOURAGE_EVENT): the companion's next
//   encouraging line is due now (it still waits for a free moment; app/companion/
//   use-companion-ambient.ts). An event, not a `__e2e` hook, so the floating companion's page
//   hears it too.
// - `window.__e2e.requestClose(reason)`: a click on the window's close button (or a quit), asked
//   of the page's close guard; `window.__e2e.windowCalls`: the session's `closeWindow` /
//   `endWindow` calls, in order, its Always on Top calls (`pin:on`, `pin:off`): under test the
//   demo's window can be put on top (the call is only recorded), and `maximize` (a layout or a
//   restored session maximized the window).
// - On the floating companion's page (`/companion`) and a dock's, `window.__e2e.windowCalls`: the
//   level its window was set to (`level:status`, `level:floating`; app/companion/
//   use-companion-level.ts), recorded by a stand-in for a macOS window whose level can change
//   ({@linkcode levelWindowSpy}).

import type { PtyBackend } from "./pty-client.ts";
import { sanitizeOsA11y } from "./workspace/os-a11y.ts";
import type { LinkEditRequest, LinkOpenRequest } from "./links.ts";
import type {
  TerminalDebugState,
  TerminalManager,
} from "./terminal-manager.ts";
import type { LinkHoverState } from "./terminal-links.ts";
import type {
  CloseGuard,
  DockCommand,
  SessionBackend,
} from "./session-client.ts";

/** One `resize` call the backend received. */
interface PtyResize {
  ptyId: string;
  cols: number;
  rows: number;
}

/** What the spy records of the backend calls. */
export interface BackendSpy {
  kills: string[];
  resizes: PtyResize[];
  /** `linkOpen` and `linkEdit` calls (`kind: "edit"` marks the latter). */
  links: (LinkOpenRequest | ({ kind: "edit" } & LinkEditRequest))[];
  /**
   * The session's window calls: `close` (`closeWindow`), `end` / `end:confirm` (`endWindow`),
   * `pin:on` / `pin:off` (`setPinned`).
   */
  windowCalls: string[];
  /** The page's close guards (the session's `guardClose`, held here instead of by Denext). */
  closeGuards: Set<CloseGuard>;
  /** Dock menu commands the e2e suite sent (`window.__e2e.dockCommand`), not taken yet. */
  dockQueue: DockCommand[];
  /** The page's `dockCommands.onWaiting` subscribers. */
  dockWaiting: Set<() => void>;
  /** Every app badge count the page set (`setAppBadge`; 0: none), in order. */
  badges: number[];
}

/** An empty spy. */
export function newBackendSpy(): BackendSpy {
  return {
    kills: [],
    resizes: [],
    links: [],
    windowCalls: [],
    closeGuards: new Set(),
    dockQueue: [],
    dockWaiting: new Set(),
    badges: [],
  };
}

/** What the e2e suite reads from `window.__e2e`. */
interface E2eHooks
  extends Omit<BackendSpy, "closeGuards" | "dockQueue" | "dockWaiting"> {
  /** A Dock menu item meant for this window was chosen (the app process queued `command`). */
  dockCommand(command: DockCommand): void;
  terminal(id: string): TerminalDebugState | null;
  linkState(id: string): LinkHoverState | null;
  /** Move the app's clock ({@linkcode clockNow}) to `ms`, or back (`null`). */
  setClock(ms: number | null): void;
  /**
   * A click on the window's close button (`"close"`) or a quit, as Denext asks the page's close
   * guards: whether the window may close.
   */
  requestClose(reason: "close" | "quit"): Promise<boolean>;
}

/**
 * The session with its window calls recorded and its close guard held by `spy` (the demo has no
 * window to close: `window.__e2e.requestClose` stands in for the close button).
 */
function withSessionSpy(
  session: SessionBackend,
  spy: BackendSpy,
): SessionBackend {
  return {
    ...session,
    endWindow: (options) => {
      spy.windowCalls.push(options?.confirm ? "end:confirm" : "end");
      return session.endWindow(options);
    },
    closeWindow: () => {
      spy.windowCalls.push("close");
      return session.closeWindow();
    },
    guardClose: (handler) => {
      spy.closeGuards.add(handler);
      return Promise.resolve(() => void spy.closeGuards.delete(handler));
    },
    pinSupport: () => Promise.resolve({ supported: true }),
    setPinned: (on) => {
      spy.windowCalls.push(on ? "pin:on" : "pin:off");
      return Promise.resolve();
    },
    maximize: () => {
      spy.windowCalls.push("maximize");
      return session.maximize();
    },
    dockCommands: {
      take: async () => [
        ...spy.dockQueue.splice(0),
        ...(await session.dockCommands?.take() ?? []),
      ],
      onWaiting: (cb) => {
        spy.dockWaiting.add(cb);
        const off = session.dockCommands?.onWaiting(cb);
        return () => {
          spy.dockWaiting.delete(cb);
          off?.();
        };
      },
    },
  };
}

/** The companion page's own window, for its level (app/companion/use-companion-level.ts). */
export interface LevelWindow {
  /** Whether its level can be raised and lowered once open, and whether it is macOS. */
  caps(): Promise<{ levelChange: boolean; mac: boolean }>;
  /** Float at `level`. */
  setLevel(level: "floating" | "status"): Promise<void>;
}

/**
 * Test mode, on the companion's page: a macOS window whose level can change, recording each call
 * on `window.__e2e.windowCalls` (`level:<level>`).
 */
export function levelWindowSpy(): LevelWindow {
  const g = globalThis as { __e2e?: { windowCalls?: string[] } };
  const hooks = g.__e2e ??= {};
  const calls = hooks.windowCalls ??= [];
  return {
    caps: () => Promise.resolve({ levelChange: true, mac: true }),
    setLevel: (level) => {
      calls.push(`level:${level}`);
      return Promise.resolve();
    },
  };
}

/** Whether the page was opened in test mode (`?test=1`). */
export function isTestMode(): boolean {
  try {
    return new URLSearchParams(globalThis.location?.search ?? "").get(
      "test",
    ) === "1";
  } catch {
    return false;
  }
}

/** Wrap a backend so every `kill` and `resize` is recorded in `spy` (then forwarded). */
export function withBackendSpy(
  backend: PtyBackend,
  spy: BackendSpy,
): PtyBackend {
  return {
    kind: backend.kind,
    session: withSessionSpy(backend.session, spy),
    spawn: (o) => backend.spawn(o),
    write: (id, data, options) => backend.write(id, data, options),
    resize: (id, cols, rows) => {
      spy.resizes.push({ ptyId: id, cols, rows });
      return backend.resize(id, cols, rows);
    },
    kill: (id) => {
      spy.kills.push(id);
      return backend.kill(id);
    },
    info: (id) => backend.info(id),
    keyBindings: () => backend.keyBindings(),
    ...(backend.configRead ? { configRead: () => backend.configRead!() } : {}),
    ...(backend.configEnsure
      ? { configEnsure: (s) => backend.configEnsure!(s) }
      : {}),
    ...(backend.onConfigChanged
      ? { onConfigChanged: (cb) => backend.onConfigChanged!(cb) }
      : {}),
    launchables: () => backend.launchables(),
    installLog: (entry) => backend.installLog(entry),
    sandboxStatus: () => backend.sandboxStatus(),
    sandboxConfigure: (s) => backend.sandboxConfigure(s),
    sandboxCheck: () => backend.sandboxCheck(),
    sandboxEnsure: (s) => backend.sandboxEnsure(s),
    sandboxAction: (a) => backend.sandboxAction(a),
    ollamaStatus: () => backend.ollamaStatus(),
    ollamaLibrary: (q, o) => backend.ollamaLibrary(q, o),
    ollamaLibraryModel: (name) => backend.ollamaLibraryModel(name),
    ollamaOpenApp: () => backend.ollamaOpenApp(),
    linkResolve: (cwd, paths) => backend.linkResolve(cwd, paths),
    linkOpen: (request) => {
      spy.links.push(request);
      return backend.linkOpen(request);
    },
    linkEditors: () => backend.linkEditors(),
    linkEdit: (request) => {
      spy.links.push({ kind: "edit", ...request });
      return backend.linkEdit(request);
    },
    fileAssociationsStatus: () => backend.fileAssociationsStatus(),
    setFileAssociations: (groups) => backend.setFileAssociations(groups),
    showEmojiPicker: () => backend.showEmojiPicker(),
    skins: backend.skins,
    // The e2e suite plays an OS accessibility reading by setting `window.__e2eOsA11y` and
    // focusing the window (app/use-ui-scale.ts reads again on focus).
    osA11y: () => {
      const fake = (globalThis as { __e2eOsA11y?: unknown }).__e2eOsA11y;
      return fake ? Promise.resolve(sanitizeOsA11y(fake)) : backend.osA11y();
    },
    scm: backend.scm,
    downloads: backend.downloads,
    pwa: backend.pwa,
    passkeys: backend.passkeys,
    passwords: backend.passwords,
    sysSample: () => backend.sysSample(),
    onData: (id, cb) => backend.onData(id, cb),
    onExit: (id, cb) => backend.onExit(id, cb),
    ...(backend.onForeground
      ? { onForeground: (id, cb) => backend.onForeground!(id, cb) }
      : {}),
    sshHosts: () => backend.sshHosts(),
    sshSaveHost: (host) => backend.sshSaveHost(host),
    sshDeleteHost: (alias) => backend.sshDeleteHost(alias),
    sshCommand: (target) => backend.sshCommand(target),
    sshUpload: (args) => backend.sshUpload(args),
    sshDownload: (args) => backend.sshDownload(args),
    sshList: (args) => backend.sshList(args),
    sshCancel: (transferId) => backend.sshCancel(transferId),
    sshForwards: (target) => backend.sshForwards(target),
    sshProbe: (target) => backend.sshProbe(target),
    sshKeys: () => backend.sshKeys(),
    sshKeyGen: (req) => backend.sshKeyGen(req),
    sshForwardAdd: (args) => backend.sshForwardAdd(args),
    sshForwardCancel: (args) => backend.sshForwardCancel(args),
    sshSaveForwards: (args) => backend.sshSaveForwards(args),
    onTransfer: (cb) => backend.onTransfer(cb),
    hubSnapshot: () => backend.hubSnapshot(),
    hubAnswer: (id, action) => backend.hubAnswer(id, action),
    hubSetLabel: (ptyId, label) => backend.hubSetLabel(ptyId, label),
    hubRename: (ptyId, name) => backend.hubRename(ptyId, name),
    hubSetNoResume: (ptyId, on) => backend.hubSetNoResume(ptyId, on),
    hubSeen: (id) => backend.hubSeen(id),
    hubDetection: (ptyId, reload) => backend.hubDetection(ptyId, reload),
    hubWebTiles: (tiles) => backend.hubWebTiles(tiles),
    onHubTiles: (cb) => backend.onHubTiles(cb),
    setAppBadge: (count) => {
      spy.badges.push(count);
      return backend.setAppBadge(count);
    },
    hubNotifySettings: (settings) => backend.hubNotifySettings(settings),
    hubWindowActive: (active, badge) => backend.hubWindowActive(active, badge),
    notifyPermission: (request) => backend.notifyPermission(request),
    onHubAsk: (cb) => backend.onHubAsk(cb),
    onHubAskClosed: (cb) => backend.onHubAskClosed(cb),
    integrationStatus: () => backend.integrationStatus(),
    integrationInstall: (target) => backend.integrationInstall(target),
    integrationUninstall: (target) => backend.integrationUninstall(target),
    companionStatus: () => backend.companionStatus(),
    companionSend: (text, via) => backend.companionSend(text, via),
    companionConfigure: (enabled, model, engine, name) =>
      backend.companionConfigure(enabled, model, engine, name),
    companionTools: (tools) => backend.companionTools(tools),
    companionKeyStatus: () => backend.companionKeyStatus(),
    companionKeySet: (key) => backend.companionKeySet(key),
    companionKeyClear: () => backend.companionKeyClear(),
    companionSayDone: (id, action) => backend.companionSayDone(id, action),
    hubControlDone: (requestId, result) =>
      backend.hubControlDone(requestId, result),
    onCompanion: (cb) => backend.onCompanion(cb),
    onHubSay: (cb) => backend.onHubSay(cb),
    onHubOpen: (cb) => backend.onHubOpen(cb),
    onHubControl: (cb) => backend.onHubControl(cb),
    companionWindow: (request) => backend.companionWindow(request),
    companionWindowState: () => backend.companionWindowState(),
    onCompanionWindow: (cb) => backend.onCompanionWindow(cb),
    companionWindowReady: () => backend.companionWindowReady(),
    companionRefocus: () => backend.companionRefocus(),
    companionPinned: (pinned) => backend.companionPinned(pinned),
    companionPinState: () => backend.companionPinState(),
    onCompanionPin: (cb) => backend.onCompanionPin(cb),
    companionDock: (request) => backend.companionDock(request),
    companionDockState: () => backend.companionDockState(),
    onCompanionDock: (cb) => backend.onCompanionDock(cb),
    companionDockReady: () => backend.companionDockReady(),
    companionDockFit: (fit) => backend.companionDockFit(fit),
    companionDockFocus: () => backend.companionDockFocus(),
    companionDockDrop: (grab) => backend.companionDockDrop(grab),
    onCompanionDockDrop: (cb) => backend.onCompanionDockDrop(cb),
    popupMenuOpen: (request) => backend.popupMenuOpen(request),
    popupMenuClose: (openId) => backend.popupMenuClose(openId),
    popupMenuReady: () => backend.popupMenuReady(),
    popupMenuPick: (openId, actionKey, id, newTile) =>
      backend.popupMenuPick(openId, actionKey, id, newTile),
    popupMenuDismiss: (openId) => backend.popupMenuDismiss(openId),
    popupMenuItemContext: (openId, id, at) =>
      backend.popupMenuItemContext(openId, id, at),
    onPopupMenuState: (cb) => backend.onPopupMenuState(cb),
    onPopupMenuResult: (cb) => backend.onPopupMenuResult(cb),
    ...(backend.swarmSnapshot
      ? { swarmSnapshot: () => backend.swarmSnapshot!() }
      : {}),
    ...(backend.swarmConfigure
      ? { swarmConfigure: (config) => backend.swarmConfigure!(config) }
      : {}),
    ...(backend.swarmApplyTemplate
      ? {
        swarmApplyTemplate: (templateId, opts) =>
          backend.swarmApplyTemplate!(templateId, opts),
      }
      : {}),
    ...(backend.swarmSend
      ? {
        swarmSend: (memberId, text, via) =>
          backend.swarmSend!(memberId, text, via),
      }
      : {}),
    ...(backend.swarmBroadcast
      ? {
        swarmBroadcast: (text, department) =>
          backend.swarmBroadcast!(text, department),
      }
      : {}),
    ...(backend.swarmHire
      ? { swarmHire: (input) => backend.swarmHire!(input) }
      : {}),
    ...(backend.swarmDismiss
      ? {
        swarmDismiss: (target, reason) => backend.swarmDismiss!(target, reason),
      }
      : {}),
    ...(backend.swarmUpdateMember
      ? {
        swarmUpdateMember: (memberId, patch) =>
          backend.swarmUpdateMember!(memberId, patch),
      }
      : {}),
    ...(backend.swarmSetLeader
      ? {
        swarmSetLeader: (leaderId, allowRosterManagement) =>
          backend.swarmSetLeader!(leaderId, allowRosterManagement),
      }
      : {}),
    ...(backend.swarmSetConsent
      ? { swarmSetConsent: (allowed) => backend.swarmSetConsent!(allowed) }
      : {}),
    ...(backend.swarmRequestHeadcount
      ? {
        swarmRequestHeadcount: (requesterId, proposal, justification) =>
          backend.swarmRequestHeadcount!(requesterId, proposal, justification),
      }
      : {}),
    ...(backend.swarmReviewHeadcount
      ? {
        swarmReviewHeadcount: (requestId, action, opts) =>
          backend.swarmReviewHeadcount!(requestId, action, opts),
      }
      : {}),
    ...(backend.swarmAcquireResource
      ? {
        swarmAcquireResource: (poolId, holderId, purpose) =>
          backend.swarmAcquireResource!(poolId, holderId, purpose),
      }
      : {}),
    ...(backend.swarmReleaseResource
      ? {
        swarmReleaseResource: (leaseId) =>
          backend.swarmReleaseResource!(leaseId),
      }
      : {}),
    ...(backend.swarmCheckAction
      ? { swarmCheckAction: (input) => backend.swarmCheckAction!(input) }
      : {}),
    ...(backend.swarmSetJevKey
      ? { swarmSetJevKey: (apiKey) => backend.swarmSetJevKey!(apiKey) }
      : {}),
    ...(backend.swarmHasJevKey
      ? { swarmHasJevKey: () => backend.swarmHasJevKey!() }
      : {}),
    ...(backend.swarmCreateProfile
      ? {
        swarmCreateProfile: (opts) => backend.swarmCreateProfile!(opts),
      }
      : {}),
    ...(backend.swarmSwitchProfile
      ? {
        swarmSwitchProfile: (profileId) =>
          backend.swarmSwitchProfile!(profileId),
      }
      : {}),
    ...(backend.swarmRenameProfile
      ? {
        swarmRenameProfile: (profileId, name) =>
          backend.swarmRenameProfile!(profileId, name),
      }
      : {}),
    ...(backend.swarmDeleteProfile
      ? {
        swarmDeleteProfile: (profileId) =>
          backend.swarmDeleteProfile!(profileId),
      }
      : {}),
    ...(backend.onSwarm ? { onSwarm: (cb) => backend.onSwarm!(cb) } : {}),
    looks: backend.looks,
    rmd: backend.rmd,
    remote: backend.remote,
    fleet: backend.fleet,
    editor: backend.editor,
    updates: backend.updates,
    agentTools: backend.agentTools,
    sharedContext: backend.sharedContext,
    sharedDocs: backend.sharedDocs,
    ...(backend.keepAwake ? { keepAwake: backend.keepAwake } : {}),
    ...(backend.accounts ? { accounts: backend.accounts } : {}),
    ...(backend.remotePolicy ? { remotePolicy: backend.remotePolicy } : {}),
    denext: backend.denext,
    testRunner: backend.testRunner,
    apiClient: backend.apiClient,
    db: backend.db,
    containers: backend.containers,
    jupyter: backend.jupyter,
    playground: backend.playground,
    debug: backend.debug,
    agentStart: (req) => backend.agentStart(req),
    agentSend: (id, message) => backend.agentSend(id, message),
    agentInterrupt: (id) => backend.agentInterrupt(id),
    agentAnswer: (id, requestId, decision, detail) =>
      backend.agentAnswer(id, requestId, decision, detail),
    agentQueue: (id, op) => backend.agentQueue(id, op),
    agentRestart: (id, patch) => backend.agentRestart(id, patch),
    agentRetry: (id) => backend.agentRetry(id),
    agentAuthCheck: (id, reason, loginOk) =>
      backend.agentAuthCheck(id, reason, loginOk),
    agentRename: (id, name) => backend.agentRename(id, name),
    agentRevert: (id, files) => backend.agentRevert(id, files),
    agentStop: (id) => backend.agentStop(id),
    agentPastSessions: (agent, cwd) => backend.agentPastSessions(agent, cwd),
    agentFiles: (cwd) => backend.agentFiles(cwd),
    saveText: (text, name, type) => backend.saveText(text, name, type),
    pickFolder: () => backend.pickFolder(),
    pickFile: (opts) => backend.pickFile(opts),
    onAgent: (cb) => backend.onAgent(cb),
  };
}

/** Publish the hooks on `window.__e2e`. */
export function installE2eHooks(
  manager: TerminalManager,
  spy: BackendSpy,
): void {
  const hooks: E2eHooks = {
    terminal: (id) => manager.debugState(id),
    linkState: (id) => manager.linkState(id),
    kills: spy.kills,
    resizes: spy.resizes,
    links: spy.links,
    windowCalls: spy.windowCalls,
    badges: spy.badges,
    dockCommand(command) {
      spy.dockQueue.push(command);
      for (const cb of [...spy.dockWaiting]) cb();
    },
    setClock,
    async requestClose(reason) {
      let close = true;
      for (const guard of [...spy.closeGuards]) {
        if ((await guard(reason)) === false) close = false;
      }
      return close;
    },
  };
  (globalThis as { __e2e?: E2eHooks }).__e2e = hooks;
}

// --- the app's clock --------------------------------------------------------------------------

/** How far the e2e suite moved the clock (`window.__e2e.setClock`), ms. 0 outside test mode. */
let clockOffset = 0;

/** Test mode: the companion's next encouraging line is due now (see the module comment). */
export const ENCOURAGE_EVENT = "qutty:encourage";

/** The event the window gets when the e2e suite moves the clock. */
export const CLOCK_EVENT = "qutty:clock";

/**
 * Now, for what depends on the time of day (the companion sleepy at night:
 * lib/companion/sleepy.ts): `Date.now()`, moved by the e2e suite in test mode.
 */
export function clockNow(): number {
  return Date.now() + clockOffset;
}

/** Move the clock to `ms` (since the epoch), or back to the real time (`null`). Test mode only. */
function setClock(ms: number | null): void {
  clockOffset = ms === null ? 0 : ms - Date.now();
  globalThis.dispatchEvent?.(new Event(CLOCK_EVENT));
}
