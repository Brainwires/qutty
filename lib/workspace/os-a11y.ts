/**
 * The OS's accessibility settings that Qutty follows, as one OS-agnostic reading
 * ({@linkcode OsA11y}), and the parsers that turn each OS's command output into it. Pure and
 * DOM-free: desktop/os-a11y.ts runs the commands (one backend per OS) and the page combines the
 * reading with its own media queries (app/use-ui-scale.ts).
 *
 * What each OS gives:
 *
 * - macOS: `defaults export com.apple.universalaccess -` (an XML plist). Accessibility → Display
 *   → Text size is its `FontSizeCategory` dict: `global` is the system-wide size and a bundle id
 *   key (`org.qutty.Qutty`) is an app's own override (`UseGlobal` when it has none). The sizes
 *   are Dynamic Type's content size categories by their short names (`XS` … `XXXL`, `AX1` …
 *   `AX5`); `L` is the default. Increase contrast, Reduce transparency and Reduce motion are the
 *   same domain's `increaseContrast`, `reduceTransparency` and `reduceMotion` booleans (absent
 *   while never turned on).
 * - Linux: `gsettings get` of GNOME's `org.gnome.desktop.interface text-scaling-factor` (a
 *   double, Accessibility → Large Text sets 1.25) and `enable-animations`, and
 *   `org.gnome.desktop.a11y.interface high-contrast`; KDE's `forceFontDPI` in kdeglobals
 *   (`[General]`, 96 is 100%). There is no reduce-transparency setting.
 * - Windows: `reg query` of `HKCU\Software\Microsoft\Accessibility` `TextScaleFactor` (Settings
 *   → Accessibility → Text size, 100–225), `HKCU\Control Panel\Accessibility\HighContrast`
 *   `Flags` (bit 1: on), `HKCU\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize`
 *   `EnableTransparency` (0: Transparency effects off) and `HKCU\Control Panel\Desktop\
 *   WindowMetrics` `MinAnimate` ("0": Animation effects off).
 *
 * Every field is `null` when the OS did not say (a key never set, a command missing).
 *
 * @module
 */

/** The OS accessibility settings Qutty follows; `null`: unknown. */
export interface OsA11y {
  /** The system text size as a multiplier of the default (1: default; macOS XXL ≈ 1.24). */
  textScale: number | null;
  /** Increase contrast (macOS), high contrast (GNOME, Windows). */
  highContrast: boolean | null;
  /** Reduce transparency (macOS), Transparency effects off (Windows). */
  reduceTransparency: boolean | null;
  /** Reduce motion (macOS), animations off (GNOME, Windows). */
  reduceMotion: boolean | null;
}

/** Nothing known. */
export const UNKNOWN_A11Y: Readonly<OsA11y> = Object.freeze({
  textScale: null,
  highContrast: null,
  reduceTransparency: null,
  reduceMotion: null,
});

/** The widest system text scale taken (an AX size beyond this would leave no room for tiles). */
const TEXT_SCALE_RANGE = { min: 0.8, max: 1.6 } as const;

/**
 * Dynamic Type's body text size per content size category (Apple's HIG table, in pt at the
 * default `L` = 17), as a multiplier of the default. macOS draws its text smaller (13pt body at
 * `L`) but the steps are the same ratios.
 */
export const MAC_TEXT_SIZES: Readonly<Record<string, number>> = Object.freeze({
  XS: 14 / 17,
  S: 15 / 17,
  M: 16 / 17,
  L: 1,
  XL: 19 / 17,
  XXL: 21 / 17,
  XXXL: 23 / 17,
  AX1: 28 / 17,
  AX2: 33 / 17,
  AX3: 40 / 17,
  AX4: 47 / 17,
  AX5: 53 / 17,
});

/** A text scale clamped to {@linkcode TEXT_SCALE_RANGE}, or `null` when not a usable number. */
export function clampTextScale(v: unknown): number | null {
  if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) return null;
  return Math.min(TEXT_SCALE_RANGE.max, Math.max(TEXT_SCALE_RANGE.min, v));
}

/** An untrusted reading (from the backend) as an {@linkcode OsA11y}. */
export function sanitizeOsA11y(raw: unknown): OsA11y {
  const r = raw && typeof raw === "object"
    ? raw as Record<string, unknown>
    : {};
  const bool = (v: unknown) => typeof v === "boolean" ? v : null;
  return {
    textScale: clampTextScale(r.textScale),
    highContrast: bool(r.highContrast),
    reduceTransparency: bool(r.reduceTransparency),
    reduceMotion: bool(r.reduceMotion),
  };
}

