// The app tour (the steps: lib/tour/steps.ts; the engine: lib/tour/engine.ts): a card beside the
// part of the window a step is about, a spotlight round that part, Back / Next, and the keys.
//
// - Keys, only while the tour shows: Esc ends it, → or Enter goes on, ← goes back, Tab stays in
//   the card. Taken at the window (capture) and stopped there, so a menu the tour opened, the
//   Settings dialog or a terminal never sees them; a key with ⌘, Ctrl or Alt is never taken, so
//   no OS's shortcuts change. The workspace's own shortcuts step back meanwhile (app/workspace.tsx).
// - A native web view draws above all HTML: while the tour shows it counts as an overlay
//   (app/use-html-overlay.ts), so every web tile shows its snapshot and the card is never hidden.
// - The companion over a web tile is in a dock window laid over its place in this one
//   (lib/companion/dock.ts): its step points at that place, and the dock lets clicks through.
// - A step's `before` may open the `+` menu or the layout menu (a click on the bar's button, as a
//   user's), open Settings on a tab, or focus a tile; its `after` takes that back. A hook that
//   fails skips the step.
// - Accessible: the card is a `role="dialog"` named by its title, the keyboard moves into it at
//   each step, it follows the interface size (`--ui-scale`) and Reduce motion.
// - Auto-start (`useTourAutoStart`, decided by lib/tour/auto-start.ts): once, for a new install,
//   when the window is ready and no dialog or permission prompt is up.

