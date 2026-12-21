// Settings → Tiles: the activity indicators an unfocused tile and its chip wear (Full, Subtle or
// Off, and which states show; lib/workspace/activity.ts), what a tile's header is titled (the
// program's own title, or the process and folder), and whether a restart resumes the agents that
// ran in the tiles (desktop/kept-shells.ts).

import { useEffect, useState } from "denext";
import { getPtyBackend } from "../lib/pty-client.ts";
import {
  ACTIVITY_INDICATORS,
  ACTIVITY_TOGGLES,
  type ActivityIndicators,
  type ActivitySettings,
  TILE_TITLES,
  type TileTitle,
} from "../lib/workspace/activity.ts";
import {
  NEW_TAB_POSITIONS,
  type NewTabPosition,
} from "../lib/workspace/store.ts";
import { SettingsGroup } from "./settings-ui.tsx";

export interface TileSettingsProps {
  activity: ActivitySettings;
  tileTitle: TileTitle;
  newTabPosition: NewTabPosition;
  onActivity(patch: Partial<ActivitySettings>): void;
  onTileTitle(tileTitle: TileTitle): void;
  onNewTabPosition(pos: NewTabPosition): void;
}

const INDICATOR_LABELS: Record<ActivityIndicators, string> = {
  full: "Full",
  subtle: "Subtle",
  off: "Off",
};

const INDICATOR_HINTS: Record<ActivityIndicators, string> = {
  full:
    "Unfocused tiles tint their header, shimmer while a command runs and wear a coloured border when they need you.",
  subtle:
    "Unfocused tiles show a coloured dot in their header, and a coloured border when they need you.",
  off: "Tiles and chips show no activity.",
};

const TOGGLE_LABELS: Record<typeof ACTIVITY_TOGGLES[number], string> = {
  bell: "A bell, or an agent waiting for you",
  failed: "A command that failed",
  done: "A command that finished (a few seconds)",
  output: "New output",
};

const TITLE_LABELS: Record<TileTitle, string> = {
  program: "Program title",
  process: "Process title",
};

const TAB_POSITION_LABELS: Record<NewTabPosition, string> = {
  left: "Left (start)",
  "after-current": "Next to current",
  right: "Right (end)",
};

const TAB_POSITION_HINTS: Record<NewTabPosition, string> = {
  left: "New tabs are inserted at the start of the tab bar (index 0).",
  "after-current":
    "New tabs open immediately to the right of the currently focused tab.",
  right: "New tabs are appended at the right end of the tab bar.",
};

export function TileSettingsSection(props: TileSettingsProps) {
  const { activity } = props;
  return (
    <div class="tile-settings" data-testid="tile-settings">
      <SettingsGroup title="Activity" testid="tiles-section">
        <div class="field">
          <span class="field-label">Activity indicators</span>
          <div
            class="segmented"
            role="radiogroup"
            aria-label="Activity indicators"
          >
            {ACTIVITY_INDICATORS.map((m) => (
              <button
                type="button"
                key={m}
                role="radio"
                aria-checked={m === activity.indicators}
                class={m === activity.indicators ? "is-active" : ""}
                data-testid="setting-activity-indicators"
                data-value={m}
                onClick={() => props.onActivity({ indicators: m })}
              >
                {INDICATOR_LABELS[m]}
              </button>
            ))}
          </div>
          <span class="field-hint">
            {INDICATOR_HINTS[activity.indicators]}
          </span>
        </div>
        {ACTIVITY_TOGGLES.map((key) => (
          <label class="field field-check" key={key}>
            <input
              type="checkbox"
              data-testid={`setting-activity-${key}`}
              checked={activity[key]}
              disabled={activity.indicators === "off"}
              onChange={(e) =>
                props.onActivity({
                  [key]: (e.target as HTMLInputElement).checked,
                })}
            />
            <span class="field-label">{TOGGLE_LABELS[key]}</span>
          </label>
        ))}
        <span class="field-hint">
          A running command shows while the main switch is on. Focusing a tile
          clears what it showed.
        </span>
      </SettingsGroup>
      <SettingsGroup title="Tab Bar">
        <div class="field">
          <span class="field-label">New tabs open at</span>
          <div
            class="segmented"
            role="radiogroup"
            aria-label="New tabs open at"
          >
            {NEW_TAB_POSITIONS.map((pos) => (
              <button
                type="button"
                key={pos}
                role="radio"
                aria-checked={pos === props.newTabPosition}
                class={pos === props.newTabPosition ? "is-active" : ""}
                data-testid="setting-new-tab-position"
                data-value={pos}
                onClick={() => props.onNewTabPosition(pos)}
              >
                {TAB_POSITION_LABELS[pos]}
              </button>
            ))}
          </div>
          <span class="field-hint">
            {TAB_POSITION_HINTS[props.newTabPosition]}
          </span>
        </div>
      </SettingsGroup>
      <SettingsGroup title="Titles">
        <label class="field">
          <span class="field-label">Tile title</span>
          <select
            class="field-select"
            data-testid="setting-tile-title"
            value={props.tileTitle}
            onChange={(e) =>
              props.onTileTitle(
                (e.target as HTMLSelectElement).value as TileTitle,
              )}
          >
            {TILE_TITLES.map((t) => (
              <option value={t} key={t}>{TITLE_LABELS[t]}</option>
            ))}
          </select>
          <span class="field-hint">
            {props.tileTitle === "program"
              ? "The title the program sets (a remote shell, vim, an agent), else the process and folder."
              : "The foreground process and its folder, whatever the program sets."}
          </span>
        </label>
      </SettingsGroup>
      <SettingsGroup title="Agent harnesses" testid="harness-section">
        <ResumeAgentsField />
      </SettingsGroup>
    </div>
  );
}

/**
 * "Resume agents after restart": an app-wide setting the app process keeps
 * (desktop/kept-shells.ts), read and changed here directly, as "Keep shells running" is.
 */
function ResumeAgentsField() {
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    getPtyBackend().session.resumeAgents().then(
      (v) => live && setOn(v),
      () => {},
    );
    return () => {
      live = false;
    };
  }, []);
  if (on === null) return null;
  return (
    <label class="field field-check">
      <input
        type="checkbox"
        data-testid="setting-resume-agents"
        checked={on}
        onChange={(e) => {
          const want = (e.target as HTMLInputElement).checked;
          setOn(want);
          void getPtyBackend().session.setResumeAgents(want).then(
            setOn,
            () => setOn(!want),
          );
        }}
      />
      <span class="field-label">Resume agents after restart</span>
      <span class="field-hint">
        {on
          ? "When kept shells did not survive (a reboot), a tile that ran Claude Code or Codex starts its agent again on the same session, in its folder. More than eight at once ask first; a tile's header menu has Don't resume this agent."
          : "After a restart the tiles open in their folders, without their agents."}
      </span>
    </label>
  );
}
