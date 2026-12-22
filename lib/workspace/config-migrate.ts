/**
 * First-Run Terminal Config Migration (#225):
 * Detects and parses existing terminal emulator / multiplexer configs (`tmux`, `Ghostty`,
 * `iTerm2`, `Kitty`, `Alacritty`, `WezTerm`), translates supported settings & keybindings into
 * Ghostty-compatible `~/.config/qutty/config` lines, reports unmapped items honestly, and
 * generates a ready-to-run Coding Agent prompt for deep custom migrations.
 *
 * Pure and client-safe (disk scanning & backup/write live in `desktop/config-migrate.ts`).
 *
 * @module
 */

import { parseQuttyConfig, resolveThemeName } from "../qutty-config.ts";
import { parseGhosttyKeybindLine } from "../user-keybinds.ts";

export type TerminalConfigSourceId =
  | "tmux"
  | "ghostty"
  | "iterm2"
  | "kitty"
  | "alacritty"
  | "wezterm";

export interface DetectedTerminalConfig {
  readonly source: TerminalConfigSourceId;
  readonly label: string;
  readonly path: string;
  readonly content: string;
}

export interface MigratedConfigItem {
  readonly source: TerminalConfigSourceId;
  readonly key: string;
  readonly from: string;
  readonly to: string;
  readonly quttyLine: string;
}

export interface UnmappedConfigItem {
  readonly source: TerminalConfigSourceId;
  readonly raw: string;
  readonly reason: string;
}

export interface ConfigMigrationSourceSummary {
  readonly source: TerminalConfigSourceId;
  readonly label: string;
  readonly path: string;
  readonly migratedCount: number;
  readonly unmappedCount: number;
}

export interface ConfigMigrationPlan {
  readonly sources: readonly ConfigMigrationSourceSummary[];
  readonly migrated: readonly MigratedConfigItem[];
  readonly unmapped: readonly UnmappedConfigItem[];
  /** Validated `~/.config/qutty/config` lines ready to merge. */
  readonly quttyConfigBlock: string;
  /** Warnings from validating `quttyConfigBlock` through `parseQuttyConfig`. */
  readonly validationWarnings: readonly string[];
  /** Tailored prompt for optional Coding Agent migration. */
  readonly agentPrompt: string;
}

export const MIGRATION_BEGIN_MARKER =
  "# --- Begin Qutty Migrated Terminal Settings ---";
export const MIGRATION_END_MARKER =
  "# --- End Qutty Migrated Terminal Settings ---";

function stripQuotes(s: string): string {
  const t = s.trim();
  if (
    t.length >= 2 &&
    ((t.startsWith('"') && t.endsWith('"')) ||
      (t.startsWith("'") && t.endsWith("'")))
  ) {
    return t.slice(1, -1);
  }
  return t;
}