// ---- macOS ----------------------------------------------------------------------------------

function unescapeXml(s: string): string {
  return s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'").replace(/&amp;/g, "&");
}

type PlistValue =
  | boolean
  | number
  | string
  | null
  | PlistValue[]
  | { [key: string]: PlistValue };

const PLIST_TOKEN =
  /<(\/?)(dict|array|plist)(?:\s[^>]*)?>|<(dict|array|true|false|string)\s*\/>|<key>([^<]*)<\/key>|<(string|integer|real|date|data)>([^<]*)<\/\5>/g;

/**
 * An XML plist (what `defaults export … -` prints) as plain values: dicts as records, arrays,
 * booleans, numbers and strings (dates and data as their text). `null` when it has no root.
 */
export function parsePlist(xml: string): PlistValue {
  const tokens = [...xml.matchAll(PLIST_TOKEN)];
  let i = 0;
  const value = (): PlistValue => {
    const t = tokens[i++];
    if (!t) return null;
    if (t[3]) {
      if (t[3] === "true") return true;
      if (t[3] === "false") return false;
      if (t[3] === "string") return "";
      return t[3] === "dict" ? {} : [];
    }
    if (t[5]) {
      const text = unescapeXml(t[6]);
      return t[5] === "integer" || t[5] === "real" ? Number(text) : text;
    }
    if (t[2] === "dict" && !t[1]) {
      const out: { [key: string]: PlistValue } = {};
      while (i < tokens.length) {
        const k = tokens[i];
        if (k[2] === "dict" && k[1]) {
          i++;
          break;
        }
        i++;
        if (k[4] === undefined) continue;
        out[unescapeXml(k[4])] = value();
      }
      return out;
    }
    if (t[2] === "array" && !t[1]) {
      const out: PlistValue[] = [];
      while (i < tokens.length) {
        if (tokens[i][2] === "array" && tokens[i][1]) {
          i++;
          break;
        }
        out.push(value());
      }
      return out;
    }
    if (t[2] === "plist" && !t[1]) return value();
    return null;
  };
  return value();
}

/** A plist boolean as macOS writes it: `<true/>`, or an integer 0 / 1. */
function plistBool(v: unknown): boolean | null {
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return v !== 0;
  return null;
}

/** A content size category's multiplier (`XXL` → 21/17), `null` for `UseGlobal` or junk. */
export function macTextScale(category: unknown): number | null {
  if (typeof category !== "string") return null;
  const s = MAC_TEXT_SIZES[category.trim().toUpperCase()];
  return s === undefined ? null : s;
}

/**
 * `defaults export com.apple.universalaccess -` as an {@linkcode OsA11y}: the app's own Text
 * size override when it has one (`appId` in `FontSizeCategory`), else the global one.
 */
export function parseMacUniversalAccess(xml: string, appId: string): OsA11y {
  const root = parsePlist(xml);
  const top: Record<string, unknown> = root && typeof root === "object" &&
      !Array.isArray(root)
    ? root
    : {};
  const sizes = top.FontSizeCategory;
  let textScale: number | null = null;
  if (sizes && typeof sizes === "object") {
    const d = sizes as Record<string, unknown>;
    textScale = macTextScale(d[appId]) ?? macTextScale(d.global);
  }
  return {
    textScale: textScale === null ? null : clampTextScale(textScale),
    highContrast: plistBool(top.increaseContrast),
    reduceTransparency: plistBool(top.reduceTransparency),
    reduceMotion: plistBool(top.reduceMotion),
  };
}

// ---- Linux ----------------------------------------------------------------------------------

/** `gsettings get …` of a double (`1.25`), or `null`. */
export function parseGsettingsDouble(out: string): number | null {
  const m = out.trim().match(/^(?:double\s+)?(-?\d+(?:\.\d+)?)$/);
  return m ? Number(m[1]) : null;
}

/** `gsettings get …` of a boolean (`true` / `false`), or `null`. */
export function parseGsettingsBool(out: string): boolean | null {
  const s = out.trim();
  return s === "true" ? true : s === "false" ? false : null;
}

