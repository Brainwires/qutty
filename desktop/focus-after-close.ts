// Which window gets the keyboard once a window of the app closes. Closing the window in use leaves
// AppKit to pick the next key window by itself, and when it finds none it can take (the only
// windows left in front are the companion's non-activating panels, or the close came from code
// a moment after the window had the keyboard) macOS hands the activation to another app: the user
// is dropped into Chrome with Qutty's other windows still open. So the app says which window comes
// next: the workspace window used most recently that is still open and showing.
//
// - Before a close made in Qutty (the page's own `closeWindow` and `endWindow`, a close button let
//   through by the close guard, "Close Window and End Its Shells", a tile mover's emptied window;
//   desktop/windows.ts `closeAppWindow`, the `session` extension's `closing`), the next window is
//   focused first, so the window closing no longer has the keyboard and AppKit has nothing to
//   choose ({@linkcode FocusKeeper.closing}).
// - After any other close (a close button without a close guard), the same window is focused once
//   the runtime reports the close ({@linkcode FocusKeeper.closed}), unless another window of the
//   app took the keyboard in between (AppKit chose one already).
// - Only when the window closing was the one in use (the workspace window that had the keyboard
//   last) and the app was in use: a background window closed while another app is in front never
//   brings Qutty forward.
// - The companion's windows (the floating companion, its docks over web tiles: desktop/
//   companion-window.ts `isCompanionWindow`) and the tray panel are never chosen, and their own
//   closes never move the keyboard: they are non-activating panels (`focusable: false`).
//
// Recency comes from the runtime windows' own `focus` / `blur` events (followed here, as the
// registry does in Denext), with the workspace registry's focus order (the pages' `session.focus`)
// behind it for a window never followed. No runtime API is used directly: the keeper acts through
// what it is handed ({@linkcode FocusKeeper.install}), so it is tested without a window
// (tests/focus_after_close_test.ts).

/** A window still open, as the keeper chooses among them. */
export interface FocusCandidate {
  readonly id: string;
  /** `"panel"` (the tray's) is never chosen. */
  readonly kind: string;
  /** Whether it is showing (hidden and minimized windows are not chosen); `true` when unknown. */
  readonly visible?: boolean;
}

/** What {@linkcode nextFocusAfterClose} decides from. */
export interface NextFocusInput {
  /** The window closing (or just closed). */
  readonly closed: string;
  /** Window ids, the one that had the keyboard last first (may include `closed` and gone ones). */
  readonly recency: readonly string[];
  /** The open windows (`closed` among them or not). */
  readonly open: readonly FocusCandidate[];
  /** Whether window `id` is one of the companion's (never chosen, never moves the keyboard). */
  isAuxiliary(id: string): boolean;
  /** The window to give the keyboard to when it can take it (a tile's new window). */
  readonly prefer?: string;
}

/** Whether `w` can be given the keyboard after a close. */
function canTakeFocus(
  w: FocusCandidate,
  closed: string,
  isAuxiliary: (id: string) => boolean,
): boolean {
  return w.id !== closed && w.kind !== "panel" && w.visible !== false &&
    !isAuxiliary(w.id);
}

/**
 * The window to focus because window `closed` closes: `undefined` when nothing should move (an
 * auxiliary window closed, the window closing was not the one in use, or no workspace window is
 * left). Otherwise `prefer` when it can take the keyboard, else the open window used most
 * recently, else the first open window never focused.
 */
export function nextFocusAfterClose(input: NextFocusInput): string | undefined {
  const { closed, recency, open, isAuxiliary } = input;
  if (isAuxiliary(closed)) return undefined;
  // The window in use: the first window of the app's own in the recency (the companion's chat
  // box may hold the keyboard over it). With none known, the closing one is taken as in use.
  const inUse = recency.find((id) => !isAuxiliary(id));
  if (inUse !== undefined && inUse !== closed) return undefined;
  const able = open.filter((w) => canTakeFocus(w, closed, isAuxiliary));
  if (input.prefer !== undefined && able.some((w) => w.id === input.prefer)) {
    return input.prefer;
  }
  const ids = new Set(able.map((w) => w.id));
  return recency.find((id) => ids.has(id)) ?? able[0]?.id;
}

/** The slice of a runtime window (`Deno.BrowserWindow`) whose focus is followed. */
export interface FocusEventTarget {
  addEventListener(type: string, fn: () => void): void;
  removeEventListener(type: string, fn: () => void): void;
}

/** What {@linkcode FocusKeeper} acts through. */
export interface FocusKeeperDeps {
  /** The open windows. */
  windows(): readonly FocusCandidate[];
  /** Give window `id` the keyboard (`DesktopWindowRef.focus`: it activates the app). */
  focus(id: string): void;
  /** Whether window `id` is one of the companion's. */
  isAuxiliary(id: string): boolean;
  /** The workspace registry's focus order, behind the followed one (most recent first). */
  fallbackRecency?(): readonly string[];
  now?(): number;
}

/**
 * How long (ms) after the app's last window lost the keyboard the app still counts as in use: the
 * window closing gives the keyboard up as it closes, just before its close is reported.
 */
export const FOCUS_GRACE_MS = 750;

