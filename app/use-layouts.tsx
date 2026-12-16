// Saved layouts in the page (lib/workspace/arrangement.ts): the list the Window menu offers
// (Save Layout…, Open Layout: <name>), saving this window as one, and opening one: in a new window
// on the desktop (its page builds it when it boots, app/use-session.ts), in this one in the
// browser demo. A layout's tiles open in the free-form view at their shares of the area, drawn
// scaled to the window until one is moved or resized (lib/workspace/freeform.ts `fracs`).
//
// The list is read from the app process (`session.layouts()`, `layouts.json`), again when the
// window takes the focus and when Settings → Startup changed it (LAYOUTS_CHANGED).

import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "denext";
import type { SessionBackend } from "../lib/session-client.ts";
import type { TerminalManager } from "../lib/terminal-manager.ts";
import type { LayoutTile, Rect } from "../lib/layout/mod.ts";
import {
  allLayouts,
  type Arrangement,
  captureArrangement,
  type CaptureTile,
  findLayout,
  type FracRect,
  newLayoutId,
  tileSpecOf,
} from "../lib/workspace/arrangement.ts";
import {
  addLayout,
  layoutQuery,
  type LayoutStore,
} from "../lib/workspace/startup.ts";
import type {
  WorkspaceAction,
  WorkspaceState,
} from "../lib/workspace/store.ts";
import type { TerminalProfile } from "../lib/ssh-ui.ts";
import type { LaunchSection } from "../lib/launcher.ts";
import type { AgentKind } from "../lib/agent/adapter.ts";
import type { AgentPreset } from "../lib/agent/presets.ts";
import { SaveLayoutDialog } from "./save-layout-dialog.tsx";
import { groupById } from "../lib/workspace/groups.ts";
import { newGroupId } from "../lib/workspace/group-defs.ts";
import { newWebTileUrl } from "../lib/web/start-page.ts";
import { lastCodingFolder } from "./use-agent-tiles.tsx";
import { getWindowProfile } from "./web-stores.ts";
import { withProfileQuery } from "../lib/web/profiles.ts";

/** Fired on `globalThis` when Settings → Startup changed the saved layouts. */
export const LAYOUTS_CHANGED = "qutty:layouts-changed";

export interface LayoutsView {
  /** The startup settings and the user's layouts (`null` until read). */
  store: LayoutStore | null;
  /** Every layout the Window menu offers (the built-in ones first). */
  menu: { id: string; name: string }[];
  /**
   * Window → Save Layout…: ask for a name, then save this window; with `group`, a tile group's
   * "Save Group as Layout…": only that group's tiles.
   */
  askSave(group?: string): void;
  /** Window → Open Layout: <name>. */
  open(id: string): void;
  /** Build `layout` in this window (a new workspace, or the demo's only window). */
  apply(layout: Arrangement): void;
  /** The name question, while it is open. */
  dialog: ReactNode;
}

/** What building a layout's tiles goes through: the workspace's own actions. */
export interface LayoutHost {
  session: SessionBackend | undefined;
  manager: TerminalManager | null;
  state: WorkspaceState;
  /** The tiles as drawn (tiled or free-form) and the area they are drawn in. */
  tiles: readonly LayoutTile[];
  bounds: Rect;
  run(action: WorkspaceAction): void;
  /** The next tile id. */
  nextId(): string;
  /** A terminal tile running `profile`; its id. */
  openTile(profile: TerminalProfile): string | null;
  /** A web tile showing `url`; its id. */
  openWebTile(url: string): string;
  /** Close tile `id` (the demo's window is reused for a layout). */
  closeTile(id: string): void;
  /** The `+` menu's entries (a layout's terminal finds its program there). */
  sections: readonly LaunchSection[];
  presets: readonly AgentPreset[];
  /** A Coding tile at `id` in `cwd`, no question. */
  openCodingAt(
    id: string,
    spec: { agent?: AgentKind; cwd: string; preset?: string },
  ): void;
  /** The folder question for a Coding tile that will be tile `id`. */
  askCoding(
    agent: AgentKind | undefined,
    presetId: string | undefined,
    id: string,
  ): void;
  refocus(): void;
  /** The name question is open (the workspace's state: it is a modal dialog). */
  saving: boolean;
  setSaving(on: boolean): void;
}

