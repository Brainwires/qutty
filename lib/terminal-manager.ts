// Owns every xterm.js instance and its PTY session, outside React: a terminal is created once,
// opened into a host element the tile component hands over, and lives there across every
// layout change (tiles are never remounted — see TileCluster). The workspace store only hears
// about the facts it renders: exit, restart, output activity, bells, commands, program titles.
//
// Fitting: `scheduleFit` is debounced (the tile's ResizeObserver fires on every animation
// frame of a CSS size transition) and the tile also asks for one on `transitionend`. A hidden
// tile (overflow) is never fitted — xterm would measure a 0×0 box and shrink the PTY.
//
// Font: `setFont` applies the family/size/line height to every live terminal (parked ones too)
// and refits the visible ones; a parked one refits when it is shown again. `setZoom` scales one
// terminal's size by its tile's zoom (lib/workspace/tile-zoom.ts) the same way. A web font finishing
// loading (`document.fonts` `loadingdone`) re-measures the cell and refits, since xterm only
// measures when its font options change.
//
// Theme: `setTheme` swaps the colours of every live terminal (xterm repaints on an options
// change) and new terminals start with the current one. The palettes live in
// lib/workspace/themes.ts next to the matching chrome tokens.
//
// Profiles: a terminal runs the login shell or, for an SSH tile, the `ssh` argv the backend's
// `sshCommand` builds. A shell that ends restarts on Enter; an SSH tile does not (the workspace
// shows its Disconnected overlay and calls `restart` for Reconnect, keeping the old output).
// OSC 7 reports are recorded as the remote working directory, for SSH tiles only (where a file
// dropped on the tile is uploaded to).
//
// Detach / reattach: a terminal's PTY outlives the page (desktop/terminal-sessions.ts). `adopt`
// rebuilds a terminal on a PTY that already runs, from its replay (lib/workspace/replay.ts), and
// `detachAll` (the page going away) disposes the xterm instances but leaves the PTYs running. A
// terminal's PTY is released (`kill`) when its tile closes, also once it ended.
//
// Broadcast (cluster ssh, lib/broadcast.ts): while two or more tiles are selected, what the user
// types or pastes in one of them is written to all of them. Keyboard, paste and IME events are
// marked on the terminal's element (capture phase, before xterm handles them) and the next data
// chunk claims the mark; xterm's own replies and mouse reports carry none and stay in their tile.
// A big paste waits for the workspace to confirm it (`onBroadcastPaste`, then `sendHeldPaste`).
//
// Tile signals (lib/workspace/activity.ts): output (throttled), a bell, a command starting and
// ending (OSC 133 marks) and the program's own title (OSC 0 / 2, throttled) reach the workspace
// as events; a replay's marks and bells are old news and stay quiet, its titles do not.
//
// xterm.css is linked from app/layout.tsx as public/xterm.css (a copy of
// @xterm/xterm/css/xterm.css): denext's CSS pipeline does not accept an `npm:` stylesheet import.

import {
  FitAddon,
  ImageAddon,
  type ITheme,
  Terminal,
  UnicodeGraphemesAddon,
  WebglAddon,
} from "./xterm.ts";
import type { PtyBackend, PtyExit, PtyProcessInfo } from "./pty-client.ts";
import type { JoinedPty } from "./workspace/session.ts";
import {
  type KeyLike,
  shortcutLabel,
  terminalClipboardKey,
} from "./workspace/keys.ts";
import {
  compileKeyBindings,
  keyBindingData,
  type KeyBindings,
  NO_KEY_BINDINGS,
} from "./key-bindings.ts";
import {
  cssFontFeatureSettings,
  DEFAULT_FONT_SETTINGS,
  type TerminalFontOptions,
  terminalFontOptions,
  wantsDomForFontFeatures,
} from "./workspace/fonts.ts";
import { isActualSize, zoomedFontSize } from "./workspace/tile-zoom.ts";
import { DEFAULT_THEME_ID, themeById } from "./workspace/themes.ts";
import { DEFAULT_SANDBOX, type SandboxSettings } from "./sandbox/settings.ts";
import {
  exitBanner,
  restartsOnEnter,
  SHELL_PROFILE,
  type TerminalProfile,
  trustedRemoteCwd,
} from "./ssh-ui.ts";
import { parseOsc7 } from "./osc7.ts";
import {
  broadcastTargets,
  type InputOrigin,
  pasteFor,
  pasteNeedsConfirm,
} from "./broadcast.ts";
import {
  type ScrollbackFindOptions,
  type ScrollbackMatch,
  type ScrollbackSearchResult,
  searchScrollbackLines,
} from "./terminal-find.ts";
import {
  adjacentPromptLine,
  type CommandDone,
  type CommandSpan,
  commandSpanAtLine,
  extractSpanText,
  lastCompletedSpan,
  type MarkState,
  NO_MARKS,
  optionClickCursorSeq,
  parseOsc133,
  recordCommandSpan,
  stepMarks,
} from "./shell-marks.ts";
import {
  type LinkHit,
  type LinkHoverState,
  TerminalLinks,
} from "./terminal-links.ts";
import { AdaptiveWriteBatcher } from "./terminal-batcher.ts";
import { KittyGraphicsState, type KittyPlacement } from "./kitty-graphics.ts";
import {
  ansi256Hex,
  formatOsc4Reply,
  formatOsc52Reply,
  formatOscColorReply,
  formatThemeModeReply,
  KittyKeyboardState,
  OSC_AGENT_STATUS_CODE,
  parseOsc52,
  parseOsc777,
  parseOsc9,
  SyncOutputBuffer,
  type TerminalOscNotification,
  type TerminalProgress,
} from "./terminal-protocols.ts";
import { terminalUxStore } from "./terminal-ux.ts";

/** The line written into a terminal whose program could not be started. */
function spawnFailure(profile: TerminalProfile, why: string): string {
  switch (profile.kind) {
    case "ssh":
      return `[could not start ssh: ${why}]`;
    case "agent":
      return `[could not start ${profile.name}: ${why}]`;
    case "shell":
      return `[could not start a shell: ${why} — press Enter to retry]`;
  }
}

/** The font a manager starts with (the settings' defaults) until `setFont` is called. */
const DEFAULT_TERMINAL_FONT: TerminalFontOptions = terminalFontOptions(
  DEFAULT_FONT_SETTINGS,
);

/** What the manager tells the workspace. */
export interface TerminalManagerEvents {
  /** The PTY ended (the exit banner is already on screen). */
  onExit(id: string, exit: PtyExit): void;
  /** The user pressed Enter on an exited terminal and a new PTY was started. */
  onRestart(id: string): void;
  /** A PTY is running for `id` (after the first spawn and after every restart): titles can be read. */
  onSpawned?(id: string): void;
  /** Output arrived (throttled to one call per `ACTIVITY_THROTTLE_MS` per terminal). */
  onActivity(id: string): void;
  /**
   * Terminal `id`'s output, every chunk (a Coding tile's login tile is read for its sign-in link:
   * lib/agent/login.ts `authUrlIn`). Keep it cheap: it runs on all output.
   */
  onOutput?(id: string, data: string): void;
  /** Keystrokes or text sent to terminal `id`'s PTY (used for password-prompt redaction & I/O inspector). */
  onInput?(id: string, data: string): void;
  /** A shortcut the workspace owns was pressed while xterm had focus: decline it. */
  isWorkspaceShortcut(e: KeyLike): boolean;
  /** A spawn failed (the message is already on screen). */
  onSpawnError?(id: string, error: unknown): void;
  /** A link was ⌘-clicked (`open`) or right-clicked (`menu`) in terminal `id`. */
  onLink?(
    id: string,
    hit: LinkHit,
    event: MouseEvent,
    how: "open" | "menu",
  ): void;
  /**
   * A command finished in terminal `id`, as its shell's integration marks told (OSC 133,
   * lib/shell-marks.ts): its line, exit status and how long it ran.
   */
  onCommandDone?(id: string, done: CommandDone): void;
  /**
   * A command started (`true`, OSC 133 `C`) or was dropped without an end (`false`: a new prompt
   * came first) in terminal `id`. A command's end comes as `onCommandDone`.
   */
  onCommandRunning?(id: string, running: boolean): void;
  /** The program in terminal `id` rang the bell (BEL), not while a replay is drawn. */
  onBell?(id: string): void;
  /**
   * The program in terminal `id` set its title (OSC 0 / 2), raw; at most one call per
   * `TITLE_THROTTLE_MS` per terminal, with the latest title.
   */
  onTitle?(id: string, title: string): void;
  /**
   * The foreground process of terminal `id` changed (a program started, or quit back to its
   * shell), as the backend saw with its output; `info` says what runs now. Where the backend
   * can tell (`PtyBackend.onForeground`).
   */
  onForeground?(id: string): void;
  /**
   * Which modifier opens links: ⌘ on macOS, Ctrl elsewhere (default `mac`); `win` also takes
   * Windows Terminal's Ctrl+Shift+C / Ctrl+Shift+V and its close key in the exit banner.
   */
  platform?: "mac" | "other" | "win";
  /**
   * A big paste into a broadcasting tile is held: confirm it, then call `sendHeldPaste`. Without
   * this handler such a paste reaches the source tile only.
   */
  onBroadcastPaste?(id: string, data: string, tiles: number): void;
  /** Terminal emitted an OSC 9;4 progress bar update (normal, error, indeterminate, paused, clear). */
  onProgress?(id: string, progress: TerminalProgress): void;
  /** Terminal emitted a standard OSC 9 or OSC 777 desktop notification. */
  onNotification?(id: string, notification: TerminalOscNotification): void;
  /** Terminal's z-indexed or animated Kitty graphics placements changed. */
  onKittyPlacements?(id: string, placements: readonly KittyPlacement[]): void;
}