/** Whether `w` can be followed as a runtime window. */
function eventTarget(w: unknown): FocusEventTarget | undefined {
  const o = w as FocusEventTarget | null | undefined;
  return o && typeof o.addEventListener === "function" &&
      typeof o.removeEventListener === "function"
    ? o
    : undefined;
}

/** Keeps the keyboard in the app when one of its windows closes: see the module comment. */
export class FocusKeeper {
  #deps: FocusKeeperDeps | undefined;
  /** Followed windows, the one that had the keyboard last first. */
  #recency: string[] = [];
  /** Followed windows that have the keyboard now (one, in practice). */
  #focused = new Set<string>();
  /** When a followed window last lost the keyboard. */
  #lastBlur = -Infinity;
  /** Whether a window's focus or blur was heard at all. */
  #heard = false;
  /** Each followed window's unsubscribe. */
  #followed = new Map<string, () => void>();
  /** Windows whose close was handed off already ({@linkcode closing}). */
  #handedOff = new Set<string>();

  /** Act through `deps` (the `session` extension's host and the runtime's windows). */
  install(deps: FocusKeeperDeps): void {
    this.#deps = deps;
  }

  /** Follow window `id`'s focus through its runtime window (again: a no-op). */
  follow(id: string, runtimeWindow: unknown): void {
    if (this.#followed.has(id)) return;
    const w = eventTarget(runtimeWindow);
    if (!w) return;
    const focus = () => this.focused(id);
    const blur = () => this.blurred(id);
    w.addEventListener("focus", focus);
    w.addEventListener("blur", blur);
    this.#followed.set(id, () => {
      w.removeEventListener("focus", focus);
      w.removeEventListener("blur", blur);
    });
  }

  /** Window `id` took the keyboard. */
  focused(id: string): void {
    this.#heard = true;
    this.#focused.add(id);
    this.#recency = [id, ...this.#recency.filter((w) => w !== id)];
  }

  /** Window `id` lost the keyboard. */
  blurred(id: string): void {
    this.#heard = true;
    this.#focused.delete(id);
    this.#lastBlur = this.#now();
  }

  /**
   * Window `id` is about to be closed by the app (`prefer`: the window to give the keyboard to,
   * a tile's new window): the next window is focused now, before the close. Returns it.
   */
  closing(id: string, prefer?: string): string | undefined {
    const next = this.#next(id, prefer);
    if (next === undefined) return undefined;
    this.#handedOff.add(id);
    this.#focus(next);
    return next;
  }

  /**
   * Window `id` closed (`appQuitting`: for the quit, nothing moves): unless its close was handed
   * off already, the next window is focused now. Returns it.
   */
  closed(id: string, appQuitting = false): string | undefined {
    const handedOff = this.#handedOff.delete(id);
    const next = handedOff || appQuitting ? undefined : this.#next(id);
    this.#forget(id);
    if (next !== undefined) this.#focus(next);
    return next;
  }

  /** Stop following every window (tests). */
  reset(): void {
    for (const off of this.#followed.values()) off();
    this.#followed.clear();
    this.#recency = [];
    this.#focused.clear();
    this.#handedOff.clear();
    this.#lastBlur = -Infinity;
    this.#heard = false;
  }

  #next(id: string, prefer?: string): string | undefined {
    const deps = this.#deps;
    if (!deps || !this.#appInUse()) return undefined;
    const fallback = deps.fallbackRecency?.() ?? [];
    return nextFocusAfterClose({
      closed: id,
      recency: [
        ...this.#recency,
        ...fallback.filter((w) => !this.#recency.includes(w)),
      ],
      open: deps.windows(),
      isAuxiliary: (w) => deps.isAuxiliary(w),
      ...(prefer !== undefined ? { prefer } : {}),
    });
  }

  /**
   * Whether the app is in use: a followed window has the keyboard, or had it a moment ago. With
   * no focus event heard yet (a runtime without window events; the window focused at launch,
   * before it was followed) it is taken as in use.
   */
  #appInUse(): boolean {
    if (!this.#heard) return true;
    return this.#focused.size > 0 ||
      this.#now() - this.#lastBlur <= FOCUS_GRACE_MS;
  }

  #forget(id: string): void {
    this.#followed.get(id)?.();
    this.#followed.delete(id);
    this.#recency = this.#recency.filter((w) => w !== id);
    if (this.#focused.delete(id)) this.#lastBlur = this.#now();
  }

  #focus(id: string): void {
    try {
      this.#deps?.focus(id);
    } catch (err) {
      console.error(`window ${id}: could not focus it`, err);
    }
  }

  #now(): number {
    return (this.#deps?.now ?? Date.now)();
  }
}

const KEY = Symbol.for("qutty.focusKeeper");

/**
 * The app's focus keeper, shared by the `session` extension (which installs it and hears every
 * close), desktop.ts (which follows the windows open before it) and desktop/windows.ts (whose
 * `closeAppWindow` hands the keyboard off first). Kept on `globalThis`, as
 * desktop/workspace-host.ts's `workspaces` is, in case the loader gave them two copies of this
 * module.
 */
export const focusKeeper: FocusKeeper =
  ((globalThis as Record<symbol, unknown>)[KEY] as FocusKeeper | undefined) ??
    ((globalThis as Record<symbol, unknown>)[KEY] =
      new FocusKeeper()) as FocusKeeper;
