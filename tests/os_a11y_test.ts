// The OS accessibility readings (lib/workspace/os-a11y.ts) parsed from fixture outputs of each
// OS's command: `defaults export com.apple.universalaccess -` (macOS), `gsettings get` and
// kdeglobals (Linux), `reg query` (Windows); and the desktop side's per-OS backends and its
// deduplicating reader (desktop/os-a11y.ts) against a fake runner.

import { assertEquals } from "@std/assert";
import {
  clampTextScale,
  MAC_TEXT_SIZES,
  macTextScale,
  parseGsettingsBool,
  parseGsettingsDouble,
  parseKdeFontDpi,
  parseLinuxA11y,
  parseMacUniversalAccess,
  parsePlist,
  parseRegValue,
  parseWindowsA11y,
  sanitizeOsA11y,
  UNKNOWN_A11Y,
} from "../lib/workspace/os-a11y.ts";
import {
  a11yBackend,
  linuxBackend,
  macBackend,
  OsA11yReader,
  windowsBackend,
} from "../desktop/os-a11y.ts";
import type { CommandRunner } from "../desktop/ollama.ts";

const APP = "org.qutty.Qutty";

/** What macOS 15+ prints, trimmed: Text size XXL, an app on its own size, other keys around. */
const MAC_XML = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>FontSizeCategory</key>
	<dict>
		<key>com.apple.MobileSMS</key>
		<string>UseGlobal</string>
		<key>com.apple.Notes</key>
		<string>AX2</string>
		<key>global</key>
		<string>XXL</string>
		<key>version</key>
		<string>3.0</string>
	</dict>
	<key>History</key>
	<dict>
		<key>MouseKeys</key>
		<array>
			<dict>
				<key>Date</key>
				<date>2026-10-29T18:42:04Z</date>
				<key>reduceTransparency</key>
				<true/>
			</dict>
		</array>
	</dict>
	<key>closeViewZoomFactor</key>
	<integer>1</integer>
	<key>increaseContrast</key>
	<true/>
	<key>reduceMotion</key>
	<false/>
	<key>reduceTransparency</key>
	<integer>1</integer>
