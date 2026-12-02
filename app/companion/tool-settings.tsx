// Settings → Companion → Tools: a switch for every hub tool the companion can call, grouped
// (Terminals, Web, Coding tiles, Hub and messaging), each with a line saying what it allows;
// `answer_permission`'s mode ("Ask me first" / "Decide on its own") and `web_crawl`'s robots.txt
// switch under their tools; "Turn all on" and "Defaults" (the shipped defaults). The hub enforces
// the switches (lib/companion/tool-policy.ts): a tool that is off is not offered to the companion
// and is refused if it tries. The tile tools every agent gets are listed too: their switches are
// the companion's only.

import {
  allToolsOn,
  COMPANION_TOOL_CATALOG,
  type CompanionToolSettings,
  defaultToolSettings,
  PERMISSION_ANSWER_LABELS,
  PERMISSION_ANSWER_MODES,
  TOOL_GROUPS,
  type ToolEntry,
} from "../../lib/companion/tool-policy.ts";

export interface ToolSettingsProps {
  tools: CompanionToolSettings;
  /** The companion's name, for the hints. */
  name: string;
  onChange(tools: CompanionToolSettings): void;
}

/** What `answer_permission`'s modes do, for the companion called `name`. */
function modeHint(mode: CompanionToolSettings["permissionMode"], name: string) {
  return mode === "ask"
    ? `${name} shows you its answer in a bubble first; your click decides.`
    : `${name} answers the agent's permission questions itself, without asking you.`;
}

export function ToolSettings(props: ToolSettingsProps) {
  const { tools, name, onChange } = props;
  const set = (tool: string, on: boolean) =>
    onChange({ ...tools, on: { ...tools.on, [tool]: on } });
  const row = (t: ToolEntry) => {
    const on = tools.on[t.name] === true;
    return (
      <div
        class="companion-tool"
        key={t.name}
        data-testid="companion-tool"
        data-tool={t.name}
      >
        <label class="field field-check">
          <input
            type="checkbox"
            data-testid="setting-companion-tool"
            data-tool={t.name}
            checked={on}
            onChange={(e) =>
              set(t.name, (e.target as HTMLInputElement).checked)}
          />
          <span class="field-label">
            <code>{t.name}</code>
          </span>
        </label>
        <span class="field-hint">
          {t.allows}
          {t.shared
            ? " Only the companion's use: agents in tiles keep this tool."
            : ""}
        </span>
        {t.name === "answer_permission" && (
          <div class="field companion-tool-option">
            <span class="field-label">Mode</span>
            <div class="segmented" role="radiogroup" aria-label="Mode">
              {PERMISSION_ANSWER_MODES.map((m) => (
                <button
                  type="button"
                  key={m}
                  role="radio"
                  aria-checked={m === tools.permissionMode}
                  class={m === tools.permissionMode ? "is-active" : ""}
                  data-testid="setting-companion-permission-mode"
                  data-value={m}
                  disabled={!on}
                  onClick={() => onChange({ ...tools, permissionMode: m })}
                >
                  {PERMISSION_ANSWER_LABELS[m]}
                </button>
              ))}
            </div>
            <span class="field-hint">
              {modeHint(tools.permissionMode, name)}
            </span>
          </div>
        )}
        {t.name === "web_crawl" && (
          <label class="field field-check companion-tool-option">
            <input
              type="checkbox"
              data-testid="setting-companion-crawl-robots"
              checked={tools.crawlRobots}
              disabled={!on}
              onChange={(e) =>
                onChange({
                  ...tools,
                  crawlRobots: (e.target as HTMLInputElement).checked,
                })}
            />
            <span class="field-label">Respect robots.txt</span>
          </label>
        )}
      </div>
    );
  };
  return (
    <div class="companion-tools" data-testid="companion-tools">
      <div class="field">
        <span class="field-label">Tools</span>
        <div class="companion-look-actions">
          <button
            type="button"
            class="btn-quiet"
            data-testid="companion-tools-all-on"
            onClick={() => onChange(allToolsOn(tools))}
          >
            Turn all on
          </button>
          <button
            type="button"
            class="btn-quiet"
            data-testid="companion-tools-defaults"
            onClick={() => onChange(defaultToolSettings())}
          >
            Defaults
          </button>
        </div>
        <span class="field-hint">
          What {name}{" "}
          may do through the agent hub. A tool that is off is not offered to
          {" "}
          {name}, and is refused (and logged under Activity) if it tries.
          Defaults turns the most invasive tools off.
        </span>
      </div>
      {TOOL_GROUPS.map((g) => (
        <div
          class="companion-tool-group"
          key={g.id}
          data-testid="companion-tool-group"
          data-group={g.id}
        >
          <h5 class="companion-tool-group-title">{g.label}</h5>
          {COMPANION_TOOL_CATALOG.filter((t) => t.group === g.id).map(row)}
        </div>
      ))}
    </div>
  );
}