import {
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "denext";
import { useHtmlOverlay } from "./use-html-overlay.ts";
import {
  getTour,
  type TourContext,
  type TourHost,
  type TourId,
  type TourMenu,
  type TourStep,
  tourText,
  type TourTileKind,
} from "../lib/tour/steps.ts";
import {
  leaveStep,
  prepareStep,
  reduceTour,
  TOUR_IDLE,
  type TourAction,
  type TourState,
} from "../lib/tour/engine.ts";
import {
  centerCard,
  findVisibleTarget,
  placeCard,
  type Rect,
  type TourAnchor,
} from "../lib/tour/placement.ts";
import {
  autoStartDecision,
  type AutoStartInput,
  storedSettingsState,
} from "../lib/tour/auto-start.ts";
import type { SettingsStorage, SettingsTab } from "../lib/workspace/store.ts";
import { isTestMode } from "../lib/test-hooks.ts";

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** The first visible match of a step's target selector (lib/tour/placement.ts). */
function findTarget(selector: string): HTMLElement | null {
  return findVisibleTarget(
    selector,
    (s) => document.querySelectorAll<HTMLElement>(s),
    (el) => el.getBoundingClientRect(),
  );
}

/** Wait (a little) for `selector` to match; whether it does. */
async function waitForSelector(selector: string, ms = 1000): Promise<boolean> {
  for (let t = 0; t <= ms; t += 50) {
    if (document.querySelector(selector)) return true;
    await wait(50);
  }
  return false;
}

/** The bar's menus: the button that toggles each, and the menu. */
const MENUS: Record<TourMenu, { toggle: string; menu: string }> = {
  launch: {
    toggle: "[data-testid=bar-new-menu]",
    menu: "[data-testid=launch-menu]",
  },
  layout: {
    toggle: "[data-testid=bar-pattern]",
    menu: "[data-testid=pattern-menu]",
  },
};

/** Open a bar menu as a click on its button does; whether it opened. */
function openBarMenu(menu: TourMenu): Promise<boolean> | boolean {
  const { toggle, menu: sel } = MENUS[menu];
  if (document.querySelector(sel)) return true;
  const button = document.querySelector<HTMLElement>(toggle);
  if (!button) return false;
  button.click();
  return waitForSelector(sel);
}

/** Close a bar menu (nothing when it is closed: a click elsewhere may have closed it). */
function closeBarMenu(menu: TourMenu): void {
  const { toggle, menu: sel } = MENUS[menu];
  if (document.querySelector(sel)) {
    document.querySelector<HTMLElement>(toggle)?.click();
  }
}

/** The tile entries `findTile` looks through (lib/workspace/store.ts `TerminalEntry`). */
export interface TileLike {
  id: string;
  web?: unknown;
  chat?: unknown;
  scm?: unknown;
  editor?: unknown;
  rmd?: unknown;
  vnc?: unknown;
  fleet?: unknown;
}

/** Determine the {@linkcode TourTileKind} of tile `t`. */
export function tileKindOf(t: TileLike): TourTileKind {
  if (t.chat !== undefined) return "agent";
  if (t.scm !== undefined) return "scm";
  if (t.web !== undefined) return "web";
  if (t.editor !== undefined) return "editor";
  if (t.rmd !== undefined) return "rmd";
  if (t.vnc !== undefined) return "vnc";
  if (t.fleet !== undefined) return "fleet";
  return "terminal";
}

/** The newest tile of `kind`, if any. */
function findTile(
  tiles: readonly TileLike[],
  kind: TourTileKind,
): string | null {
  return tiles.findLast((t) => tileKindOf(t) === kind)?.id ?? null;
}

/**
 * Something wants the user: a dialog (Settings, Connections, an install prompt, …) or an agent's
 * permission prompt, question or plan. The welcome tour waits.
 */
function pageBusy(): boolean {
  return document.querySelector(
    '[data-part="dialog"], [aria-modal="true"], [data-part="agent-permission"], [data-part="agent-question"], [data-part="agent-plan"]',
  ) !== null;
}

export interface UseTourOptions {
  openSettings(tab?: SettingsTab): void;
  closeSettings(): void;
  /** The workspace's tiles (read when a step focuses one). */
  tiles(): readonly TileLike[];
  focus(id: string): void;
  /** A tour ended (finished or left): it counts as seen. */
  onSeen(tour: TourId): void;
  /** The keyboard goes back to the focused tile. */
  refocus(): void;
}

export interface TourApi {
  /** A tour is showing. */
  active: boolean;
  start(tour?: TourId): void;
  close(): void;
  /** The tour's overlay (nothing while idle), its text written for `ctx`. */
  overlay(ctx: TourContext, reducedMotion: boolean): ReactNode;
}

/** What is on screen for the step: the target (`null`: in the middle) once it is ready. */
interface Shown {
  index: number;
  el: HTMLElement | null;
}

/** Where the spotlight and the card are drawn. */
interface Layout {
  spot: Rect | null;
  card: { x: number; y: number };
  anchor: TourAnchor | null;
}

/** The spotlight's margin round its target. */
const SPOT_PAD = 4;

export function useTour(opts: UseTourOptions): TourApi {
  const [state, setState] = useState<TourState>(TOUR_IDLE);
  const [shown, setShown] = useState<Shown | null>(null);
  const optsRef = useRef(opts);
  optsRef.current = opts;
  const dispatch = useCallback(
    (a: TourAction) => setState((s) => reduceTour(s, a)),
    [],
  );
  const active = state.tour !== null;
  useHtmlOverlay(active);

  const host: TourHost = {
    openMenu: openBarMenu,
    closeMenu: closeBarMenu,
    openSettings: (tab) => {
      optsRef.current.openSettings(tab);
      return waitForSelector("[data-testid=settings-panel]");
    },
    closeSettings: () => optsRef.current.closeSettings(),
    focusTile: (kind) => {
      const id = findTile(optsRef.current.tiles(), kind);
      if (id) optsRef.current.focus(id);
      return id !== null;
    },
  };
  const hostRef = useRef(host);
  hostRef.current = host;

  // Each step change is one transition, run after the one before it: leave the last step (its
  // `after`), get this one ready (its `before`, its target), show it or skip it.
  const chain = useRef<Promise<void>>(Promise.resolve());
  /** The step whose state the window is in (its `before` ran), and its tour. */
  const applied = useRef<{ tour: TourId; step: TourStep } | null>(null);
  const token = useRef(0);
  useEffect(() => {
    const mine = ++token.current;
    const live = () => token.current === mine;
    setShown(null);
    const { tour, index } = state;
    chain.current = chain.current.then(async () => {
      const h = hostRef.current;
      const last = applied.current;
      const steps = tour ? getTour(tour) : [];
      const step = steps[index];
      if (!tour || !step) {
        // Ended: take the last step's state back, and the tour counts as seen.
        applied.current = null;
        if (!last) return;
        await leaveStep(last.step, undefined, h, wait);
        optsRef.current.onSeen(last.tour);
        optsRef.current.refocus();
        return;
      }
      if (!live()) return;
      const prev = last?.tour === tour ? last.step : undefined;
      if (last) await leaveStep(last.step, prev && step, h, wait);
      applied.current = { tour, step };
      const ready = await prepareStep(step, prev, {
        host: h,
        find: findTarget,
        wait,
        cancelled: () => !live(),
      });
      if (!live() || ready.kind === "cancelled") return;
      if (ready.kind === "skip") {
        if (!ready.quiet) {
          console.warn(`tour: skipped step "${step.id}" (${ready.reason})`);
        }
        dispatch({ type: "skip" });
        return;
      }
      setShown({ index, el: ready.target });
    }).catch((err) => console.warn("tour: a step failed", err));
  }, [state.tour, state.index]);

  const start = useCallback((tour: TourId = "welcome") => {
    dispatch({ type: "close" });
    // A tour started over a running one starts from its first step.
    setTimeout(() => dispatch({ type: "start", tour }), 0);
  }, []);
  const close = useCallback(() => dispatch({ type: "close" }), []);

  // The keys, only while a tour shows.
  const cardRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const card = cardRef.current;
      const target = e.target instanceof Element ? e.target : null;
      switch (e.key) {
        case "Escape":
          dispatch({ type: "close" });
          break;
        case "ArrowRight":
          dispatch({ type: "next" });
          break;
        case "ArrowLeft":
          dispatch({ type: "prev" });
          break;
        case "Enter":
          // A button of the card does its own thing (Back on Back).
          if (card && target?.closest("button") && card.contains(target)) {
            return;
          }
          dispatch({ type: "next" });
          break;
        case "Tab":
          if (!card) break;
          trapTab(card, e);
          return void e.stopImmediatePropagation();
        default:
          return;
      }
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    globalThis.addEventListener("keydown", onKey, true);
    return () => globalThis.removeEventListener("keydown", onKey, true);
  }, [active]);

  const steps = state.tour ? getTour(state.tour) : [];
  const step = shown ? steps[shown.index] : undefined;
  const overlay = (ctx: TourContext, reducedMotion: boolean) =>
    state.tour && (
      <div
        class={`tour${reducedMotion ? " is-still" : ""}`}
        data-part="tour"
        data-testid="tour"
        data-tour={state.tour}
        data-step={step?.id ?? ""}
        data-state={step ? "showing" : "preparing"}
      >
        {shown && step && (
          <TourCard
            key={shown.index}
            cardRef={cardRef}
            step={step}
            el={shown.el}
            index={shown.index}
            total={steps.length}
            ctx={ctx}
            reducedMotion={reducedMotion}
            onNext={() => dispatch({ type: "next" })}
            onPrev={() => dispatch({ type: "prev" })}
            onClose={() => dispatch({ type: "close" })}
          />
        )}
      </div>
    );
  return { active, start, close, overlay };
}