function normalizeTmuxPrefix(raw: string): string {
  const cleaned = raw.trim().replace(/^["']|["']$/g, "");
  const m = /^C-(.+)$/i.exec(cleaned);
  if (m) {
    const k = m[1].toLowerCase() === "space"
      ? "Space"
      : m[1].length === 1
      ? m[1].toUpperCase()
      : m[1];
    return `Ctrl+${k}`;
  }
  const mAlt = /^M-(.+)$/i.exec(cleaned);
  if (mAlt) return `Alt+${mAlt[1].toUpperCase()}`;
  return cleaned || "Ctrl+B";
}

function toGhosttyTrigger(prefix: string, key: string): string {
  const p = prefix.toLowerCase().replace(/^ctrl\+/, "ctrl+");
  const cleanKey = stripQuotes(key);
  return `${p}>${cleanKey}`;
}

function parseTmuxConfig(
  content: string,
  migrated: MigratedConfigItem[],
  unmapped: UnmappedConfigItem[],
): void {
  let prefix = "Ctrl+B";
  const addedBinds = new Set<string>();
  const addBind = (key: string, action: string, raw: string) => {
    const trigger = toGhosttyTrigger(prefix, key);
    const line = `keybind = ${trigger}=${action}`;
    if (addedBinds.has(line)) return;
    if (!parseGhosttyKeybindLine(`${trigger}=${action}`)) {
      unmapped.push({
        source: "tmux",
        raw,
        reason: "Key syntax could not be mapped to Qutty keybind format",
      });
      return;
    }
    addedBinds.add(line);
    migrated.push({
      source: "tmux",
      key: `keybind (${prefix} > ${key})`,
      from: raw,
      to: action,
      quttyLine: line,
    });
  };

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;

    // Prefix change: `set -g prefix C-a` / `set-option -g prefix C-Space`
    const prefMatch = /^(?:set|set-option)\s+(?:-[a-zA-Z]+\s+)*prefix\s+(\S+)/
      .exec(line);
    if (prefMatch) {
      prefix = normalizeTmuxPrefix(prefMatch[1]);
      continue;
    }

    // Bindings: `bind | split-window -h`, `bind - split-window -v`, etc.
    const bindMatch =
      /^(?:bind|bind-key)\s+(?:-[rn]\s+)*(?:(?:-T\s+\S+\s+)*)(\S+)\s+(.+)$/
        .exec(line);
    if (bindMatch) {
      const bindKey = bindMatch[1];
      const cmd = bindMatch[2];
      if (/\bsplit-window\b.*-h\b/.test(cmd)) {
        addBind(bindKey, "new_split:right", line);
      } else if (/\bsplit-window\b/.test(cmd)) {
        addBind(bindKey, "new_split:down", line);
      } else if (/\bnew-window\b/.test(cmd)) {
        addBind(bindKey, "new_tab", line);
      } else if (/\bkill-pane\b|\bkill-window\b/.test(cmd)) {
        addBind(bindKey, "close_surface", line);
      } else if (/\bnext-window\b/.test(cmd)) {
        addBind(bindKey, "next_tab", line);
      } else if (/\bprevious-window\b/.test(cmd)) {
        addBind(bindKey, "previous_tab", line);
      } else if (/\bresize-pane\b.*-Z\b/.test(cmd)) {
        addBind(bindKey, "toggle_split_zoom", line);
      } else if (/\bsource-file\b/.test(cmd)) {
        addBind(bindKey, "reload_config", line);
      } else {
        unmapped.push({
          source: "tmux",
          raw: line,
          reason: "Custom tmux binding has no direct 1:1 Qutty action",
        });
      }
      continue;
    }

    if (/set.*status-|@plugin|run\s+['"].*tpm/.test(line)) {
      unmapped.push({
        source: "tmux",
        raw: line,
        reason: "tmux status bar / TPM plugin directive (not needed in Qutty)",
      });
    }
  }

  // Always offer standard tmux leader defaults for the detected prefix when the user had a tmux.conf.
  if (addedBinds.size === 0) {
    addBind("c", "new_tab", `prefix ${prefix} + c (default tmux new-window)`);
    addBind(
      "x",
      "close_surface",
      `prefix ${prefix} + x (default tmux kill-pane)`,
    );
    addBind(
      "%",
      "new_split:right",
      `prefix ${prefix} + % (default tmux split-h)`,
    );
    addBind(
      '"',
      "new_split:down",
      `prefix ${prefix} + " (default tmux split-v)`,
    );
    addBind(
      "z",
      "toggle_split_zoom",
      `prefix ${prefix} + z (default tmux zoom)`,
    );
  }
}

const GHOSTTY_DIRECT_KEYS = new Set([
  "font-family",
  "font-size",
  "theme",
  "background-opacity",
  "background-blur-radius",
  "background-blur",
  "unfocused-split-opacity",
  "copy-on-select",
  "mouse-hide-while-typing",
  "clipboard-read",
  "clipboard-write",
  "shell-integration",
  "keybind",
]);

function parseGhosttyConfig(
  content: string,
  migrated: MigratedConfigItem[],
  unmapped: UnmappedConfigItem[],
): void {
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim().toLowerCase();
    const val = stripQuotes(line.slice(eq + 1));
    if (!GHOSTTY_DIRECT_KEYS.has(key)) {
      unmapped.push({
        source: "ghostty",
        raw: line,
        reason: `Ghostty key "${key}" is not yet supported in Qutty config`,
      });
      continue;
    }
    if (key === "theme") {
      if (
        !val.includes("dark:") && !val.includes("light:") &&
        !resolveThemeName(val)
      ) {
        unmapped.push({
          source: "ghostty",
          raw: line,
          reason: `Theme "${val}" is not a built-in Qutty theme`,
        });
        continue;
      }
    }
    if (key === "keybind" && !parseGhosttyKeybindLine(val)) {
      unmapped.push({
        source: "ghostty",
        raw: line,
        reason: "Keybind action is not yet mapped in Qutty",
      });
      continue;
    }
    const quttyLine = `${key} = ${val}`;
    migrated.push({
      source: "ghostty",
      key,
      from: line,
      to: val,
      quttyLine,
    });
  }
}

function parseKittyConfig(
  content: string,
  migrated: MigratedConfigItem[],
  unmapped: UnmappedConfigItem[],
): void {
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const m = /^(\S+)\s+(.+)$/.exec(line);
    if (!m) continue;
    const [, key, rawVal] = m;
    const val = stripQuotes(rawVal);
    switch (key) {
      case "font_family":
        migrated.push({
          source: "kitty",
          key: "font-family",
          from: line,
          to: val,
          quttyLine: `font-family = ${val}`,
        });
        break;
      case "font_size": {
        const n = Number(val);
        if (Number.isFinite(n)) {
          migrated.push({
            source: "kitty",
            key: "font-size",
            from: line,
            to: String(Math.round(n)),
            quttyLine: `font-size = ${Math.round(n)}`,
          });
        }
        break;
      }
      case "background_opacity": {
        const n = Number(val);
        if (Number.isFinite(n)) {
          migrated.push({
            source: "kitty",
            key: "background-opacity",
            from: line,
            to: String(n),
            quttyLine: `background-opacity = ${n}`,
          });
        }
        break;
      }
      case "copy_on_select": {
        const yes = val === "yes" || val === "clipboard" || val === "true";
        migrated.push({
          source: "kitty",
          key: "copy-on-select",
          from: line,
          to: String(yes),
          quttyLine: `copy-on-select = ${yes}`,
        });
        break;
      }
      case "background_blur": {
        const n = Number(val);
        if (Number.isFinite(n)) {
          migrated.push({
            source: "kitty",
            key: "background-blur",
            from: line,
            to: String(n > 0),
            quttyLine: `background-blur = ${n > 0}`,
          });
        }
        break;
      }
      case "mouse_hide_wait": {
        const n = Number(val);
        if (Number.isFinite(n)) {
          migrated.push({
            source: "kitty",
            key: "mouse-hide-while-typing",
            from: line,
            to: String(n > 0),
            quttyLine: `mouse-hide-while-typing = ${n > 0}`,
          });
        }
        break;
      }
      case "map":
        unmapped.push({
          source: "kitty",
          raw: line,
          reason: "Custom Kitty map binding — review or migrate with agent",
        });
        break;
    }
  }
}

