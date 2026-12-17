// Settings → General → Startup: what Qutty opens when it starts (restore the last session, a saved
// layout, or one empty window), "Restart programs from the + menu" for a restored session, and
// the saved layouts (rename, delete, set as startup). All of it lives in the app process
// (`layouts.json`, desktop/layouts.ts), read and changed here directly; the windows' Window menus
// hear of a change (LAYOUTS_CHANGED, app/use-layouts.tsx).

import { useEffect, useState } from "denext";
import { getPtyBackend } from "../lib/pty-client.ts";
import {
  BUILTIN_LAYOUTS,
  cleanLayoutName,
  MAX_LAYOUT_NAME,
} from "../lib/workspace/arrangement.ts";
import {
  deleteLayout,
  type LayoutStore,
  renameLayout,
  STARTUP_MODES,
  type StartupMode,
  type StartupPrefs,
} from "../lib/workspace/startup.ts";
import { LAYOUTS_CHANGED } from "./use-layouts.tsx";

const MODE_LABELS: Record<StartupMode, string> = {
  hub: "Start Hub (no tabs open)",
  restore: "Restore all tabs & windows from last exit",
  layout: "Open custom startup layout",
  empty: "One window with a new terminal",
};

const MODE_HINTS: Record<StartupMode, string> = {
  hub:
    "Opens Qutty to the Start Hub launcher with no tabs open, ready to launch a Terminal, Coding Agent, Web Browser, Document, Connection Manager (SSH, VNC, Remote Desktop, RTCI Access), or DevOps workbench.",
  restore:
    "After a full exit, every open window and tab reopens automatically: web browser tabs, terminals in their folders (kept shells reattach), Documents/Editors, Source Control, Coding tiles, SSH, VNC/RDP, RTCI Access, Fleet, Denext IDE, Test Runner, API Client, Database Explorer, and Containers, along with tile groups, layout, and window state.",
  layout:
    "Opens Qutty with the exact tabs and windows you saved. Save any window with Window → Save Layout… (or pick a saved layout below); kept shells still come back in their own windows.",
  empty: "Opens one window with a new shell right away.",
};