const FOCUSABLE = "button:not([disabled])";

/** Keep Tab inside the card. */
function trapTab(card: HTMLElement, e: KeyboardEvent): void {
  const all = [...card.querySelectorAll<HTMLElement>(FOCUSABLE)];
  if (all.length === 0) return;
  const i = all.indexOf(document.activeElement as HTMLElement);
  const next = e.shiftKey
    ? all[(i <= 0 ? all.length : i) - 1]
    : all[(i + 1) % all.length];
  e.preventDefault();
  next.focus();
}

/** The window's size. */
function viewport(): { width: number; height: number } {
  return { width: globalThis.innerWidth, height: globalThis.innerHeight };
}

/**
 * Where to draw the spotlight and the card for `el` (`null`: in the middle), or `null` to keep
 * them where they are: the target went away (a press on the card closed the menu it pointed at),
 * and a card that jumped then would move out from under that press before its click.
 */
function layoutFor(
  el: HTMLElement | null,
  card: HTMLElement,
  step: TourStep,
): Layout | null {
  const size = { width: card.offsetWidth, height: card.offsetHeight };
  const view = viewport();
  if (el && !el.isConnected) return null;
  const target = el;
  if (!target) {
    return { spot: null, card: centerCard(size, view), anchor: null };
  }
  const r = target.getBoundingClientRect();
  const spot = {
    left: r.left - SPOT_PAD,
    top: r.top - SPOT_PAD,
    width: r.width + SPOT_PAD * 2,
    height: r.height + SPOT_PAD * 2,
  };
  const anchor = placeCard(spot, size, view, step.placement);
  return { spot, card: { x: anchor.x, y: anchor.y }, anchor };
}

const sameLayout = (a: Layout | null, b: Layout) =>
  a !== null && JSON.stringify(a) === JSON.stringify(b);

/** How often the card follows a target that moves (a chip sliding, a menu growing). */
const FOLLOW_MS = 250;