function parseAlacrittyToml(
  content: string,
  migrated: MigratedConfigItem[],
  unmapped: UnmappedConfigItem[],
): void {
  let section = "";
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const secMatch = /^\[([^\]]+)\]$/.exec(line);
    if (secMatch) {
      section = secMatch[1].trim().toLowerCase();
      continue;
    }
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const k = line.slice(0, eq).trim().toLowerCase();
    const v = stripQuotes(line.slice(eq + 1).replace(/\s+#.*$/, ""));
    if ((section === "font.normal" || section === "font") && k === "family") {
      migrated.push({
        source: "alacritty",
        key: "font-family",
        from: line,
        to: v,
        quttyLine: `font-family = ${v}`,
      });
    } else if (section === "font" && k === "size") {
      const n = Number(v);
      if (Number.isFinite(n)) {
        migrated.push({
          source: "alacritty",
          key: "font-size",
          from: line,
          to: String(Math.round(n)),
          quttyLine: `font-size = ${Math.round(n)}`,
        });
      }
    } else if (section === "window" && k === "opacity") {
      const n = Number(v);
      if (Number.isFinite(n)) {
        migrated.push({
          source: "alacritty",
          key: "background-opacity",
          from: line,
          to: String(n),
          quttyLine: `background-opacity = ${n}`,
        });
      }
    } else if (section === "window" && k === "blur") {
      migrated.push({
        source: "alacritty",
        key: "background-blur",
        from: line,
        to: v,
        quttyLine: `background-blur = ${v === "true"}`,
      });
    } else if (section === "selection" && k === "save_to_clipboard") {
      migrated.push({
        source: "alacritty",
        key: "copy-on-select",
        from: line,
        to: v,
        quttyLine: `copy-on-select = ${v === "true"}`,
      });
    } else if (section === "mouse" && k === "hide_when_typing") {
      migrated.push({
        source: "alacritty",
        key: "mouse-hide-while-typing",
        from: line,
        to: v,
        quttyLine: `mouse-hide-while-typing = ${v === "true"}`,
      });
    } else if (section.startsWith("keyboard")) {
      unmapped.push({
        source: "alacritty",
        raw: line,
        reason: "Alacritty keyboard binding — review or migrate with agent",
      });
    }
  }
}