/** A layout terminal's profile: its `+` menu program as the menu has it now, else a shell. */
function terminalProfile(
  spec: Extract<Arrangement["tiles"][number], { kind: "terminal" }>,
  sections: readonly LaunchSection[],
): TerminalProfile {
  const where = spec.cwd ? { cwd: spec.cwd } : {};
  const program = spec.program;
  if (program) {
    const entry = sections.flatMap((s) => s.entries).find((e) =>
      e.kind === "agent" && !e.missing && e.agent.name === program.name
    );
    const path = entry?.kind === "agent" ? entry.agent.path : program.path;
    return {
      kind: "agent",
      program: path,
      name: program.name,
      label: entry?.label ?? program.label,
      ...where,
    };
  }
  return {
    kind: "shell",
    ...(spec.shell ? { shell: spec.shell } : {}),
    ...where,
  };
}

/** The first free "Layout N" name. */
function defaultName(names: readonly string[]): string {
  const taken = new Set(names.map((n) => n.toLowerCase()));
  for (let i = 1;; i++) {
    const name = `Layout ${i}`;
    if (!taken.has(name.toLowerCase())) return name;
  }
}

export function useLayouts(host: LayoutHost): LayoutsView {
  const { session } = host;
  const [store, setStore] = useState<LayoutStore | null>(null);
  const hostRef = useRef(host);
  hostRef.current = host;

  const refresh = useCallback(() => {
    if (!session) return;
    void session.layouts().then(setStore, () => {});
  }, [session]);
  useEffect(() => {
    refresh();
    globalThis.addEventListener("focus", refresh);
    globalThis.addEventListener(LAYOUTS_CHANGED, refresh);
    return () => {
      globalThis.removeEventListener("focus", refresh);
      globalThis.removeEventListener(LAYOUTS_CHANGED, refresh);
    };
  }, [refresh]);

  const apply = useCallback((layout: Arrangement) => {
    const h = hostRef.current;
    if (layout.window.maximized) void h.session?.maximize().catch(() => {});
    const fracs: Record<string, FracRect> = {};
    /** Each of the layout's groups' tiles here, by its key. */
    const grouped = new Map<string, string[]>();
    // Built in order: the last tile added has the focus (the built-in layout's Coding tile).
    for (const tile of layout.tiles) {
      let id: string | null = null;
      switch (tile.kind) {
        case "web":
          id = h.openWebTile(
            tile.url ?? newWebTileUrl(h.state.settings.links),
          );
          break;
        case "terminal":
          id = h.openTile(terminalProfile(tile, h.sections));
          break;
        case "scm":
          id = h.nextId();
          h.run({
            type: "add",
            id,
            now: Date.now(),
            scm: { root: tile.root ?? null },
          });
          break;
        case "editor":
          id = h.nextId();
          h.run({
            type: "add",
            id,
            now: Date.now(),
            editor: tile.editor,
          });
          break;
        case "rmd":
          id = h.nextId();
          h.run({
            type: "add",
            id,
            now: Date.now(),
            rmd: tile.rmd,
          });
          break;
        case "vnc":
          id = h.nextId();
          h.run({
            type: "add",
            id,
            now: Date.now(),
            vnc: tile.vnc,
          });
          break;
        case "rdp":
          id = h.nextId();
          h.run({
            type: "add",
            id,
            now: Date.now(),
            rdp: tile.rdp,
          });
          break;
        case "fleet":
          id = h.nextId();
          h.run({
            type: "add",
            id,
            now: Date.now(),
            fleet: tile.fleet,
          });
          break;
        case "denext":
          id = h.nextId();
          h.run({
            type: "add",
            id,
            now: Date.now(),
            denext: tile.denext,
          });
          break;
        case "tests":
          id = h.nextId();
          h.run({
            type: "add",
            id,
            now: Date.now(),
            tests: tile.tests,
          });
          break;
        case "api":
          id = h.nextId();
          h.run({
            type: "add",
            id,
            now: Date.now(),
            api: tile.api,
          });
          break;
        case "db":
          id = h.nextId();
          h.run({
            type: "add",
            id,
            now: Date.now(),
            db: tile.db,
          });
          break;
        case "containers":
          id = h.nextId();
          h.run({
            type: "add",
            id,
            now: Date.now(),
            containers: tile.containers,
          });
          break;
        case "coding": {
          id = h.nextId();
          const cwd = tile.cwd ?? lastCodingFolder();
          if (cwd) {
            h.openCodingAt(id, {
              ...(tile.agent ? { agent: tile.agent } : {}),
              cwd,
              ...(tile.preset ? { preset: tile.preset } : {}),
            });
          } else {
            // No folder known yet: the folder question, and the tile takes its place once
            // answered.
            const preset = tile.preset
              ? h.presets.find((p) =>
                (p.agent ?? undefined) === tile.agent &&
                p.name.toLowerCase() === tile.preset!.toLowerCase()
              )?.id
              : undefined;
            h.askCoding(tile.agent, preset, id);
          }
          break;
        }
      }
      if (id) fracs[id] = tile.rect;
      if (id && tile.group) {
        grouped.set(tile.group, [...(grouped.get(tile.group) ?? []), id]);
      }
    }
    h.run({ type: "freeformFracs", fracs });
    // Its tile groups, each a new group here with the layout's name and colour.
    for (const g of layout.groups ?? []) {
      const ids = grouped.get(g.key);
      if (!ids) continue;
      h.run({
        type: "groupCreate",
        id: newGroupId(),
        name: g.name,
        color: g.color,
        ids,
      });
    }
  }, []);

  const open = useCallback((id: string) => {
    const h = hostRef.current;
    const layout = findLayout(store?.layouts ?? [], id);
    if (!layout || !h.session) return;
    if (h.session.multiWindow) {
      void h.session.newWindow(
        withProfileQuery(layoutQuery(layout.id), layout.browserProfile),
        layout.window.maximized ? undefined : layout.window,
      ).catch((e) => console.warn("layouts: could not open a window", e));
      return;
    }
    // One window (the browser demo): the layout takes this window's place.
    for (const t of [...h.state.terminals]) h.closeTile(t.id);
    apply(layout);
  }, [store, apply]);

  /** The group "Save Group as Layout…" saves (`null`: the whole window). */
  const scopeRef = useRef<string | null>(null);
  const save = useCallback(async (name: string) => {
    const h = hostRef.current;
    if (!h.session || !h.manager || !store) return "The window is not ready.";
    const manager = h.manager;
    const byId = new Map(h.state.terminals.map((t) => [t.id, t]));
    const scope = scopeRef.current;
    const tiles: CaptureTile[] = [];
    // A group's tiles where they are drawn, or (collapsed) where the free-form view had them.
    const drawnTiles = scope === null ? h.tiles : [
      ...h.tiles.filter((t) => byId.get(t.id)?.group === scope),
      ...h.state.terminals.filter((t) =>
        t.group === scope && !h.tiles.some((d) => d.id === t.id) &&
        h.state.freeform.rects[t.id]
      ).map((t) => ({ id: t.id, rect: h.state.freeform.rects[t.id] })),
    ];
    for (const drawn of drawnTiles) {
      const entry = byId.get(drawn.id);
      if (!entry) continue;
      const terminal = !entry.web && !entry.chat && !entry.scm &&
        !entry.editor && !entry.rmd && !entry.vnc && !entry.fleet;
      const profile = terminal ? manager.profile(drawn.id) : undefined;
      const cwd = terminal
        ? await manager.cwd(drawn.id).catch(() => undefined)
        : undefined;
      const spec = tileSpecOf({
        entry,
        ...(profile ? { profile } : {}),
        ...(cwd ? { cwd } : {}),
      });
      const group = groupById(h.state, entry.group);
      if (spec) {
        tiles.push({
          spec,
          rect: drawn.rect,
          ...(group
            ? { group: { id: group.id, name: group.name, color: group.color } }
            : {}),
        });
      }
    }
    const frame = await h.session.windowFrame().catch(() => null);
    const layout = captureArrangement({
      id: newLayoutId(),
      name,
      window: !frame || frame.maximized
        ? { maximized: true }
        : { maximized: false, width: frame.width, height: frame.height },
      tiles,
      bounds: h.bounds,
      gap: h.state.settings.layout.gap,
      browserProfile: getWindowProfile(),
    });
    if (!layout) {
      return scope === null
        ? "None of this window's tiles can be saved in a layout."
        : "None of this group's tiles can be saved in a layout.";
    }
    try {
      setStore(await h.session.setLayouts(addLayout(store, layout)));
    } catch (e) {
      return `Could not save the layout: ${e instanceof Error ? e.message : e}`;
    }
    h.setSaving(false);
    h.refocus();
    return undefined;
  }, [store]);

  const names = store?.layouts.map((l) => l.name) ?? [];
  const scopeGroup = groupById(host.state, scopeRef.current ?? undefined);
  const dialog = host.saving && (
    <SaveLayoutDialog
      initialName={scopeGroup?.name ?? defaultName(names)}
      {...(scopeGroup ? { group: scopeGroup.name } : {})}
      names={names}
      onSave={save}
      onCancel={() => {
        hostRef.current.setSaving(false);
        hostRef.current.refocus();
      }}
    />
  );

  const menu = useMemo(
    () =>
      allLayouts(store?.layouts ?? []).map(({ id, name }) => ({ id, name })),
    [store],
  );
  return {
    store,
    menu,

    askSave: (group?: string) => {
      scopeRef.current = group ?? null;
      hostRef.current.setSaving(true);
    },

    open,
    apply,
    dialog,
  };
}