const ACTIVITY_THROTTLE_MS = 300;
/** A program animating its title (a spinner) is heard at most this often. */
const TITLE_THROTTLE_MS = 250;
/** How long a tile's directory, read for its links, is reused. */
const LINK_CWD_TTL_MS = 1000;
const FIT_DEBOUNCE_MS = 90;
const DIM = "\x1b[2m";
const RESET = "\x1b[0m";

interface Managed {
  id: string;
  term: Terminal;
  fit: FitAddon;
  webgl: WebglAddon | null;
  host: HTMLElement | null;
  ptyId: string | null;
  /** The shell's starting directory, used to shorten titles. */
  home: string | undefined;
  exited: boolean;
  spawning: boolean;
  hidden: boolean;
  unsubs: (() => void)[];
  fitTimer: ReturnType<typeof setTimeout> | undefined;
  lastActivity: number;
  disposed: boolean;
  /** The font changed while the terminal was not displayed: re-measure before the next fit. */
  fontStale: boolean;
  /** What it runs. */
  profile: TerminalProfile;
  /** SSH tiles: the remote working directory from the last OSC 7 report. */
  remoteCwd: string | undefined;
  /** Local tiles: the directory from the last OSC 7 report (when `info` has none). */
  localCwd: string | undefined;
  /** The foreground process's directory, read for links (cached for a moment). */
  infoCwd: { at: number; cwd: string | undefined } | undefined;
  links: TerminalLinks | null;
  /** Rebuilt on a running PTY: a full-screen program is nudged to redraw once it is shown. */
  adopted: boolean;
  /** The input event in progress (a key, a paste), claimed by the data chunk it produces. */
  origin: InputOrigin;
  originTimer: ReturnType<typeof setTimeout> | undefined;
  /** The shell integration marks so far (OSC 133): the command running, if any. */
  marks: MarkState;
  /** Recorded OSC 133 prompt and command output line ranges for navigation and output copy. */
  spans: CommandSpan[];
  /** A replay is being drawn (`adopt`): its marks are old news, not finished commands. */
  replaying: boolean;
  /** The program's latest title not yet passed on, and the timer that passes it on. */
  title: { text: string; timer: ReturnType<typeof setTimeout> } | null;
  /** DEC mode 2026 synchronized output frame buffer. */
  syncOutput: SyncOutputBuffer;
  /** Adaptive frame-coalesced write batcher (0 ms interactive echo, 16 ms / 64 KB bursts). */
  writeBatcher: AdaptiveWriteBatcher;
  /** Kitty keyboard protocol mode stack and CSI u encoder. */
  kittyKeys: KittyKeyboardState;
  /** Kitty graphics protocol (APC `ESC _ G`) parser bridging placements to xterm's image addon. */
  kittyGfx: KittyGraphicsState;
  /** Whether the running TUI enabled DEC mode 2031 (live light/dark theme change reports). */
  themeWatch: boolean;
  /** Latest OSC 9;4 progress state on this terminal, if any. */
  progress: TerminalProgress | null;
}

/** Infer `"dark"` vs `"light"` from a hex background color for CSI ? 996 n / DEC 2031 reports. */
function schemeOfHex(hex: string | undefined): "dark" | "light" {
  const c = (hex ?? "").trim().replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6}$/.test(c)) return "dark";
  const r = parseInt(c.slice(0, 2), 16);
  const g = parseInt(c.slice(2, 4), 16);
  const b = parseInt(c.slice(4, 6), 16);
  return (0.299 * r + 0.587 * g + 0.114 * b) >= 140 ? "light" : "dark";
}

/** A terminal's state as the e2e test hooks read it (see lib/test-hooks.ts). */
export interface TerminalDebugState {
  /** The active buffer, one line per row (scrollback included), right-trimmed. */
  text: string;
  cols: number;
  rows: number;
  ptyId: string | null;
  exited: boolean;
  /** xterm's current font options. */
  fontFamily: string;
  fontSize: number;
  lineHeight: number;
  fontWeight: string;
  /** xterm's current theme background. */
  background: string;
}

/** Creates, hosts and ends terminals. One instance per workspace. */
export class TerminalManager {
  #backend: PtyBackend;
  #sandbox: SandboxSettings = { ...DEFAULT_SANDBOX };
  #keyBindings: KeyBindings = NO_KEY_BINDINGS;
  #events: TerminalManagerEvents;
  #terms = new Map<string, Managed>();
  #spanListeners = new Map<string, Set<() => void>>();
  #webglOk = true;
  /** A terminal asked to focus before it was opened (a new one): focused once attached. */
  #pendingFocus: string | null = null;
  #font: TerminalFontOptions = { ...DEFAULT_TERMINAL_FONT };
  /** Each tile's zoom, when not 100% (its font is `#font.fontSize` times it). */
  #zooms = new Map<string, number>();
  #unwatchFonts: (() => void) | null = null;
  #theme: ITheme = { ...themeById(DEFAULT_THEME_ID).terminal };
  /** The broadcast members (two or more), or `null`: each tile gets its own input only. */
  #broadcast: ReadonlySet<string> | null = null;
  /** Locked (read-only) terminal tile ids: user keyboard, paste, and broadcast writes are blocked. */
  #locked = new Set<string>();