export function StartupSettingsSection() {
  const [store, setStore] = useState<LayoutStore | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(
    null,
  );
  useEffect(() => {
    let live = true;
    getPtyBackend().session.layouts().then(
      (s) => live && setStore(s),
      () => {},
    );
    return () => {
      live = false;
    };
  }, []);
  if (!store) return null;

  const commit = (next: LayoutStore) => {
    setStore(next);
    void getPtyBackend().session.setLayouts(next).then((kept) => {
      setStore(kept);
      globalThis.dispatchEvent(new Event(LAYOUTS_CHANGED));
    }, (e) => console.warn("settings: could not save the startup settings", e));
  };
  const setStartup = (patch: Partial<StartupPrefs>) =>
    commit({ ...store, startup: { ...store.startup, ...patch } });
  const layouts = [...BUILTIN_LAYOUTS, ...store.layouts];
  const { startup } = store;
  const startupLayout = layouts.find((l) => l.id === startup.layout);

  return (
    <div class="startup-settings" data-testid="startup-settings">
      <label class="field">
        <span class="field-label">When Qutty starts</span>
        <select
          class="field-select"
          data-testid="setting-startup-mode"
          value={startup.mode}
          onChange={(e) => {
            const mode = (e.target as HTMLSelectElement).value as StartupMode;
            setStartup({
              mode,
              ...(mode === "layout" && !startupLayout
                ? { layout: layouts[0]?.id ?? null }
                : {}),
            });
          }}
        >
          {STARTUP_MODES.map((m) => (
            <option value={m} key={m}>{MODE_LABELS[m]}</option>
          ))}
        </select>
        <span class="field-hint">{MODE_HINTS[startup.mode]}</span>
      </label>
      {startup.mode === "layout" && (
        <label class="field">
          <span class="field-label">Layout</span>
          <select
            class="field-select"
            data-testid="setting-startup-layout"
            value={startupLayout?.id ?? ""}
            onChange={(e) =>
              setStartup({
                layout: (e.target as HTMLSelectElement).value || null,
              })}
          >
            {layouts.map((l) => (
              <option value={l.id} key={l.id}>{l.name}</option>
            ))}
          </select>
        </label>
      )}
      <label class="field field-check">
        <input
          type="checkbox"
          data-testid="setting-save-tabs-on-exit"
          checked={startup.saveTabsOnExit}
          onChange={(e) =>
            setStartup({
              saveTabsOnExit: (e.target as HTMLInputElement).checked,
            })}
        />
        <span class="field-label">Save open tabs &amp; windows on exit</span>
        <span class="field-hint">
          {startup.saveTabsOnExit
            ? "Saves every open tab (shells, web pages, documents/editors, Source Control, agents, SSH, VNC/RDP, RTCI Access, Fleet, and workbenches) when you quit Qutty so they reopen on startup."
            : "Does not save open tabs when you quit Qutty; existing saved session tabs are cleared on exit."}
        </span>
      </label>
      <label class="field field-check">
        <input
          type="checkbox"
          data-testid="setting-restart-programs"
          checked={startup.restartPrograms}
          onChange={(e) =>
            setStartup({
              restartPrograms: (e.target as HTMLInputElement).checked,
            })}
        />
        <span class="field-label">Restart programs from the + menu</span>
        <span class="field-hint">
          {startup.restartPrograms
            ? "A restored terminal that ran a program from the + menu (Claude Code in a Terminal tile, say) runs it again in its folder. Other commands are never run again."
            : "A restored terminal that ran a program from the + menu comes back as a shell in its folder."}
        </span>
      </label>
      <div class="field">
        <span class="field-label">Saved layouts</span>
        <div class="layout-list" data-testid="layout-list">
          {layouts.map((l) => {
            const builtin = l.id.startsWith("builtin:");
            const isStartup = startup.mode === "layout" &&
              startup.layout === l.id;
            const editing = renaming?.id === l.id;
            return (
              <div
                class="layout-row"
                data-testid="layout-row"
                data-layout={l.id}
                key={l.id}
              >
                {editing
                  ? (
                    <input
                      type="text"
                      class="text-input"
                      data-testid="layout-rename-input"
                      maxLength={MAX_LAYOUT_NAME}
                      value={renaming.name}
                      onInput={(e) =>
                        setRenaming({
                          id: l.id,
                          name: (e.target as HTMLInputElement).value,
                        })}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          const name = cleanLayoutName(renaming.name);
                          if (name) commit(renameLayout(store, l.id, name));
                          setRenaming(null);
                        } else if (e.key === "Escape") {
                          e.stopPropagation();
                          setRenaming(null);
                        }
                      }}
                    />
                  )
                  : (
                    <span class="layout-row-name" data-testid="layout-name">
                      {l.name}
                      {isStartup ? " (at startup)" : ""}
                    </span>
                  )}
                {!isStartup && (
                  <button
                    type="button"
                    class="btn-quiet"
                    data-testid="layout-set-startup"
                    onClick={() => setStartup({ mode: "layout", layout: l.id })}
                  >
                    Use at startup
                  </button>
                )}
                {!builtin && !editing && (
                  <button
                    type="button"
                    class="btn-quiet"
                    data-testid="layout-rename"
                    onClick={() => setRenaming({ id: l.id, name: l.name })}
                  >
                    Rename
                  </button>
                )}
                {!builtin && (
                  <button
                    type="button"
                    class="btn-quiet is-danger"
                    data-testid="layout-delete"
                    onClick={() => commit(deleteLayout(store, l.id))}
                  >
                    Delete
                  </button>
                )}
              </div>
            );
          })}
        </div>
        <span class="field-hint">
          Window → Save Layout… saves the window you are in.
        </span>
      </div>
    </div>
  );
}