/** KDE's kdeglobals: `forceFontDPI` under `[General]` as a multiplier of 96, or `null` (unset, 0). */
export function parseKdeFontDpi(ini: string): number | null {
  let section = "";
  for (const raw of ini.split(/\r?\n/)) {
    const line = raw.trim();
    const sec = line.match(/^\[(.+)\]$/);
    if (sec) {
      section = sec[1];
      continue;
    }
    if (section !== "General") continue;
    const kv = line.match(/^forceFontDPI\s*=\s*(\d+)\s*$/);
    if (kv) {
      const dpi = Number(kv[1]);
      return dpi > 0 ? dpi / 96 : null;
    }
  }
  return null;
}

/** The readings of a Linux desktop, any of them missing. */
export interface LinuxA11yOutputs {
  /** `gsettings get org.gnome.desktop.interface text-scaling-factor`. */
  textScalingFactor?: string;
  /** `gsettings get org.gnome.desktop.a11y.interface high-contrast`. */
  highContrast?: string;
  /** `gsettings get org.gnome.desktop.interface enable-animations`. */
  enableAnimations?: string;
  /** `~/.config/kdeglobals`. */
  kdeglobals?: string;
}

/** A Linux desktop's readings as an {@linkcode OsA11y}: GNOME's text scale, else KDE's DPI. */
export function parseLinuxA11y(o: LinuxA11yOutputs): OsA11y {
  const gnome = o.textScalingFactor === undefined
    ? null
    : parseGsettingsDouble(o.textScalingFactor);
  const kde = o.kdeglobals === undefined ? null : parseKdeFontDpi(o.kdeglobals);
  // GNOME's 1.0 is also what a KDE session's gsettings answers: KDE's own DPI wins over it.
  const scale = gnome !== null && gnome !== 1 ? gnome : kde ?? gnome;
  const anim = o.enableAnimations === undefined
    ? null
    : parseGsettingsBool(o.enableAnimations);
  return {
    textScale: clampTextScale(scale),
    highContrast: o.highContrast === undefined
      ? null
      : parseGsettingsBool(o.highContrast),
    reduceTransparency: null,
    reduceMotion: anim === null ? null : !anim,
  };
}

// ---- Windows --------------------------------------------------------------------------------

/**
 * One value from `reg query <key> /v <name>`: its type and data (`REG_DWORD 0x7d` → 125,
 * `REG_SZ 126` → "126"), or `null` when the output has no such line.
 */
export function parseRegValue(
  out: string,
  name: string,
): number | string | null {
  for (const line of out.split(/\r?\n/)) {
    const m = line.trim().match(/^(\S+)\s+(REG_\w+)\s*(.*)$/);
    if (!m || m[1].toLowerCase() !== name.toLowerCase()) continue;
    const data = m[3].trim();
    if (m[2] === "REG_DWORD" || m[2] === "REG_QWORD") {
      const n = Number(data);
      return Number.isFinite(n) ? n : null;
    }
    return data;
  }
  return null;
}

/** The outputs of the `reg query` calls, any of them missing. */
export interface WindowsA11yOutputs {
  /** `reg query HKCU\Software\Microsoft\Accessibility /v TextScaleFactor`. */
  textScaleFactor?: string;
  /** `reg query "HKCU\Control Panel\Accessibility\HighContrast" /v Flags`. */
  highContrastFlags?: string;
  /** `reg query HKCU\...\Themes\Personalize /v EnableTransparency`. */
  enableTransparency?: string;
  /** `reg query "HKCU\Control Panel\Desktop\WindowMetrics" /v MinAnimate`. */
  minAnimate?: string;
}

/** Windows' readings as an {@linkcode OsA11y}. */
export function parseWindowsA11y(o: WindowsA11yOutputs): OsA11y {
  const num = (out: string | undefined, name: string) => {
    if (out === undefined) return null;
    const v = parseRegValue(out, name);
    const n = typeof v === "string" ? Number(v) : v;
    return typeof n === "number" && Number.isFinite(n) ? n : null;
  };
  const factor = num(o.textScaleFactor, "TextScaleFactor");
  const flags = num(o.highContrastFlags, "Flags");
  const transparency = num(o.enableTransparency, "EnableTransparency");
  const minAnimate = num(o.minAnimate, "MinAnimate");
  return {
    textScale: factor === null ? null : clampTextScale(factor / 100),
    highContrast: flags === null ? null : (flags & 1) === 1,
    reduceTransparency: transparency === null ? null : transparency === 0,
    reduceMotion: minAnimate === null ? null : minAnimate === 0,
  };
}