  constructor(backend: PtyBackend, events: TerminalManagerEvents) {
    this.#backend = backend;
    this.#events = events;
    void backend.keyBindings().then(
      (text) => (this.#keyBindings = compileKeyBindings(text)),
      () => {},
    );
    this.#watchFontLoading();
  }

  /** The font new terminals get. */
  get font(): TerminalFontOptions {
    return { ...this.#font };
  }

  /**
   * Apply a font to every live terminal (parked ones included) and to new ones; the visible ones
   * refit (debounced) and their PTYs are resized. A no-op when nothing changed.
   */
  setFont(font: TerminalFontOptions): void {
    const prev = this.#font;
    if (
      prev.fontFamily === font.fontFamily && prev.fontSize === font.fontSize &&
      prev.lineHeight === font.lineHeight &&
      prev.fontWeight === font.fontWeight &&
      prev.fontLigatures === font.fontLigatures &&
      prev.fontFeatures === font.fontFeatures
    ) return;
    this.#font = { ...font };
    const wantDom = wantsDomForFontFeatures(this.#font);
    for (const m of this.#terms.values()) {
      if (m.disposed) continue;
      const o = m.term.options;
      const size = this.#fontSizeOf(m.id);
      if (o.fontFamily !== font.fontFamily) o.fontFamily = font.fontFamily;
      if (o.fontSize !== size) o.fontSize = size;
      if (o.lineHeight !== font.lineHeight) o.lineHeight = font.lineHeight;
      if (o.fontWeight !== font.fontWeight) o.fontWeight = font.fontWeight;
      this.#applyFontFeatures(m);
      if (wantDom && m.webgl) {
        try {
          m.webgl.dispose();
        } catch { /* already disposed */ }
        m.webgl = null;
      } else if (!wantDom && !m.webgl && m.term.element) {
        this.#tryWebgl(m);
      }
      this.#refont(m);
    }
  }

  /** Apply CSS ligature and OpenType font-feature-settings onto `m`'s xterm DOM root. */
  #applyFontFeatures(m: Managed): void {
    const el = m.term.element;
    if (!el) return;
    const lig = this.#font.fontLigatures === true;
    const ffs = cssFontFeatureSettings(lig, this.#font.fontFeatures ?? "");
    el.style.fontVariantLigatures = lig ? "contextual" : "none";
    el.style.fontFeatureSettings = ffs;
  }

  /**
   * Tile `id`'s zoom: its terminal's font is the font's size times `zoom` (whole px). A visible
   * terminal refits and its PTY is resized; a parked one when it is shown again. Kept for a
   * terminal not created yet.
   */
  setZoom(id: string, zoom: number): void {
    if (Math.abs((this.#zooms.get(id) ?? 1) - zoom) < 1e-3) return;
    if (isActualSize(zoom)) this.#zooms.delete(id);
    else this.#zooms.set(id, zoom);
    const m = this.#terms.get(id);
    if (!m || m.disposed) return;
    const size = this.#fontSizeOf(id);
    if (m.term.options.fontSize === size) return;
    m.term.options.fontSize = size;
    this.#refont(m);
  }

  /** The font size of tile `id`'s terminal: the font's, at the tile's zoom. */
  #fontSizeOf(id: string): number {
    return zoomedFontSize(this.#font.fontSize, this.#zooms.get(id) ?? 1);
  }

  /** After a font option changed: a fresh glyph atlas, and a refit (now, or once shown). */
  #refont(m: Managed): void {
    this.#clearAtlas(m);
    // A parked (display:none) terminal cannot measure its cell; it re-measures when shown.
    if (m.hidden) m.fontStale = true;
    else this.scheduleFit(m.id);
  }

  /** Apply a colour theme to every live terminal (parked ones included) and to new ones. */
  /** The window's sandbox settings, sent with a sandboxed tile's first spawn. */
  setSandbox(settings: SandboxSettings): void {
    this.#sandbox = settings;
  }

  setTheme(theme: ITheme): void {
    const prev = this.#theme;
    const keys = new Set([...Object.keys(prev), ...Object.keys(theme)]);
    if (
      [...keys].every((k) =>
        prev[k as keyof ITheme] === theme[k as keyof ITheme]
      )
    ) {
      return;
    }
    const prevScheme = schemeOfHex(prev.background);
    const nextScheme = schemeOfHex(theme.background);
    this.#theme = { ...theme };
    for (const m of this.#terms.values()) {
      if (m.disposed) continue;
      m.term.options.theme = { ...theme };
      if (
        prevScheme !== nextScheme && m.themeWatch && !m.replaying && m.ptyId &&
        !m.exited
      ) {
        void this.#backend.write(m.ptyId, formatThemeModeReply(nextScheme))
          .catch(() => {});
      }
    }
  }

  /**
   * Make xterm measure its cell again: it only does so when a font option changes, so nudge the
   * family to an equivalent CSS value and put it back.
   */
  #remeasure(m: Managed): void {
    const o = m.term.options;
    const family = o.fontFamily ?? this.#font.fontFamily;
    o.fontFamily = `${family} `;
    o.fontFamily = family;
  }

  /** Drop the WebGL glyph cache (glyphs rasterised with the old face would linger). */
  #clearAtlas(m: Managed): void {
    try {
      m.webgl?.clearTextureAtlas();
    } catch { /* the DOM renderer has no atlas */ }
  }

  /** Re-measure every terminal's cell after a font finished loading, then refit. */
  #onFontsLoaded = (): void => {
    for (const m of this.#terms.values()) {
      if (m.disposed || !m.term.element) continue;
      if (m.hidden) {
        m.fontStale = true;
        continue;
      }
      this.#remeasure(m);
      this.#clearAtlas(m);
      this.scheduleFit(m.id);
    }
  };

  #watchFontLoading(): void {
    const fonts = globalThis.document?.fonts;
    if (!fonts) return;
    let live = true;
    const onDone = () => {
      if (live) this.#onFontsLoaded();
    };
    try {
      fonts.addEventListener("loadingdone", onDone);
      void fonts.ready.then(onDone, () => {});
    } catch {
      return;
    }
    this.#unwatchFonts = () => {
      live = false;
      fonts.removeEventListener("loadingdone", onDone);
    };
  }

  get backend(): PtyBackend {
    return this.#backend;
  }

  has(id: string): boolean {
    return this.#terms.has(id);
  }