</dict>
</plist>
`;

Deno.test("plist: nested dicts and arrays, scalars, escapes", () => {
  const v = parsePlist(MAC_XML) as Record<string, unknown>;
  assertEquals((v.FontSizeCategory as Record<string, unknown>).global, "XXL");
  assertEquals(v.closeViewZoomFactor, 1);
  assertEquals(v.increaseContrast, true);
  // A key inside History's array does not leak to the top.
  assertEquals(v.reduceTransparency, 1);
  assertEquals(
    parsePlist(
      "<plist><dict><key>a&amp;b</key><string>&lt;x&gt;</string></dict></plist>",
    ),
    { "a&b": "<x>" },
  );
  assertEquals(parsePlist(""), null);
  assertEquals(parsePlist("<plist><dict/></plist>"), {});
});

Deno.test("macOS: Text size, its per-app override, contrast, transparency, motion", () => {
  assertEquals(parseMacUniversalAccess(MAC_XML, APP), {
    textScale: 21 / 17,
    highContrast: true,
    reduceTransparency: true,
    reduceMotion: false,
  });
  // Qutty's own size wins over the global one (clamped: AX2 is 33/17).
  const own = MAC_XML.replace(
    "<key>com.apple.Notes</key>",
    `<key>${APP}</key>\n\t\t<string>S</string>\n\t\t<key>com.apple.Notes</key>`,
  );
  assertEquals(parseMacUniversalAccess(own, APP).textScale, 15 / 17);
  assertEquals(
    parseMacUniversalAccess(MAC_XML, "com.apple.Notes").textScale,
    1.6,
  );
  // `UseGlobal` falls back to the global size.
  assertEquals(
    parseMacUniversalAccess(MAC_XML, "com.apple.MobileSMS").textScale,
    21 / 17,
  );
  // Never set: nothing known.
  assertEquals(
    parseMacUniversalAccess("<plist><dict></dict></plist>", APP),
    UNKNOWN_A11Y,
  );
  assertEquals(macTextScale("L"), 1);
  assertEquals(macTextScale("xl"), 19 / 17);
  assertEquals(macTextScale("UseGlobal"), null);
  assertEquals(macTextScale(3), null);
  assertEquals(Object.keys(MAC_TEXT_SIZES).length, 12);
});

Deno.test("Linux: GNOME's gsettings, KDE's forceFontDPI", () => {
  assertEquals(parseGsettingsDouble("1.25\n"), 1.25);
  assertEquals(parseGsettingsDouble("double 1.5"), 1.5);
  assertEquals(parseGsettingsDouble("No such key"), null);
  assertEquals(parseGsettingsBool("true\n"), true);
  assertEquals(parseGsettingsBool("false"), false);
  assertEquals(parseGsettingsBool("'x'"), null);
  const kde =
    "[General]\nfont=Noto Sans,10\nforceFontDPI=120\n\n[KDE]\nAnimationDurationFactor=0\n";
  assertEquals(parseKdeFontDpi(kde), 1.25);
  assertEquals(parseKdeFontDpi("[General]\nforceFontDPI=0\n"), null);
  assertEquals(parseKdeFontDpi("[KDE]\nforceFontDPI=144\n"), null);
  assertEquals(
    parseLinuxA11y({
      textScalingFactor: "1.25\n",
      highContrast: "true\n",
      enableAnimations: "false\n",
    }),
    {
      textScale: 1.25,
      highContrast: true,
      reduceTransparency: null,
      reduceMotion: true,
    },
  );
  // A KDE session: gsettings answers its 1.0 default; KDE's DPI wins.
  assertEquals(
    parseLinuxA11y({ textScalingFactor: "1.0", kdeglobals: kde }).textScale,
    1.25,
  );
  assertEquals(parseLinuxA11y({}), UNKNOWN_A11Y);
});

Deno.test("Windows: reg query values", () => {
  const scale =
    "\r\nHKEY_CURRENT_USER\\Software\\Microsoft\\Accessibility\r\n" +
    "    TextScaleFactor    REG_DWORD    0x96\r\n\r\n";
  assertEquals(parseRegValue(scale, "TextScaleFactor"), 150);
  assertEquals(parseRegValue(scale, "Other"), null);
  const hc =
    "HKEY_CURRENT_USER\\Control Panel\\Accessibility\\HighContrast\r\n" +
    "    Flags    REG_SZ    127\r\n";
  assertEquals(parseRegValue(hc, "Flags"), "127");
  assertEquals(
    parseWindowsA11y({
      textScaleFactor: scale,
      highContrastFlags: hc,
      enableTransparency:
        "HKEY_CURRENT_USER\\...\\Personalize\r\n    EnableTransparency    REG_DWORD    0x0\r\n",
      minAnimate:
        "HKEY_CURRENT_USER\\Control Panel\\Desktop\\WindowMetrics\r\n    MinAnimate    REG_SZ    0\r\n",
    }),
    {
      textScale: 1.5,
      highContrast: true,
      reduceTransparency: true,
      reduceMotion: true,
    },
  );
  assertEquals(
    parseWindowsA11y({
      highContrastFlags: "    Flags    REG_SZ    126\r\n",
      enableTransparency: "    EnableTransparency    REG_DWORD    0x1\r\n",
    }),
    {
      textScale: null,
      highContrast: false,
      reduceTransparency: false,
      reduceMotion: null,
    },
  );
  // 225% is past the range.
  assertEquals(
    parseWindowsA11y({
      textScaleFactor: "    TextScaleFactor    REG_DWORD    0xe1\r\n",
    }).textScale,
    1.6,
  );
});

Deno.test("sanitizeOsA11y and clampTextScale", () => {
  assertEquals(sanitizeOsA11y(null), UNKNOWN_A11Y);
  assertEquals(
    sanitizeOsA11y({
      textScale: 9,
      highContrast: 1,
      reduceTransparency: true,
      reduceMotion: false,
    }),
    {
      textScale: 1.6,
      highContrast: null,
      reduceTransparency: true,
      reduceMotion: false,
    },
  );
  assertEquals(clampTextScale(0.2), 0.8);
  assertEquals(clampTextScale(-1), null);
  assertEquals(clampTextScale("1.2"), null);
});

/** A runner answering by argv, recording every call. */
function fakeRunner(answers: Record<string, string | null>) {
  const calls: string[] = [];
  const runner: CommandRunner = {
    run: (program, args) => {
      const key = [program, ...args].join(" ");
      calls.push(key);
      const out = answers[key];
      return Promise.resolve(
        out === undefined || out === null
          ? { code: 1, out: "" }
          : { code: 0, out },
      );
    },
  };
  return { runner, calls };
}

Deno.test("backends: each OS's commands, a failure as unknown", async () => {
  const mac = fakeRunner({
    "/usr/bin/defaults export com.apple.universalaccess -": MAC_XML,
  });
  assertEquals((await macBackend(mac.runner)).textScale, 21 / 17);
  assertEquals(await macBackend(fakeRunner({}).runner), UNKNOWN_A11Y);

  const gnome = fakeRunner({
    "gsettings get org.gnome.desktop.interface text-scaling-factor": "1.5\n",
    "gsettings get org.gnome.desktop.a11y.interface high-contrast": "false\n",
    "gsettings get org.gnome.desktop.interface enable-animations": "true\n",
  });
  const read: string[] = [];
  const readFile = (p: string) => {
    read.push(p);
    return undefined;
  };
  // Hermetic: the injected home, never the process's HOME or XDG_CONFIG_HOME.
  const linux = linuxBackend({
    readFile,
    home: "/home/u",
    configHome: undefined,
  });
  assertEquals(await linux(gnome.runner), {
    textScale: 1.5,
    highContrast: false,
    reduceTransparency: null,
    reduceMotion: false,
  });
  assertEquals(read, ["/home/u/.config/kdeglobals"]);
  // XDG_CONFIG_HOME, when injected, wins over home.
  await linuxBackend({ readFile, home: "/home/u", configHome: "/cfg" })(
    gnome.runner,
  );
  assertEquals(read.at(-1), "/cfg/kdeglobals");
  // Neither: nothing is read.
  read.length = 0;
  await linuxBackend({ readFile, home: undefined, configHome: undefined })(
    gnome.runner,
  );
  assertEquals(read, []);

  const win = fakeRunner({
    "reg query HKCU\\Software\\Microsoft\\Accessibility /v TextScaleFactor":
      "    TextScaleFactor    REG_DWORD    0x7d\r\n",
  });
  assertEquals((await windowsBackend(win.runner)).textScale, 1.25);
  assertEquals(win.calls.length, 4);

  assertEquals(a11yBackend("darwin"), macBackend);
  assertEquals(a11yBackend("windows"), windowsBackend);
  assertEquals(a11yBackend("freebsd"), null);
});

Deno.test("OsA11yReader: reads close together share one run; no backend is unknown", async () => {
  let now = 0;
  const mac = fakeRunner({
    "/usr/bin/defaults export com.apple.universalaccess -": MAC_XML,
  });
  const reader = new OsA11yReader({
    backend: macBackend,
    runner: mac.runner,
    now: () => now,
  });
  await reader.read();
  now = 1000;
  await reader.read();
  assertEquals(mac.calls.length, 1);
  now = 5000;
  assertEquals((await reader.read()).highContrast, true);
  assertEquals(mac.calls.length, 2);
  const none = new OsA11yReader({ backend: null, runner: mac.runner });
  assertEquals(await none.read(), UNKNOWN_A11Y);
});