function parseWeztermLua(
  content: string,
  migrated: MigratedConfigItem[],
  unmapped: UnmappedConfigItem[],
): void {
  const fontMatch = /wezterm\.font(?:_with_fallback)?\(\s*["']([^"']+)["']/
    .exec(
      content,
    );
  if (fontMatch) {
    migrated.push({
      source: "wezterm",
      key: "font-family",
      from: fontMatch[0],
      to: fontMatch[1],
      quttyLine: `font-family = ${fontMatch[1]}`,
    });
  }
  const sizeMatch = /\bfont_size\s*=\s*([0-9]+(?:\.[0-9]+)?)/.exec(content);
  if (sizeMatch) {
    const n = Math.round(Number(sizeMatch[1]));
    migrated.push({
      source: "wezterm",
      key: "font-size",
      from: sizeMatch[0],
      to: String(n),
      quttyLine: `font-size = ${n}`,
    });
  }
  const opacityMatch = /\bwindow_background_opacity\s*=\s*([0-9]+(?:\.[0-9]+)?)/
    .exec(content);
  if (opacityMatch) {
    migrated.push({
      source: "wezterm",
      key: "background-opacity",
      from: opacityMatch[0],
      to: opacityMatch[1],
      quttyLine: `background-opacity = ${opacityMatch[1]}`,
    });
  }
  const schemeMatch = /\bcolor_scheme\s*=\s*["']([^"']+)["']/.exec(content);
  if (schemeMatch) {
    const resolved = resolveThemeName(schemeMatch[1]);
    if (resolved) {
      migrated.push({
        source: "wezterm",
        key: "theme",
        from: schemeMatch[0],
        to: resolved,
        quttyLine: `theme = ${resolved}`,
      });
    } else {
      unmapped.push({
        source: "wezterm",
        raw: schemeMatch[0],
        reason: `WezTerm color_scheme "${
          schemeMatch[1]
        }" has no exact built-in Qutty match`,
      });
    }
  }
  if (/\bkeys\s*=\s*\{/.test(content)) {
    unmapped.push({
      source: "wezterm",
      raw: "config.keys = { ... }",
      reason:
        "Lua keybinding table — use Coding Agent migration for full translation",
    });
  }
}

function parseIterm2PlistXml(
  content: string,
  migrated: MigratedConfigItem[],
  unmapped: UnmappedConfigItem[],
): void {
  const fontMatch = /<key>Normal Font<\/key>\s*<string>([^<]+)<\/string>/.exec(
    content,
  );
  if (fontMatch) {
    // Format is e.g. "JetBrainsMono-Regular 14" or "Menlo-Regular 13".
    const raw = fontMatch[1].trim();
    const parts = raw.split(/\s+/);
    const maybeSize = Number(parts[parts.length - 1]);
    const family = Number.isFinite(maybeSize)
      ? parts.slice(0, -1).join(" ").replace(/-(Regular|Medium|Book)$/i, "")
      : raw;
    if (family) {
      migrated.push({
        source: "iterm2",
        key: "font-family",
        from: `Normal Font = ${raw}`,
        to: family,
        quttyLine: `font-family = ${family}`,
      });
    }
    if (Number.isFinite(maybeSize)) {
      migrated.push({
        source: "iterm2",
        key: "font-size",
        from: `Normal Font = ${raw}`,
        to: String(Math.round(maybeSize)),
        quttyLine: `font-size = ${Math.round(maybeSize)}`,
      });
    }
  }
  const transpMatch = /<key>Transparency<\/key>\s*<real>([^<]+)<\/real>/.exec(
    content,
  );
  if (transpMatch) {
    const transp = Number(transpMatch[1]);
    if (Number.isFinite(transp)) {
      const opacity = Math.max(
        0.45,
        Math.min(1, Math.round((1 - transp) * 100) / 100),
      );
      migrated.push({
        source: "iterm2",
        key: "background-opacity",
        from: `Transparency = ${transpMatch[1]}`,
        to: String(opacity),
        quttyLine: `background-opacity = ${opacity}`,
      });
    }
  }
  if (/<key>Blur<\/key>\s*<true\s*\/>/.test(content)) {
    migrated.push({
      source: "iterm2",
      key: "background-blur",
      from: "Blur = true",
      to: "true",
      quttyLine: "background-blur = true",
    });
  }
  if (/<key>CopySelection<\/key>\s*<true\s*\/>/.test(content)) {
    migrated.push({
      source: "iterm2",
      key: "copy-on-select",
      from: "CopySelection = true",
      to: "true",
      quttyLine: "copy-on-select = true",
    });
  }
  if (/<key>Keyboard Map<\/key>/.test(content)) {
    unmapped.push({
      source: "iterm2",
      raw: "Keyboard Map",
      reason: "iTerm2 custom key map — use Coding Agent migration to translate",
    });
  }
}

/** Build a complete migration plan from one or more detected terminal configuration files. */
export function buildConfigMigrationPlan(
  detected: readonly DetectedTerminalConfig[],
): ConfigMigrationPlan {
  const migrated: MigratedConfigItem[] = [];
  const unmapped: UnmappedConfigItem[] = [];
  const summaries: ConfigMigrationSourceSummary[] = [];

  for (const item of detected) {
    const mStart = migrated.length;
    const uStart = unmapped.length;
    switch (item.source) {
      case "tmux":
        parseTmuxConfig(item.content, migrated, unmapped);
        break;
      case "ghostty":
        parseGhosttyConfig(item.content, migrated, unmapped);
        break;
      case "kitty":
        parseKittyConfig(item.content, migrated, unmapped);
        break;
      case "alacritty":
        parseAlacrittyToml(item.content, migrated, unmapped);
        break;
      case "wezterm":
        parseWeztermLua(item.content, migrated, unmapped);
        break;
      case "iterm2":
        parseIterm2PlistXml(item.content, migrated, unmapped);
        break;
    }
    summaries.push({
      source: item.source,
      label: item.label,
      path: item.path,
      migratedCount: migrated.length - mStart,
      unmappedCount: unmapped.length - uStart,
    });
  }

  // Deduplicate scalar keys (last wins) while keeping every distinct `keybind = ...` line.
  const scalarOrder: string[] = [];
  const scalars = new Map<string, string>();
  const keybinds: string[] = [];
  const seenBinds = new Set<string>();

  for (const m of migrated) {
    if (m.quttyLine.startsWith("keybind = ")) {
      if (!seenBinds.has(m.quttyLine)) {
        seenBinds.add(m.quttyLine);
        keybinds.push(m.quttyLine);
      }
    } else {
      const k = m.quttyLine.split("=")[0].trim();
      if (!scalars.has(k)) scalarOrder.push(k);
      scalars.set(k, m.quttyLine);
    }
  }

  const lines: string[] = [];
  if (summaries.length > 0) {
    lines.push(
      `# Sources: ${summaries.map((s) => `${s.label} (${s.path})`).join(", ")}`,
    );
  }
  for (const k of scalarOrder) lines.push(scalars.get(k)!);
  for (const kb of keybinds) lines.push(kb);

  const quttyConfigBlock = lines.join("\n");
  const validation = parseQuttyConfig(quttyConfigBlock);

  const sourceList = summaries.length > 0
    ? summaries.map((s) => `- ${s.label}: \`${s.path}\``).join("\n")
    : "- (inspect `~/.tmux.conf`, `~/.config/ghostty/config`, `~/.config/kitty/kitty.conf`, `~/.config/alacritty/alacritty.toml`, `~/.wezterm.lua`)";

  const agentPrompt = [
    "Please migrate my existing terminal configuration into Qutty's `~/.config/qutty/config`.",
    "",
    "Detected config files on this machine:",
    sourceList,
    "",
    "Instructions:",
    "1. Read my existing terminal config file(s) and check `~/.config/qutty/config`.",
    "2. Preserve my preferred font, theme, opacity, and especially my tmux/terminal keybindings using Qutty's Ghostty-compatible `key = value` and `keybind = trigger=action` syntax.",
    "3. Run `qutty config check` after editing to verify zero warnings.",
    "4. Summarize what was migrated and list anything that couldn't be mapped directly.",
  ].join("\n");

  return {
    sources: summaries,
    migrated,
    unmapped,
    quttyConfigBlock,
    validationWarnings: validation.warnings,
    agentPrompt,
  };
}

/**
 * Idempotently merge a migration plan's config block into an existing `~/.config/qutty/config`
 * file without overwriting any user-authored lines outside the managed migration block.
 */
export function mergeMigratedConfig(
  existingContent: string,
  plan: ConfigMigrationPlan,
): string {
  const block = [
    MIGRATION_BEGIN_MARKER,
    plan.quttyConfigBlock,
    MIGRATION_END_MARKER,
  ].join("\n");

  const startIdx = existingContent.indexOf(MIGRATION_BEGIN_MARKER);
  const endIdx = existingContent.indexOf(MIGRATION_END_MARKER);
  if (startIdx >= 0 && endIdx > startIdx) {
    const before = existingContent.slice(0, startIdx).trimEnd();
    const after = existingContent.slice(endIdx + MIGRATION_END_MARKER.length)
      .trimStart();
    return [before, block, after].filter(Boolean).join("\n\n") + "\n";
  }

  const trimmed = existingContent.trimEnd();
  return trimmed ? `${trimmed}\n\n${block}\n` : `${block}\n`;
}
