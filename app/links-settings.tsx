// Settings → Links: where a ⌘-clicked (Ctrl-clicked elsewhere) web link opens (a Qutty web tile or
// the default browser), and what opens a file printed with a line number (`src/x.ts:42:7`). The editors whose command is installed are found by the
// backend (desktop/links.ts `editors`) and listed first; a custom command is a template with
// `{file}`, `{line}` and `{col}` (lib/links.ts `editorArgv`: run as an argv, never a shell).

import { useEffect, useState } from "denext";
import { webEngine } from "../lib/web/engine.ts";
import type { PtyBackend } from "../lib/pty-client.ts";
import {
  DEFAULT_HOME_PAGE,
  EDITOR_PRESETS,
  editorChoice,
  editorPreset,
  type LinkSettings,
  type WebLinkTarget,
} from "../lib/links.ts";
import { clickModifier, fileManagerName } from "../lib/os-labels.ts";

export interface LinksSettingsProps {
  settings: LinkSettings;
  backend: PtyBackend | null;
  platform: "mac" | "other" | "win";
  onChange(patch: Partial<LinkSettings>): void;
}

export function LinksSettingsSection(props: LinksSettingsProps) {
  const { settings, onChange } = props;
  const [installed, setInstalled] = useState<string[] | null>(null);
  // The custom command as typed (the store keeps the sanitised form).
  const [draft, setDraft] = useState(settings.command);
  // The home page as typed; saved (and cleaned up) when the field is left or Enter is pressed.
  const [homeDraft, setHomeDraft] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    props.backend?.linkEditors().then(
      (ids) => live && setInstalled(ids),
      () => live && setInstalled([]),
    );
    return () => {
      live = false;
    };
  }, [props.backend]);

  const auto = editorChoice({ editor: "auto", command: "" }, installed ?? []);
  const autoLabel = auto.kind === "command"
    ? `Auto (${EDITOR_PRESETS.find((p) => p.template === auto.command)?.label})`
    : "Auto (the file's default app)";
  const ordered = [...EDITOR_PRESETS].sort((a, b) =>
    Number(installed?.includes(b.id)) - Number(installed?.includes(a.id))
  );
  const mod = clickModifier(props.platform);

  return (
    <div class="links-settings" data-testid="links-settings">
      <label class="field">
        <span class="field-label">Open web links in</span>
        <select
          class="field-select"
          data-testid="setting-links-web"
          value={settings.web}
          onChange={(e) =>
            onChange({
              web: (e.target as HTMLSelectElement).value as WebLinkTarget,
            })}
        >
          <option value="tile">A Qutty tile</option>
          <option value="browser">Default browser</option>
        </select>
        {webEngine().capabilities.engine === "native"
          ? (
            <span class="field-hint">
              {mod}-click a URL to open it in a tile beside its terminal.
              Right-click a link to choose each time.
            </span>
          )
          : (
            <span class="field-hint">
              {mod}-click a URL to open it in a tile beside its terminal. For
              now tiles show local development pages (localhost, 127.0.0.1,
              *.localhost, *.test); other sites open in the default browser
              until Qutty's native web view lands, then they open in a tile too.
              Right-click a link to choose each time.
            </span>
          )}
      </label>
      <label class="field">
        <span class="field-label">Home page</span>
        <input
          type="text"
          class="font-custom"
          data-testid="setting-links-home"
          spellcheck={false}
          autocomplete="off"
          placeholder={DEFAULT_HOME_PAGE}
          value={homeDraft ?? settings.home}
          onInput={(e) => setHomeDraft((e.target as HTMLInputElement).value)}
          onBlur={() => {
            if (homeDraft !== null) onChange({ home: homeDraft });
            setHomeDraft(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          }}
        />
        <span class="field-hint">
          Where a web tile's Home button goes, and what "Web page" in the{" "}
          <code>+</code> menu opens. Empty: a new web tile opens a blank page.
        </span>
      </label>
      <label class="field field-check">
        <input
          type="checkbox"
          data-testid="setting-links-bookmarks-bar"
          checked={settings.bookmarksBar}
          onChange={(e) =>
            onChange({ bookmarksBar: (e.target as HTMLInputElement).checked })}
        />
        <span class="field-label">Show bookmarks bar</span>
      </label>
      <label class="field field-check">
        <input
          type="checkbox"
          data-testid="setting-links-notify-downloads"
          checked={settings.notifyDownloads}
          onChange={(e) =>
            onChange({
              notifyDownloads: (e.target as HTMLInputElement).checked,
            })}
        />
        <span class="field-label">Notify when a download finishes</span>
      </label>
      <span class="field-hint">
        A system notification when a web tile's download finishes or fails while
        Qutty is in the background. Clicking it shows the file, or the Download
        Manager.
      </span>
      <label class="field">
        <span class="field-label">Open files with a line in</span>
        <select
          class="field-select"
          data-testid="setting-links-editor"
          value={settings.editor}
          onChange={(e) =>
            onChange({ editor: (e.target as HTMLSelectElement).value })}
        >
          <option value="auto">{autoLabel}</option>
          {ordered.map((p) => (
            <option value={p.id} key={p.id}>
              {p.label}
              {installed && !installed.includes(p.id) ? " (not found)" : ""}
            </option>
          ))}
          <option value="tile">$EDITOR in a new tile</option>
          <option value="default">The file's default app</option>
          <option value="custom">Custom command…</option>
        </select>
        <span class="field-hint">
          {mod}-click a path printed as <code>file:line:col</code>{" "}
          (compilers, test runners, stack traces). Other files open in their
          default app, folders in {fileManagerName(props.platform)}.
        </span>
      </label>
      {settings.editor === "custom" && (
        <label class="field">
          <span class="field-label">Command</span>
          <input
            type="text"
            class="font-custom"
            data-testid="setting-links-command"
            spellcheck={false}
            placeholder="hx {file}:{line}:{col}"
            value={draft}
            onInput={(e) => {
              const v = (e.target as HTMLInputElement).value;
              setDraft(v);
              onChange({ command: v });
            }}
          />
          <span class="field-hint">
            <code>{"{file}"}</code>, <code>{"{line}"}</code> and{" "}
            <code>{"{col}"}</code>{" "}
            are filled in; the command runs directly, not through a shell.
          </span>
        </label>
      )}
      {editorPreset(settings.editor) && installed &&
        !installed.includes(settings.editor) && (
        <span class="field-hint" data-testid="links-editor-missing">
          {editorPreset(settings.editor)!.program}{" "}
          was not found on PATH or in the usual bin folders.
        </span>
      )}
    </div>
  );
}