function TourCard(props: {
  cardRef: { current: HTMLDivElement | null };
  step: TourStep;
  el: HTMLElement | null;
  index: number;
  total: number;
  ctx: TourContext;
  reducedMotion: boolean;
  onNext(): void;
  onPrev(): void;
  onClose(): void;
}) {
  const { step } = props;
  const [layout, setLayout] = useState<Layout | null>(null);
  const nextRef = useRef<HTMLButtonElement | null>(null);
  const last = props.index >= props.total - 1;

  // Placed before the first paint, then kept beside its target as it (or the window) moves.
  useLayoutEffect(() => {
    const measure = () => {
      const card = props.cardRef.current;
      if (!card) return;
      const next = layoutFor(props.el, card, step);
      if (next) setLayout((cur) => (sameLayout(cur, next) ? cur : next));
    };
    measure();
    if (props.el) {
      props.el.scrollIntoView?.({
        block: "nearest",
        inline: "nearest",
        behavior: props.reducedMotion ? "auto" : "smooth",
      });
    }
    const timer = setInterval(measure, FOLLOW_MS);
    const ro = new ResizeObserver(measure);
    if (props.cardRef.current) ro.observe(props.cardRef.current);
    if (props.el) ro.observe(props.el);
    globalThis.addEventListener("resize", measure);
    globalThis.addEventListener("scroll", measure, true);
    return () => {
      clearInterval(timer);
      ro.disconnect();
      globalThis.removeEventListener("resize", measure);
      globalThis.removeEventListener("scroll", measure, true);
    };
  }, [props.el, step]);

  // The keyboard moves into the card at each step.
  useEffect(() => {
    nextRef.current?.focus({ preventScroll: true });
  }, []);

  const title = tourText(step.title, props.ctx);
  const body = tourText(step.body, props.ctx);
  const anchor = layout?.anchor ?? null;
  const vertical = anchor?.placement === "top" ||
    anchor?.placement === "bottom";
  return (
    <>
      {layout?.spot && (
        <div
          class="tour-spotlight"
          data-part="tour-spotlight"
          data-testid="tour-spotlight"
          aria-hidden="true"
          style={{
            left: `${layout.spot.left}px`,
            top: `${layout.spot.top}px`,
            width: `${layout.spot.width}px`,
            height: `${layout.spot.height}px`,
          }}
        />
      )}
      {!layout?.spot && <div class="tour-shade" aria-hidden="true" />}
      <div
        ref={props.cardRef}
        class="tour-tooltip"
        data-part="tour-tooltip"
        data-testid="tour-tooltip"
        role="dialog"
        aria-labelledby="tour-title"
        aria-describedby="tour-body"
        data-placement={anchor?.placement ?? "center"}
        style={{
          left: `${layout?.card.x ?? -9999}px`,
          top: `${layout?.card.y ?? -9999}px`,
        }}
      >
        {anchor && (
          <span
            class="tour-arrow"
            aria-hidden="true"
            style={vertical
              ? { left: `${anchor.arrow}px` }
              : { top: `${anchor.arrow}px` }}
          />
        )}
        <div class="tour-head">
          <span class="tour-count" data-testid="tour-count">
            {props.index + 1} of {props.total}
          </span>
          <button
            type="button"
            class="tour-close"
            data-testid="tour-close"
            aria-label="End the tour"
            title="End the tour (Esc)"
            onClick={props.onClose}
          >
            ×
          </button>
        </div>
        <h2 id="tour-title" class="tour-title" data-testid="tour-title">
          {title}
        </h2>
        <p id="tour-body" class="tour-body" data-testid="tour-body">{body}</p>
        <div class="tour-nav">
          {props.index > 0 && (
            <button
              type="button"
              class="btn-quiet"
              data-testid="tour-back"
              onClick={props.onPrev}
            >
              Back
            </button>
          )}
          <button
            ref={nextRef}
            type="button"
            class="btn-primary"
            data-testid="tour-next"
            onClick={props.onNext}
          >
            {last ? "Done" : "Next"}
          </button>
        </div>
      </div>
    </>
  );
}

/** localStorage, or `undefined` where it cannot be had. */
function localStore(): SettingsStorage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

/**
 * The e2e suite opens every case on a fresh profile: the tour starts by itself there only for a
 * case that asks (`?tour=auto`).
 */
function autoStartSuppressed(): boolean {
  if (!isTestMode()) return false;
  try {
    return new URLSearchParams(globalThis.location?.search ?? "").get(
      "tour",
    ) !== "auto";
  } catch {
    return true;
  }
}

/**
 * Start the welcome tour once for a new install (lib/tour/auto-start.ts decides): asked again as
 * the window gets ready, and every second while something else wants the user. Whether settings
 * were saved before is read at the first render, before the page saves its own.
 */
export function useTourAutoStart(
  input: Pick<AutoStartInput, "ready" | "restored" | "seen">,
  start: (tour: TourId) => void,
): void {
  const [hadSettings] = useState(() => storedSettingsState(localStore()));
  const [suppressed] = useState(autoStartSuppressed);
  const done = useRef(false);
  const inputRef = useRef({ ...input, hadSettings, suppressed });
  inputRef.current = { ...input, hadSettings, suppressed };
  const { ready, restored } = input;
  const seenWelcome = input.seen.includes("welcome");
  useEffect(() => {
    if (done.current) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = () => {
      const decision = autoStartDecision({
        ...inputRef.current,
        busy: pageBusy(),
      });
      if (decision === "never") done.current = true;
      if (decision === "start") {
        done.current = true;
        start("welcome");
      }
      if (decision === "wait" && inputRef.current.ready) {
        timer = setTimeout(check, 1000);
      }
    };
    // A beat after the window is up, so its first tile has drawn.
    timer = setTimeout(check, 400);
    return () => clearTimeout(timer);
  }, [ready, restored, seenWelcome]);
}