  /**
   * Create the xterm instance for `id` (idempotent) running `profile` (the login shell by
   * default). The PTY starts when a host is attached.
   */
  create(id: string, profile: TerminalProfile = SHELL_PROFILE): void {
    if (this.#terms.has(id)) return;
    const term = new Terminal({
      allowProposedApi: true,
      cursorBlink: true,
      cursorStyle: "bar",
      fontFamily: this.#font.fontFamily,
      fontSize: this.#fontSizeOf(id),
      lineHeight: this.#font.lineHeight,
      fontWeight: this.#font.fontWeight,
      letterSpacing: 0,
      scrollback: 5000,
      macOptionIsMeta: true,
      theme: { ...this.#theme },
      allowTransparency: false,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    try {
      const graphemes = new UnicodeGraphemesAddon();
      term.loadAddon(graphemes);
      if (term.unicode?.versions.includes("15-graphemes")) {
        term.unicode.activeVersion = "15-graphemes";
      }
    } catch { /* grapheme clustering is progressive enhancement */ }
    try {
      term.loadAddon(
        new ImageAddon({
          sixelSupport: true,
          iipSupport: true,
          pixelLimit: 16_777_216,
          storageLimit: 64,
          showPlaceholder: true,
        }),
      );
    } catch {
      /* inline images require a DOM canvas and fail cleanly in headless tests */
    }
    const m: Managed = {
      id,
      term,
      fit,
      webgl: null,
      host: null,
      ptyId: null,
      home: undefined,
      exited: false,
      spawning: false,
      hidden: false,
      unsubs: [],
      fitTimer: undefined,
      lastActivity: 0,
      disposed: false,
      fontStale: false,
      profile,
      remoteCwd: undefined,
      localCwd: undefined,
      infoCwd: undefined,
      links: null,
      adopted: false,
      origin: null,
      originTimer: undefined,
      marks: NO_MARKS,
      spans: [],
      replaying: false,
      title: null,
      syncOutput: new SyncOutputBuffer((chunk) => {
        const rendered = m.kittyGfx.process(chunk);
        if (rendered) m.writeBatcher.write(rendered);
      }),
      writeBatcher: new AdaptiveWriteBatcher((chunk) => {
        if (!m.disposed) term.write(chunk);
      }),
      kittyKeys: new KittyKeyboardState(),
      kittyGfx: new KittyGraphicsState((reply) => {
        if (!m.replaying && m.ptyId && !m.exited) {
          void this.#backend.write(m.ptyId, reply).catch(() => {});
        }
      }, {
        onPlacementsChange: (placements) => {
          if (!m.disposed) this.#events.onKittyPlacements?.(m.id, placements);
        },
        getCursor: () => ({
          col: term.buffer.active.cursorX,
          row: term.buffer.active.cursorY,
        }),
      }),
      themeWatch: false,
      progress: null,
    };
    this.#terms.set(id, m);
    // Kitty keyboard protocol (CSI > / < / = / ? u) and DECRQM for DEC mode 2026.
    const toNums = (params: readonly (number | number[])[]) =>
      params.map((p) => Array.isArray(p) ? (p[0] ?? 0) : p);
    for (const prefix of [">", "<", "=", "?"] as const) {
      term.parser.registerCsiHandler({ prefix, final: "u" }, (params) => {
        const reply = m.kittyKeys.handleCsi(prefix, toNums(params));
        if (reply && !m.replaying && m.ptyId && !m.exited) {
          void this.#backend.write(m.ptyId, reply).catch(() => {});
        }
        return true;
      });
    }
    term.parser.registerCsiHandler(
      { prefix: "?", intermediates: "$", final: "p" },
      (params) => {
        const mode = toNums(params)[0];
        if (mode === 2026) {
          if (!m.replaying && m.ptyId && !m.exited) {
            void this.#backend.write(m.ptyId, m.syncOutput.decrqmReply()).catch(
              () => {},
            );
          }
          return true;
        }
        if (mode === 2031) {
          if (!m.replaying && m.ptyId && !m.exited) {
            const flag = m.themeWatch ? 1 : 2;
            void this.#backend.write(m.ptyId, `\x1b[?2031;${flag}$y`).catch(
              () => {},
            );
          }
          return true;
        }
        return false;
      },
    );
    // CSI ? 996 n: query dark/light theme preference (`CSI ? 997 ; 1|2 n`).
    term.parser.registerCsiHandler({ prefix: "?", final: "n" }, (params) => {
      if (toNums(params)[0] !== 996) return false;
      if (!m.replaying && m.ptyId && !m.exited) {
        const reply = formatThemeModeReply(schemeOfHex(this.#theme.background));
        void this.#backend.write(m.ptyId, reply).catch(() => {});
      }
      return true;
    });
    // DECSET / DECRST 2031: subscribe/unsubscribe to live light/dark theme change reports.
    term.parser.registerCsiHandler({ prefix: "?", final: "h" }, (params) => {
      if (!toNums(params).includes(2031)) return false;
      m.themeWatch = true;
      return false;
    });
    term.parser.registerCsiHandler({ prefix: "?", final: "l" }, (params) => {
      if (!toNums(params).includes(2031)) return false;
      m.themeWatch = false;
      return false;
    });
    // OSC 9: progress bars (`9;4;<state>;<pct>`) & terminal desktop notifications (`9;<msg>`).
    term.parser.registerOscHandler(9, (data) => {
      const parsed = parseOsc9(data);
      if (!parsed) return false;
      if (parsed.kind === "progress") {
        m.progress = parsed.progress.state === "clear" ? null : parsed.progress;
        if (!m.replaying) this.#events.onProgress?.(m.id, parsed.progress);
      } else if (!m.replaying) {
        this.#events.onNotification?.(m.id, parsed.notification);
      }
      return true;
    });
    // OSC 777: rxvt/VTE/Ghostty desktop notifications (`777;notify;<title>;<body>`).
    term.parser.registerOscHandler(777, (data) => {
      const note = parseOsc777(data);
      if (!note) return false;
      if (!m.replaying) this.#events.onNotification?.(m.id, note);
      return true;
    });
    // OSC 4: 256-color palette queries (`4;<idx>;?`, including chained pairs).
    term.parser.registerOscHandler(4, (data) => {
      const parts = data.split(";");
      if (parts.length < 2) return false;
      let handled = false;
      for (let i = 0; i + 1 < parts.length; i += 2) {
        const idx = Number.parseInt(parts[i].trim(), 10);
        if (parts[i + 1].trim() !== "?") continue;
        const hex = ansi256Hex(
          idx,
          this.#theme as Record<string, string | undefined>,
        );
        const reply = hex ? formatOsc4Reply(idx, hex) : null;
        if (reply && !m.replaying && m.ptyId && !m.exited) {
          void this.#backend.write(m.ptyId, reply).catch(() => {});
          handled = true;
        }
      }
      return handled;
    });
    // OSC 10 / 11 / 12: foreground, background, and cursor color queries (`?`).
    for (const code of [10, 11, 12] as const) {
      term.parser.registerOscHandler(code, (data) => {
        if (data.trim() !== "?") return false;
        if (!m.replaying && m.ptyId && !m.exited) {
          const hex = code === 10
            ? (this.#theme.foreground ?? "#d9e0e8")
            : code === 11
            ? (this.#theme.background ?? "#0d1117")
            : (this.#theme.cursor ?? this.#theme.foreground ?? "#d9e0e8");
          const reply = formatOscColorReply(code, hex);
          if (reply) void this.#backend.write(m.ptyId, reply).catch(() => {});
        }
        return true;
      });
    }
    // OSC 52: gated clipboard write/read (critical over SSH & tmux).
    term.parser.registerOscHandler(52, (data) => {
      if (m.replaying) return true;
      const policy = terminalUxStore.get().osc52Policy;
      if (policy === "deny") return true;
      const action = parseOsc52(data);
      if (!action) return false;
      if (action.kind === "write") {
        void globalThis.navigator?.clipboard?.writeText(action.text).catch(
          () => {},
        );
      } else if (action.kind === "read" && policy === "allow") {
        void globalThis.navigator?.clipboard?.readText().then((txt) => {
          if (!m.disposed && m.ptyId && !m.exited) {
            void this.#backend.write(
              m.ptyId,
              formatOsc52Reply(action.selection, txt ?? ""),
            ).catch(() => {});
          }
        }, () => {});
      }
      return true;
    });
    // Copy-on-select (Ghostty `copy-on-select`): automatically copy non-empty selection.
    term.onSelectionChange(() => {
      if (m.disposed || !terminalUxStore.get().copyOnSelect) return;
      const sel = term.getSelection();
      if (sel) {
        void globalThis.navigator?.clipboard?.writeText(sel).catch(() => {});
      }
    });
    // OSC 7 (`ESC ] 7 ; file://host/path BEL`): where the shell is. An SSH tile's is remote (where
    // a dropped file is uploaded to); a local tile's resolves the relative paths it prints.
    term.parser.registerOscHandler(7, (data) => {
      const cwd = trustedRemoteCwd(m.profile, data);
      if (cwd !== undefined) m.remoteCwd = cwd;
      else if (m.profile.kind !== "ssh") m.localCwd = parseOsc7(data)?.path;
      return true;
    });
    // OSC 7501 (`ESC ] 7501 ; <state> [ ; <message> ] BEL|ST`): universal agent status protocol.
    // The backend hub parses OSC 7501 directly from the PTY stream; consume it here so xterm.js
    // never renders raw bytes or warns on unknown OSC codes.
    term.parser.registerOscHandler(OSC_AGENT_STATUS_CODE, () => true);
    // OSC 133 (`ESC ] 133 ; A|B|C|D;exit BEL`): the shell's prompt and command marks, so the
    // workspace hears when a command ends, how, and how long it ran (the companion's reactions),
    // and the user can jump between prompts or select a command's output.
    term.parser.registerOscHandler(133, (data) => {
      const mark = parseOsc133(data);
      if (!mark) return false;
      const buf = term.buffer.active;
      const now = Date.now();
      recordCommandSpan(m.spans, mark, buf.baseY + buf.cursorY, undefined, now);
      this.#notifySpans(m.id);
      const step = stepMarks(m.marks, mark, now);
      const wasRunning = m.marks.running !== null;
      m.marks = step.state;
      if (m.replaying) return true;
      if (step.done) this.#events.onCommandDone?.(m.id, step.done);
      else if (wasRunning !== (step.state.running !== null)) {
        this.#events.onCommandRunning?.(m.id, !wasRunning);
      }
      return true;
    });
    // BEL and OSC 0 / 2: the tile's attention state and the program's own title.
    term.onBell(() => {
      if (!m.replaying) this.#events.onBell?.(m.id);
    });
    term.onTitleChange((text) => this.#title(m, text));
    try {
      m.links = this.#links(m);
    } catch { /* links are a nicety: the terminal works without them */ }

    term.attachCustomKeyEventHandler((e) => {
      // Workspace shortcuts bubble to the window listener; xterm must not swallow them.
      if (this.#events.isWorkspaceShortcut(e)) return false;
      // Windows and Linux: Ctrl+Shift+C / Ctrl+Shift+V (Windows Terminal's, GNOME Terminal's and
      // Konsole's; plain Ctrl+C / V stay ^C / ^V). Copy writes the selection. On Windows paste is
      // the web view's own (Ctrl+Shift+V pastes as plain text there), whose `paste` event xterm
      // takes; WebKitGTK has no such key, so on Linux the clipboard is read and handed to xterm's
      // paste. Either way it is bracketed and marked as a paste like any other.
      const platform = this.#events.platform ?? "mac";
      const clip = terminalClipboardKey(e, platform);
      if (clip === "paste" && this.#locked.has(id)) {
        e.preventDefault();
        return false;
      }
      if (clip === "paste" && platform === "win") return false;
      if (clip === "paste") {
        if (e.type === "keydown") this.#pasteClipboard(m);
        e.preventDefault();
        return false;
      }
      if (clip === "copy") {
        const text = e.type === "keydown" ? term.getSelection() : "";
        if (text) {
          void globalThis.navigator?.clipboard?.writeText(text).catch(() => {});
        }
        e.preventDefault();
        return false;
      }
      // Keys the user bound in macOS (DefaultKeyBinding.dict), e.g. ⌘⌫, which xterm.js would
      // otherwise drop: send what the binding means, like every native app does.
      const bound = keyBindingData(this.#keyBindings, e);
      if (bound !== null) {
        m.origin = null;
        if (e.type === "keydown" && m.ptyId && !m.exited) {
          this.#input(m, bound, "key");
        }
        e.preventDefault();
        return false;
      }
      // Kitty keyboard protocol: when the running TUI pushed progressive enhancement flags, encode
      // disambiguated / modified / key-event sequences as CSI u instead of legacy xterm bytes.
      if (m.kittyKeys.active && m.ptyId && !m.exited) {
        const encoded = m.kittyKeys.encodeKey(e);
        if (encoded !== null) {
          m.origin = null;
          this.#input(m, encoded, "key");
          e.preventDefault();
          return false;
        }
      }
      return true;
    });
    term.onData((data) => {
      // One input event, one chunk: a reply xterm sends while handling it (a synchronous echo
      // that asked for the cursor position) finds the mark already taken.
      const origin = m.origin;
      m.origin = null;
      if (this.#locked.has(id)) return;
      if (m.exited) {
        const enter = data === "\r" || data === "\n";
        if (enter && restartsOnEnter(m.profile)) void this.restart(id);
        return;
      }
      if (terminalUxStore.get().mouseHideWhileTyping && m.host) {
        m.host.setAttribute("data-hide-cursor", "true");
      }
      this.#input(m, data, origin);
    });
    term.onBinary((data) => {
      // Legacy mouse reports: one byte per char, so they must not be UTF-8 encoded.
      if (this.#locked.has(id)) return;
      if (m.ptyId && !m.exited) {
        void this.#backend.write(m.ptyId, data, { binary: true }).catch(
          () => {},
        );
      }
    });
  }

  /**
   * The clipboard's text into `m` as a paste (Linux's Ctrl+Shift+V): through xterm's own paste,
   * so it is bracketed when the program asked for it, and marked as a paste for broadcast.
   */
  #pasteClipboard(m: Managed): void {
    if (this.#locked.has(m.id)) return;
    void globalThis.navigator?.clipboard?.readText().then((text) => {
      if (!text || m.disposed || this.#locked.has(m.id)) return;
      m.origin = "paste";
      m.term.paste(text);
      m.origin = null;
    }, () => {});
  }

  /** Lock or unlock terminal `id` (read-only mode: blocks keyboard, paste, and broadcast writes). */
  setLocked(id: string, locked: boolean): void {
    if (locked) this.#locked.add(id);
    else this.#locked.delete(id);
  }

  /** Whether terminal `id` is currently locked (read-only). */
  isLocked(id: string): boolean {
    return this.#locked.has(id);
  }

  /** Paste `text` into terminal `id` (respecting bracketed paste and broadcast); blocked when locked. */
  paste(id: string, text: string): boolean {
    const m = this.#terms.get(id);
    if (!m || m.disposed || !text || this.#locked.has(id)) return false;
    if (m.term.element) {
      m.origin = "paste";
      m.term.paste(text);
      m.origin = null;
      return true;
    }
    this.#input(
      m,
      pasteFor(text, m.term.modes.bracketedPasteMode),
      "paste",
    );
    return true;
  }

  /** The exit banner for `m` (lib/ssh-ui.ts), with the OS's close-tile key (⌘W, Ctrl+W, …). */
  #exitBanner(m: Managed, exit: Parameters<typeof exitBanner>[1]): string {
    return exitBanner(
      m.profile,
      exit,
      shortcutLabel("Mod+W", this.#events.platform ?? "mac"),
    );
  }

  /** Pass a program title on, at most once per `TITLE_THROTTLE_MS` (the latest one wins). */
  #title(m: Managed, text: string): void {
    if (m.title) {
      m.title.text = text;
      return;
    }
    this.#events.onTitle?.(m.id, text);
    const timer = setTimeout(() => {
      const pending = m.title;
      m.title = null;
      if (pending && pending.text !== text && !m.disposed) {
        this.#title(m, pending.text);
      }
    }, TITLE_THROTTLE_MS);
    m.title = { text, timer };
  }

  /** Open the terminal into `host` (once) and start its PTY. */
  attach(id: string, host: HTMLElement): void {
    const m = this.#terms.get(id);
    if (!m || m.disposed || m.host === host) return;
    m.host = host;
    if (!m.term.element) {
      m.term.open(host);
      if (m.term.element) {
        m.links?.attach(m.term.element);
        this.#watchInput(m, m.term.element);
        this.#watchPromptClicks(m, m.term.element);
        this.#applyFontFeatures(m);
      }
      if (!wantsDomForFontFeatures(this.#font)) this.#tryWebgl(m);
    }
    const before = { cols: m.term.cols, rows: m.term.rows };
    this.fitNow(id);
    this.focusPending(id);
    if (m.adopted) {
      m.adopted = false;
      this.#nudge(m, before);
    }
    if (!m.ptyId && !m.spawning && !m.exited) void this.#spawn(m);
  }

  /**
   * Rebuild terminal `id` (running `profile`) on a PTY that already runs: the xterm starts at the
   * PTY's size, redraws its replay, then follows its output (or shows how it ended). With no
   * `pty` (it is gone) the terminal shows that it ended; a shell starts again on Enter.
   */
  adopt(
    id: string,
    profile: TerminalProfile,
    pty: JoinedPty | undefined,
    home?: string,
  ): void {
    this.create(id, profile);
    const m = this.#terms.get(id)!;
    m.home = home;
    if (!pty) {
      m.exited = true;
      m.term.write(
        `${DIM}[this terminal ended while its window was closed]${RESET}\r\n`,
      );
      return;
    }
    m.ptyId = pty.id;
    m.adopted = true;
    if (pty.cols !== m.term.cols || pty.rows !== m.term.rows) {
      m.term.resize(Math.max(2, pty.cols), Math.max(1, pty.rows));
    }
    if (pty.data) {
      m.replaying = true;
      m.term.write(pty.data, () => {
        m.replaying = false;
        // A command still running when the window closed is still running.
        if (m.marks.running) this.#events.onCommandRunning?.(m.id, true);
      });
    }
    if (pty.exit) {
      m.exited = true;
      m.term.write(`\r\n${DIM}${this.#exitBanner(m, pty.exit)}${RESET}\r\n`);
      return;
    }
    this.#wire(m, pty.id);
  }

  /**
   * A full-screen program (the alternate screen is up after the replay) redraws only when its
   * size changes: when the fit kept the size, resize its PTY one row smaller and back.
   */
  #nudge(m: Managed, before: { cols: number; rows: number }): void {
    if (!m.ptyId || m.exited || m.term.buffer.active.type !== "alternate") {
      return;
    }
    if (m.term.cols !== before.cols || m.term.rows !== before.rows) return;
    const { cols, rows } = m.term;
    const pty = m.ptyId;
    void this.#backend.resize(pty, cols, Math.max(1, rows - 1))
      .then(() => this.#backend.resize(pty, cols, rows)).catch(() => {});
  }

  /**
   * Mark the user's input events on the terminal's element, in the capture phase (before xterm's
   * own listeners turn them into data). A mark lasts until the chunk claims it or the task ends.
   * xterm sends an IME composition's text from a timeout of its own, so that mark outlives one
   * more task.
   */
  #watchInput(m: Managed, el: HTMLElement): void {
    const mark = (origin: InputOrigin, hops: number) => {
      m.origin = origin;
      if (m.originTimer !== undefined) clearTimeout(m.originTimer);
      const clear = () => {
        m.origin = null;
        m.originTimer = undefined;
      };
      m.originTimer = setTimeout(
        hops > 1 ? () => (m.originTimer = setTimeout(clear, 0)) : clear,
        0,
      );
    };
    for (const type of ["keydown", "keypress", "input"]) {
      el.addEventListener(type, () => mark("key", 1), true);
    }
    el.addEventListener("compositionend", () => mark("key", 2), true);
    el.addEventListener("paste", () => mark("paste", 1), true);
  }

  /**
   * The user's input `data` in terminal `m`: to its PTY, and, when `m` broadcasts, to the other
   * members too (a big paste is held for confirmation instead).
   */
  #input(m: Managed, data: string, origin: InputOrigin): void {
    if (this.#locked.has(m.id)) return;
    const others = this.#othersFor(m.id, data, origin);
    if (
      others.length > 0 && origin === "paste" && pasteNeedsConfirm(data) &&
      this.#events.onBroadcastPaste
    ) {
      this.#events.onBroadcastPaste(m.id, data, others.length + 1);
      return;
    }
    this.#send(m, others, data, origin);
  }

  /** The other members a chunk from `id` goes to (none unless `id` broadcasts). */
  #othersFor(id: string, data: string, origin: InputOrigin): Managed[] {
    return broadcastTargets(
      id,
      data,
      origin,
      this.#broadcast,
      (x) => this.#writable(x) !== undefined,
    ).map((x) => this.#writable(x)!);
  }

  /** Write `data` to `m` and to `others` (a paste rewrapped for each one's bracketed mode). */
  #send(m: Managed, others: Managed[], data: string, origin: InputOrigin) {
    this.#write(m, data);
    for (const t of others) {
      this.#write(
        t,
        origin === "paste"
          ? pasteFor(data, t.term.modes.bracketedPasteMode)
          : data,
      );
    }
  }

  /** Terminal `id` when it has a running, unlocked PTY to write to. */
  #writable(id: string): Managed | undefined {
    if (this.#locked.has(id)) return undefined;
    const t = this.#terms.get(id);
    return t && !t.disposed && !t.exited && t.ptyId ? t : undefined;
  }

  #write(m: Managed, data: string): void {
    if (this.#locked.has(m.id)) return;
    if (m.ptyId && !m.exited) {
      this.#events.onInput?.(m.id, data);
      void this.#backend.write(m.ptyId, data).catch(() => {});
    }
  }

  /** Write raw bytes/text directly to terminal `id`'s PTY (e.g. a user `send_text` keybind). */
  writeText(id: string, data: string): void {
    const m = this.#terms.get(id);
    if (!m || m.disposed || !data) return;
    this.#write(m, data);
  }

  /**
   * Handle Option+click on the active prompt line (moves the shell cursor horizontally) and
   * Option+triple-click on command output (selects that command's OSC 133 output range).
   */
  #watchPromptClicks(m: Managed, el: HTMLElement): void {
    const onMouseDown = (e: MouseEvent) => {
      if (e.button !== 0 || !e.altKey || e.metaKey || e.ctrlKey) return;
      const screen = el.querySelector(".xterm-screen") as HTMLElement | null;
      if (!screen) return;
      const rect = screen.getBoundingClientRect();
      if (
        rect.width <= 0 || rect.height <= 0 || m.term.cols <= 0 ||
        m.term.rows <= 0
      ) {
        return;
      }
      const col = Math.max(
        0,
        Math.min(
          m.term.cols - 1,
          Math.floor(((e.clientX - rect.left) / rect.width) * m.term.cols),
        ),
      );
      const row = Math.max(
        0,
        Math.min(
          m.term.rows - 1,
          Math.floor(((e.clientY - rect.top) / rect.height) * m.term.rows),
        ),
      );
      if (e.detail >= 3) {
        const line = m.term.buffer.active.viewportY + row;
        if (this.selectCommandOutput(m.id, line) !== null) {
          e.preventDefault();
          e.stopPropagation();
        }
        return;
      }
      if (e.detail === 1 && this.optionClickPrompt(m.id, col, row)) {
        e.preventDefault();
      }
    };
    const onPointerMove = () => {
      if (el.hasAttribute("data-hide-cursor")) {
        el.removeAttribute("data-hide-cursor");
      }
    };
    el.addEventListener("mousedown", onMouseDown, true);
    el.addEventListener("pointermove", onPointerMove, { passive: true });
    m.unsubs.push(() => {
      el.removeEventListener("mousedown", onMouseDown, true);
      el.removeEventListener("pointermove", onPointerMove);
    });
  }

  /**
   * Pixel rect `{ x, y, width, height }` of terminal `id`'s active cursor relative to its host
   * element, used by the WebGL GLSL cursor-smear shader overlay (`app/terminal-shader-canvas.tsx`).
   */
  cursorPixelRect(
    id: string,
  ): { x: number; y: number; width: number; height: number } | null {
    const m = this.#terms.get(id);
    if (!m || m.disposed || !m.host || m.term.cols <= 0 || m.term.rows <= 0) {
      return null;
    }
    const screen = m.host.querySelector(".xterm-screen") as HTMLElement | null;
    if (!screen) return null;
    const hostRect = m.host.getBoundingClientRect();
    const screenRect = screen.getBoundingClientRect();
    if (screenRect.width <= 0 || screenRect.height <= 0) return null;
    const cellW = screenRect.width / m.term.cols;
    const cellH = screenRect.height / m.term.rows;
    const buf = m.term.buffer.active;
    const x = (screenRect.left - hostRect.left) + buf.cursorX * cellW;
    const y = (screenRect.top - hostRect.top) + buf.cursorY * cellH;
    return { x, y, width: cellW, height: cellH };
  }

  /** Approximate terminal cell pixel dimensions for overlay placement (`<KittyGraphicsOverlay>`). */
  cellSize(id: string): { width: number; height: number } {
    const rect = this.cursorPixelRect(id);
    if (rect && rect.width > 0 && rect.height > 0) {
      return { width: rect.width, height: rect.height };
    }
    return {
      width: Math.max(6, Math.round(this.#font.fontSize * 0.6)),
      height: Math.max(
        12,
        Math.round(this.#font.fontSize * this.#font.lineHeight),
      ),
    };
  }

  /** Return the currently selected text in terminal `id` (empty string when none). */
  getSelection(id: string): string {
    const m = this.#terms.get(id);
    if (!m || m.disposed) return "";
    return m.term.getSelection();
  }

  /**
   * Extract scrollback + viewport text from terminal `id`'s active buffer, joining wrapped rows
   * and trimming trailing blank lines.
   */
  getBufferText(id: string, maxLines?: number): string {
    const m = this.#terms.get(id);
    if (!m || m.disposed) return "";
    const buf = m.term.buffer.active;
    if (buf.length <= 0) return "";
    const end = buf.length - 1;
    const start = maxLines !== undefined && maxLines > 0
      ? Math.max(0, end - Math.trunc(maxLines) + 1)
      : 0;
    return extractSpanText((line) => buf.getLine(line), start, end).replace(
      /(?:\r?\n[ \t]*)+$/,
      "",
    );
  }

  /** Select the entire scrollback + viewport buffer in terminal `id`. */
  selectAll(id: string): void {
    const m = this.#terms.get(id);
    if (!m || m.disposed) return;
    m.term.selectAll();
  }

  /** Clear terminal `id`'s scrollback and viewport buffer. */
  clearBuffer(id: string): void {
    const m = this.#terms.get(id);
    if (!m || m.disposed) return;
    m.term.clear();
  }

  /** Clear terminal `id`'s scrollback and viewport (Ghostty `clear_screen` keybind). */
  clear(id: string): void {
    this.clearBuffer(id);
  }

  /**
   * Jump terminal `id`'s scrollback viewport to the previous or next OSC 133 prompt mark.
   * Returns `true` when a prompt existed in that direction.
   */
  jumpToPrompt(id: string, dir: "prev" | "next"): boolean {
    const m = this.#terms.get(id);
    if (!m || m.disposed) return false;
    const target = adjacentPromptLine(
      m.spans,
      m.term.buffer.active.viewportY,
      dir,
    );
    if (target === null) return false;
    m.term.scrollToLine(target);
    return true;
  }

  /**
   * Select a command's OSC 133 output in terminal `id` (the command at `bufferLine`, or the most
   * recent completed command when omitted) and return its text (`null` when none is recorded).
   */
  selectCommandOutput(id: string, bufferLine?: number): string | null {
    const m = this.#terms.get(id);
    if (!m || m.disposed) return null;
    const span = bufferLine !== undefined
      ? commandSpanAtLine(m.spans, bufferLine)
      : lastCompletedSpan(m.spans);
    if (
      !span || span.outputStartLine === undefined ||
      span.outputEndLine === undefined
    ) {
      return null;
    }
    m.term.selectLines(span.outputStartLine, span.outputEndLine);
    m.term.scrollToLine(span.outputStartLine);
    return extractSpanText(
      (line) => m.term.buffer.active.getLine(line),
      span.outputStartLine,
      span.outputEndLine,
    );
  }

  /** Read the most recent `maxLines` lines from terminal `id`'s active buffer. */
  recentOutput(id: string, maxLines = 150): string {
    const m = this.#terms.get(id);
    if (!m || m.disposed) return "";
    const buf = m.term.buffer.active;
    const end = Math.max(0, buf.length - 1);
    const start = Math.max(0, end - Math.max(1, maxLines) + 1);
    return extractSpanText((line) => buf.getLine(line), start, end).trimEnd();
  }

  #notifySpans(id: string): void {
    const listeners = this.#spanListeners.get(id);
    if (!listeners) return;
    for (const cb of listeners) cb();
  }

  /** Subscribe to OSC 133 command-block updates for terminal `id`. */
  onSpansChange(id: string, cb: () => void): () => void {
    let set = this.#spanListeners.get(id);
    if (!set) {
      set = new Set();
      this.#spanListeners.set(id, set);
    }
    set.add(cb);
    return () => {
      set?.delete(cb);
      if (set && set.size === 0) this.#spanListeners.delete(id);
    };
  }

  /** Snapshot of recorded OSC 133 command spans for terminal `id`. */
  commandSpans(id: string): CommandSpan[] {
    const m = this.#terms.get(id);
    if (!m || m.disposed) return [];
    return m.spans.map((s) => ({ ...s }));
  }

  /** Extract output text for a recorded `CommandSpan` in terminal `id`. */
  readSpanOutput(id: string, span: CommandSpan): string {
    const m = this.#terms.get(id);
    if (!m || m.disposed) return "";
    const buf = m.term.buffer.active;
    const start = span.outputStartLine ?? span.promptLine;
    const end = span.outputEndLine ?? Math.max(start, buf.baseY + buf.cursorY);
    return extractSpanText((line) => buf.getLine(line), start, end);
  }

  /** Read the most recent `maxLines` lines from terminal `id`'s active buffer. */
  readRecentOutput(id: string, maxLines = 120): string {
    return this.recentOutput(id, maxLines);
  }

  /** Scroll terminal `id` to an absolute 0-based buffer line. */
  scrollToBufferLine(id: string, line: number): void {
    const m = this.#terms.get(id);
    if (!m || m.disposed) return;
    m.term.scrollToLine(Math.max(0, line));
  }

  /** Search terminal `id`'s active scrollback buffer for `query`. */
  searchScrollback(
    id: string,
    query: string,
    opts?: ScrollbackFindOptions,
  ): ScrollbackSearchResult {
    const m = this.#terms.get(id);
    if (!m || m.disposed) return { matches: [], truncated: false };
    const buf = m.term.buffer.active;
    return searchScrollbackLines(
      buf.length,
      (line) => buf.getLine(line)?.translateToString(true) ?? "",
      query,
      opts,
    );
  }

  /** Highlight and scroll to `match` in terminal `id`. */
  selectScrollbackMatch(id: string, match: ScrollbackMatch | null): void {
    const m = this.#terms.get(id);
    if (!m || m.disposed) return;
    if (!match) {
      m.term.clearSelection();
      return;
    }
    m.term.select(match.col, match.line, match.length);
    m.term.scrollToLine(Math.max(0, match.line - 3));
  }
  /**
   * Option+click on the active prompt line: move the shell cursor horizontally to `col` when
   * no command is running and the click landed on the cursor's row.
   */
  optionClickPrompt(id: string, col: number, viewportRow: number): boolean {
    const m = this.#writable(id);
    if (!m || m.marks.running !== null) return false;
    const buf = m.term.buffer.active;
    if (buf.type !== "normal") return false;
    const clickedLine = buf.viewportY + viewportRow;
    const cursorLine = buf.baseY + buf.cursorY;
    if (clickedLine !== cursorLine) return false;
    const seq = optionClickCursorSeq(buf.cursorX, col);
    if (!seq) return false;
    this.#write(m, seq);
    return true;
  }

  /**
   * Broadcast to these tiles (two or more; fewer, or `null`, turns it off). Typing in a member
   * reaches every member; typing anywhere else reaches that tile alone.
   */
  setBroadcast(members: ReadonlySet<string> | null): void {
    this.#broadcast = members && members.size >= 2 ? new Set(members) : null;
  }

  /**
   * Send a paste held by `onBroadcastPaste`: to `id` alone, or to every member as they are now
   * (when `id` is still one of them).
   */
  sendHeldPaste(id: string, data: string, toAll: boolean): void {
    const m = this.#writable(id);
    if (!m) return;
    this.#send(
      m,
      toAll ? this.#othersFor(id, data, "paste") : [],
      data,
      "paste",
    );
  }

  /** Clickable links for `m` (lib/terminal-links.ts): where its paths point, and what a click does. */
  #links(m: Managed): TerminalLinks {
    return new TerminalLinks(m.term, {
      platform: this.#events.platform ?? "mac",
      context: () =>
        m.profile.kind === "ssh"
          ? { remote: true, cwd: m.remoteCwd }
          : { remote: false, cwd: () => this.#linkCwd(m) },
      resolve: (cwd, paths) => this.#backend.linkResolve(cwd, paths),
      activate: (hit, e) => this.#events.onLink?.(m.id, hit, e, "open"),
      menu: (hit, e) => this.#events.onLink?.(m.id, hit, e, "menu"),
    });
  }

  /** A local tile's directory: its foreground process's, else OSC 7's, else where it started. */
  async #linkCwd(m: Managed): Promise<string | undefined> {
    const now = Date.now();
    if (!m.infoCwd || now - m.infoCwd.at > LINK_CWD_TTL_MS) {
      let cwd: string | undefined;
      if (m.ptyId && !m.exited) {
        cwd = await this.#backend.info(m.ptyId).then(
          (i) => i.cwd,
          () => undefined,
        );
      }
      m.infoCwd = { at: now, cwd };
    }
    return m.infoCwd.cwd ?? m.localCwd ?? m.home;
  }

  #tryWebgl(m: Managed): void {
    if (!this.#webglOk) return;
    try {
      const webgl = new WebglAddon();
      webgl.onContextLoss(() => {
        // Fall back to the DOM renderer for this terminal; xterm re-renders on dispose.
        try {
          webgl.dispose();
        } catch { /* already gone */ }
        m.webgl = null;
      });
      m.term.loadAddon(webgl);
      m.webgl = webgl;
    } catch {
      // No WebGL here (or it failed to initialise): the DOM renderer is already active.
      this.#webglOk = false;
      m.webgl = null;
    }
  }

  async #spawn(m: Managed): Promise<void> {
    m.spawning = true;
    try {
      if (m.profile.kind !== "ssh" && m.profile.sandbox) {
        // The first sandboxed tile starts the container (a first image pull can take minutes).
        m.term.write(`${DIM}[starting the sandbox…]${RESET}\r\n`);
        await this.#backend.sandboxEnsure(this.#sandbox);
      }
      const { cols, rows } = m.term;
      const spawned = await this.#backend.spawn({
        cols,
        rows,
        shellAutoInject: terminalUxStore.get().shellAutoInject,
        ...(await this.#command(m.profile)),
      });
      if (m.disposed) {
        void this.#backend.kill(spawned.id).catch(() => {});
        return;
      }
      m.ptyId = spawned.id;
      m.home ??= spawned.cwd;
      m.exited = false;
      this.#wire(m, spawned.id);
      // The size may have changed while spawning.
      if (m.term.cols !== cols || m.term.rows !== rows) {
        void this.#backend.resize(spawned.id, m.term.cols, m.term.rows).catch(
          () => {},
        );
      }
      this.#events.onSpawned?.(m.id);
    } catch (error) {
      m.exited = true;
      const why = error instanceof Error ? error.message : String(error);
      m.term.write(`\r\n${DIM}${spawnFailure(m.profile, why)}${RESET}\r\n`);
      this.#events.onSpawnError?.(m.id, error);
    } finally {
      m.spawning = false;
    }
  }

  /** Follow PTY `ptyId`'s output and exit in terminal `m`. */
  #wire(m: Managed, ptyId: string): void {
    m.unsubs.push(this.#backend.onData(ptyId, (data) => {
      if (m.disposed) return;
      m.syncOutput.write(data);
      this.#events.onOutput?.(m.id, data);
      const now = Date.now();
      if (now - m.lastActivity >= ACTIVITY_THROTTLE_MS) {
        m.lastActivity = now;
        this.#events.onActivity(m.id);
      }
    }));
    const fg = this.#backend.onForeground?.(ptyId, () => {
      if (!m.disposed && m.ptyId === ptyId) this.#events.onForeground?.(m.id);
    });
    if (fg) m.unsubs.push(fg);
    m.unsubs.push(this.#backend.onExit(ptyId, (exit) => {
      if (m.disposed || m.ptyId !== ptyId) return;
      m.syncOutput.flush();
      m.writeBatcher.flush();
      m.kittyKeys.reset();
      m.kittyGfx.reset();
      m.exited = true;
      m.term.write(`\r\n${DIM}${this.#exitBanner(m, exit)}${RESET}\r\n`);
      this.#events.onExit(m.id, exit);
    }));
  }

  /**
   * `spawn`'s command for a profile: nothing for the default login shell, the picked shell's
   * path, an agent tool's program, or the `ssh` argv the backend builds.
   */
  async #command(
    profile: TerminalProfile,
  ): Promise<
    {
      shell?: string;
      program?: string;
      args?: string[];
      agent?: string;
      ollamaModel?: string;
      sandbox?: boolean;
      cwd?: string;
      taskSpaceEnv?: {
        QUTTY_PORT_OFFSET: string;
        QUTTY_WORKTREE_ID: string;
        PORT: string;
      };
      loginBrowser?: boolean;
    }
  > {
    const sandbox = profile.kind !== "ssh" && profile.sandbox
      ? { sandbox: true }
      : {};
    switch (profile.kind) {
      case "shell": {
        const cwd = profile.cwd && !profile.sandbox ? { cwd: profile.cwd } : {};
        const taskSpaceEnv = profile.taskSpaceEnv && !profile.sandbox
          ? { taskSpaceEnv: profile.taskSpaceEnv }
          : {};
        return profile.shell
          ? { shell: profile.shell, ...sandbox, ...cwd, ...taskSpaceEnv }
          : { ...sandbox, ...cwd, ...taskSpaceEnv };
      }
      case "agent":
        // `agent` lets the hub add the flags that connect it (desktop/hub.ts).
        if (profile.plain) {
          return {
            program: profile.program,
            args: profile.args ?? [],
            ...(profile.loginBrowser ? { loginBrowser: true } : {}),
          };
        }
        return profile.ollamaModel !== undefined
          ? {
            program: profile.program,
            args: profile.args ?? [],
            agent: profile.name,
            ollamaModel: profile.ollamaModel,
          }
          : {
            program: profile.program,
            args: profile.args ?? [],
            agent: profile.name,
            ...sandbox,
            ...(profile.cwd && !profile.sandbox ? { cwd: profile.cwd } : {}),
          };
      case "ssh": {
        const { program, args } = await this.#backend.sshCommand(
          profile.target,
        );
        return { program, args };
      }
    }
  }

  /**
   * Start a fresh PTY in an exited terminal. A shell's screen is cleared first; an SSH tile
   * (Reconnect) keeps what the last session printed above a separator.
   */
  async restart(id: string, force = false): Promise<void> {
    const m = this.#terms.get(id);
    if (!m || m.disposed || m.spawning || (!m.exited && !force)) return;
    for (const u of m.unsubs.splice(0)) u();
    // The ended PTY is released (the backend keeps an ended one for a reattach until then).
    if (m.ptyId) void this.#backend.kill(m.ptyId).catch(() => {});
    m.ptyId = null;
    m.exited = false;
    m.remoteCwd = undefined;
    if (m.profile.kind === "ssh") {
      m.term.write(`${DIM}[reconnecting…]${RESET}\r\n`);
    } else m.term.reset();
    this.#events.onRestart(id);
    await this.#spawn(m);
  }

  /** Mark a terminal hidden (overflow): no fits until it is shown again. */
  setHidden(id: string, hidden: boolean): void {
    const m = this.#terms.get(id);
    if (!m || m.hidden === hidden) return;
    m.hidden = hidden;
    if (!hidden) this.scheduleFit(id);
  }

  /** Fit after a short quiet period (coalesces the frames of a size transition). */
  scheduleFit(id: string, delay = FIT_DEBOUNCE_MS): void {
    const m = this.#terms.get(id);
    if (!m || m.disposed) return;
    if (m.fitTimer !== undefined) clearTimeout(m.fitTimer);
    m.fitTimer = setTimeout(() => {
      m.fitTimer = undefined;
      this.fitNow(id);
    }, delay);
  }

  /** Fit now; resizes the PTY when the grid changed. */
  fitNow(id: string): void {
    const m = this.#terms.get(id);
    if (!m || m.disposed || m.hidden || !m.host || !m.term.element) return;
    if (m.host.clientWidth < 20 || m.host.clientHeight < 20) return;
    if (m.fontStale) {
      m.fontStale = false;
      this.#remeasure(m);
      this.#clearAtlas(m);
    }
    let dims: { cols: number; rows: number } | undefined;
    try {
      dims = m.fit.proposeDimensions();
    } catch {
      return;
    }
    if (!dims || !Number.isFinite(dims.cols) || !Number.isFinite(dims.rows)) {
      return;
    }
    const cols = Math.max(2, dims.cols);
    const rows = Math.max(1, dims.rows);
    if (cols === m.term.cols && rows === m.term.rows) return;
    m.term.resize(cols, rows);
    if (m.ptyId && !m.exited) {
      void this.#backend.resize(m.ptyId, cols, rows).catch(() => {});
    }
  }

  focus(id: string): void {
    const m = this.#terms.get(id);
    this.#pendingFocus = null;
    if (!m || m.disposed) return;
    // Not opened yet (a terminal created this tick) or not displayed yet (a parked overflow tile,
    // `display: none`): keep the request; the tile calls `focusPending` once it is on screen.
    if (m.term.element) m.term.focus();
    if (!this.hasFocus(id)) this.#pendingFocus = id;
  }

  /** Fulfil a `focus(id)` that arrived before `id` could take keyboard focus. */
  focusPending(id: string): void {
    if (this.#pendingFocus !== id) return;
    const m = this.#terms.get(id);
    if (!m || m.disposed || !m.term.element) return;
    m.term.focus();
    if (this.hasFocus(id)) this.#pendingFocus = null;
  }

  /** Whether xterm's textarea for `id` currently has keyboard focus. */
  hasFocus(id: string): boolean {
    const m = this.#terms.get(id);
    const active = globalThis.document?.activeElement;
    return !!m && !!active && !!m.host && m.host.contains(active);
  }

  /** What terminal `id` runs (`undefined` when unknown). */
  profile(id: string): TerminalProfile | undefined {
    return this.#terms.get(id)?.profile;
  }

  /**
   * The id of the PTY behind terminal `id` (`pty-3`; the agent hub keys its tiles by it), or
   * `null` while none is running. It changes when the terminal restarts.
   */
  ptyId(id: string): string | null {
    return this.#terms.get(id)?.ptyId ?? null;
  }

  /** The folder terminal `id`'s shell started in (titles are shortened against it). */
  home(id: string): string | undefined {
    return this.#terms.get(id)?.home;
  }

  /**
   * Local terminal `id`'s working folder (its foreground process's, else OSC 7's, else where it
   * started); `undefined` for an SSH tile, an unknown id, or when nobody can tell.
   */
  async cwd(id: string): Promise<string | undefined> {
    const m = this.#terms.get(id);
    if (!m || m.profile.kind === "ssh" || m.profile.sandbox) return undefined;
    return await this.#linkCwd(m);
  }

  /**
   * Local terminal `id`'s working folder as last known, without asking the backend (the last
   * {@linkcode cwd} answer, else OSC 7's, else where it started): what a saved session keeps.
   */
  lastCwd(id: string): string | undefined {
    const m = this.#terms.get(id);
    if (!m || m.profile.kind === "ssh" || m.profile.sandbox) return undefined;
    return m.infoCwd?.cwd ?? m.localCwd ?? m.home;
  }

  /** An SSH tile's remote working directory, from its last OSC 7 report. */
  remoteCwd(id: string): string | undefined {
    return this.#terms.get(id)?.remoteCwd;
  }

  /** The foreground process info and the shell's home, for titles. */
  async info(
    id: string,
  ): Promise<{ info: PtyProcessInfo; home: string | undefined } | null> {
    const m = this.#terms.get(id);
    if (!m || m.disposed || !m.ptyId || m.exited) return null;
    try {
      return { info: await this.#backend.info(m.ptyId), home: m.home };
    } catch {
      return null;
    }
  }

  /** Test-only: the link under terminal `id`'s pointer (`null` when unknown). */
  linkState(id: string): LinkHoverState | null {
    return this.#terms.get(id)?.links?.state() ?? null;
  }

  /** Test-only: the buffer text, grid size and PTY id of `id` (`null` when unknown). */
  debugState(id: string): TerminalDebugState | null {
    const m = this.#terms.get(id);
    if (!m) return null;
    const buf = m.term.buffer.active;
    const lines: string[] = [];
    for (let i = 0; i < buf.length; i++) {
      lines.push(buf.getLine(i)?.translateToString(true) ?? "");
    }
    return {
      text: lines.join("\n"),
      cols: m.term.cols,
      rows: m.term.rows,
      ptyId: m.ptyId,
      exited: m.exited,
      fontFamily: String(m.term.options.fontFamily ?? ""),
      fontSize: Number(m.term.options.fontSize),
      lineHeight: Number(m.term.options.lineHeight),
      fontWeight: String(m.term.options.fontWeight ?? ""),
      background: String(m.term.options.theme?.background ?? ""),
    };
  }

  /** Kill (or, once it ended, release) the PTY and dispose the xterm instance. */
  dispose(id: string, keepPty = false): void {
    const m = this.#terms.get(id);
    if (!m) return;
    m.disposed = true;
    this.#terms.delete(id);
    this.#locked.delete(id);
    m.syncOutput.dispose();
    m.writeBatcher.dispose();
    m.kittyKeys.reset();
    m.kittyGfx.reset();
    if (m.fitTimer !== undefined) clearTimeout(m.fitTimer);
    if (m.originTimer !== undefined) clearTimeout(m.originTimer);
    if (m.title) clearTimeout(m.title.timer);
    for (const u of m.unsubs.splice(0)) u();
    m.links?.dispose();
    if (m.ptyId && !keepPty) void this.#backend.kill(m.ptyId).catch(() => {});
    try {
      m.webgl?.dispose();
    } catch { /* ignore */ }
    try {
      m.term.dispose();
    } catch { /* ignore */ }
  }

  /**
   * Dispose every xterm instance (the page goes away). The PTYs keep running for the next window
   * that shows this workspace, unless `killPtys`.
   */
  disposeAll(killPtys = false): void {
    this.#unwatchFonts?.();
    this.#unwatchFonts = null;
    for (const id of [...this.#terms.keys()]) this.dispose(id, !killPtys);
  }
}
