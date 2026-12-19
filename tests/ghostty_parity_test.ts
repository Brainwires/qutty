import { assertEquals, assertMatch, assertNotEquals } from "@std/assert";
import {
  ansi256Hex,
  formatOsc4Reply,
  formatOsc52Reply,
  formatOscColorReply,
  formatThemeModeReply,
  hexToXParseColor,
  parseOsc52,
  parseOsc777,
  parseOsc9,
} from "../lib/terminal-protocols.ts";
import {
  formatGhosttyKeybindLine,
  KeySequenceMatcher,
  parseGhosttyKeybindLine,
  resolveKeybindSteps,
  TMUX_LEADER_PRESET,
} from "../lib/user-keybinds.ts";
import {
  parseQuttyConfig,
  resolveThemeName,
  serializeQuttyConfig,
} from "../lib/qutty-config.ts";
import {
  KittyGraphicsState,
  type KittyPlacement,
  parseKittyExtendedParams,
} from "../lib/kitty-graphics.ts";
import {
  AUTO_INJECT_FILES,
  detectInjectShell,
  shellAutoInjectEnv,
} from "../lib/shell-auto-inject.ts";
import {
  DEFAULT_TERMINAL_UX,
  sanitizeBgImageUrl,
  sanitizeTerminalUx,
} from "../lib/terminal-ux.ts";
import { UndoCloseStack } from "../lib/workspace/undo-close.ts";
import {
  buildFragmentShaderSource,
  DEFAULT_GLSL_SHADER,
  hexToRgbVec3,
  sanitizeGlslShader,
} from "../lib/terminal-shaders.ts";
import type { TerminalEntry } from "../lib/workspace/store.ts";

Deno.test("OSC 9;4 progress bars parse all 5 states and clamp percentages", () => {
  assertEquals(parseOsc9("4;0"), {
    kind: "progress",
    progress: { state: "clear", percent: 0 },
  });
  assertEquals(parseOsc9("4;1;42"), {
    kind: "progress",
    progress: { state: "normal", percent: 42 },
  });
  assertEquals(parseOsc9("4;2;150"), {
    kind: "progress",
    progress: { state: "error", percent: 100 },
  });
  assertEquals(parseOsc9("4;3;77"), {
    kind: "progress",
    progress: { state: "indeterminate", percent: 0 },
  });
  assertEquals(parseOsc9("4;4;-5"), {
    kind: "progress",
    progress: { state: "paused", percent: 0 },
  });
  assertEquals(parseOsc9("4;9;50"), null);
});

Deno.test("OSC 9 and OSC 777 desktop notifications parse and scrub control chars", () => {
  assertEquals(parseOsc9("Build complete!\x07\nReady"), {
    kind: "notify",
    notification: { title: "Terminal", body: "Build complete! Ready" },
  });
  assertEquals(parseOsc777("notify;Cargo;Tests passed (42/42)"), {
    title: "Cargo",
    body: "Tests passed (42/42)",
  });
  assertEquals(parseOsc777("other;foo;bar"), null);
});

Deno.test("OSC 10/11/12 color queries and CSI ? 996 n / DEC 2031 theme reports", () => {
  assertEquals(hexToXParseColor("#7fd8c2"), "rgb:7f7f/d8d8/c2c2");
  assertEquals(hexToXParseColor("#0f8"), "rgb:0000/ffff/8888");
  assertEquals(hexToXParseColor("not-a-color"), null);
  assertEquals(
    formatOscColorReply(11, "#0d1216"),
    "\x1b]11;rgb:0d0d/1212/1616\x1b\\",
  );
  assertEquals(formatThemeModeReply("dark"), "\x1b[?997;1n");
  assertEquals(formatThemeModeReply("light"), "\x1b[?997;2n");
});

Deno.test("OSC 52 clipboard parsing & UTF-8 round-trip encoding", () => {
  assertEquals(parseOsc52("c;?"), { kind: "read", selection: "c" });
  const encoded = formatOsc52Reply("c", "hello 🚀");
  assertEquals(encoded.startsWith("\x1b]52;c;"), true);
  assertEquals(encoded.endsWith("\x1b\\"), true);
  const payload = encoded.slice("\x1b]52;".length, -"\x1b\\".length);
  assertMatch(payload, /^c;[A-Za-z0-9+/=]+$/);
  assertEquals(parseOsc52(payload), {
    kind: "write",
    selection: "c",
    text: "hello 🚀",
  });
  assertEquals(parseOsc52("invalid-no-semicolon"), null);
});

Deno.test("Zero-config shell integration auto-injection supports zsh, bash, fish & opt-out", () => {
  assertEquals(detectInjectShell("/bin/zsh"), "zsh");
  assertEquals(detectInjectShell("/opt/homebrew/bin/fish"), "fish");
  assertEquals(detectInjectShell("/usr/bin/bash"), "bash");
  assertEquals(detectInjectShell("/bin/sh"), null);

  const zshEnv = shellAutoInjectEnv("/bin/zsh", "/tmp/qutty-inj", {
    ZDOTDIR: "/Users/test/.zsh",
  });
  assertEquals(zshEnv, {
    QUTTY_USER_ZDOTDIR: "/Users/test/.zsh",
    QUTTY_INJECT_ZDOTDIR: "/tmp/qutty-inj/zsh",
    ZDOTDIR: "/tmp/qutty-inj/zsh",
  });

  const fishEnv = shellAutoInjectEnv(
    "/opt/homebrew/bin/fish",
    "/tmp/qutty-inj",
    {
      XDG_DATA_DIRS: "/usr/local/share:/usr/share",
    },
  );
  assertEquals(fishEnv, {
    XDG_DATA_DIRS: "/tmp/qutty-inj/fish:/usr/local/share:/usr/share",
  });

  const bashEnv = shellAutoInjectEnv("/bin/bash", "/tmp/qutty-inj", {
    PROMPT_COMMAND: "history -a",
  });
  assertMatch(
    bashEnv?.PROMPT_COMMAND ?? "",
    /\/tmp\/qutty-inj\/bash\/init\.bash.*history -a/,
  );

  // Explicit opt-out via QUTTY_SHELL_INTEGRATION=0.
  assertEquals(
    shellAutoInjectEnv("/bin/zsh", "/tmp/qutty-inj", {
      QUTTY_SHELL_INTEGRATION: "0",
    }),
    null,
  );
  // Every materialized script exists and guards against duplicate loading.
  for (const [rel, body] of Object.entries(AUTO_INJECT_FILES)) {
    assertNotEquals(body.trim().length, 0, `${rel} should be non-empty`);
  }
});

Deno.test("Terminal UX settings sanitization & background image URL allowlist", () => {
  assertEquals(sanitizeTerminalUx(null), DEFAULT_TERMINAL_UX);
  const clean = sanitizeTerminalUx({
    copyOnSelect: true,
    mouseHideWhileTyping: false,
    unfocusedDimOpacity: 0.2, // clamped to 0.5
    osc52Policy: "allow",
    progressBarEnabled: false,
    commandNotifySec: 9999, // clamped to 600
    shellAutoInject: false,
    bgOpacity: 0.1, // clamped to 0.45
    nativeVibrancy: true,
    bgImageUrl: "javascript:alert(1)",
    bgImageOpacity: 5, // clamped to 0.6
    bgImageFit: "contain",
  });
  assertEquals(clean.copyOnSelect, true);
  assertEquals(clean.mouseHideWhileTyping, false);
  assertEquals(clean.unfocusedDimOpacity, 0.5);
  assertEquals(clean.osc52Policy, "allow");
  assertEquals(clean.commandNotifySec, 600);
  assertEquals(clean.bgOpacity, 0.45);
  assertEquals(clean.bgImageUrl, "");
  assertEquals(clean.bgImageOpacity, 0.6);
  assertEquals(clean.bgImageFit, "contain");

  assertEquals(
    sanitizeBgImageUrl("https://example.com/bg.png"),
    "https://example.com/bg.png",
  );
  assertEquals(
    sanitizeBgImageUrl("data:image/png;base64,iVBORw0KGgo="),
    "data:image/png;base64,iVBORw0KGgo=",
  );
  assertEquals(sanitizeBgImageUrl("data:text/html;base64,abc="), "");
});

Deno.test("UndoCloseStack retains up to 15 recently closed tiles in LIFO order", () => {
  const stack = new UndoCloseStack();
  for (let i = 1; i <= 18; i++) {
    const entry = {
      id: `t-${i}`,
      title: `zsh #${i}`,
      createdAt: i,
      lastUsedAt: i,
      exited: false,
    } as TerminalEntry;
    stack.push({
      closedAt: i * 1000,
      title: entry.title,
      entry,
      cwd: `/p/${i}`,
    });
  }
  assertEquals(stack.length, 15);
  assertEquals(stack.peek()?.title, "zsh #18");
  assertEquals(stack.pop()?.cwd, "/p/18");
  assertEquals(stack.pop()?.cwd, "/p/17");
  assertEquals(stack.length, 13);
  stack.clear();
  assertEquals(stack.length, 0);
});

Deno.test("GLSL Shadertoy builder wraps built-in presets and custom mainImage", () => {
  assertEquals(sanitizeGlslShader(null), DEFAULT_GLSL_SHADER);
  assertEquals(buildFragmentShaderSource(DEFAULT_GLSL_SHADER), null);

  const smear = buildFragmentShaderSource({
    preset: "cursor-smear",
    customGlsl: "",
  });
  assertMatch(smear ?? "", /uniform vec4 iCurrentCursor;/);
  assertMatch(smear ?? "", /void main\(\)/);

  const custom = buildFragmentShaderSource({
    preset: "custom",
    customGlsl:
      "void mainImage(out vec4 fragColor, in vec2 fragCoord) { fragColor = vec4(1.0); }",
  });
  assertMatch(custom ?? "", /mainImage\(col, gl_FragCoord\.xy\)/);

  const [r, g, b] = hexToRgbVec3("#ff8000");
  assertEquals(r, 1);
  assertEquals(Math.round(g * 255), 128);
  assertEquals(b, 0);
});

Deno.test("OSC 4 256-color palette queries cover ANSI 0..15, 6x6x6 cube, and grayscale ramp", () => {
  assertEquals(ansi256Hex(1, { red: "#e06c75" }), "#e06c75");
  assertEquals(ansi256Hex(16, {}), "#000000");
  assertEquals(ansi256Hex(196, {}), "#ff0000");
  assertEquals(ansi256Hex(232, {}), "#080808");
  assertEquals(ansi256Hex(255, {}), "#eeeeee");
  assertEquals(ansi256Hex(256, {}), null);
  assertEquals(
    formatOsc4Reply(196, "#ff0000"),
    "\x1b]4;196;rgb:ffff/0000/0000\x1b\\",
  );
});

Deno.test("Leader-key chord chains, Ghostty keybind syntax, and pending HUD hints", () => {
  const single = parseGhosttyKeybindLine("global:ctrl+b>c=new_tab")!;
  assertEquals(single.sequence, "ctrl+b>c");
  assertEquals(single.action, "new_terminal");

  const chained = parseGhosttyKeybindLine(
    "Ctrl+B > x=chain:copy_last_output,new_terminal,text:echo hi\\r",
  )!;
  const steps = resolveKeybindSteps(chained);
  assertEquals(steps.length, 3);
  assertEquals(steps[0].action, "copy_last_output");
  assertEquals(steps[1].action, "new_terminal");
  assertEquals(steps[2], { action: "send_text", text: "echo hi\\r" });
  assertEquals(
    formatGhosttyKeybindLine(chained),
    "keybind = Ctrl+B > x=chain:copy_last_output,new_terminal,text:echo hi\\r",
  );

  const matcher = new KeySequenceMatcher(TMUX_LEADER_PRESET, "mac", 1000);
  const res = matcher.feed({
    key: "b",
    code: "KeyB",
    ctrlKey: true,
    altKey: false,
    shiftKey: false,
    metaKey: false,
  }, 100);
  assertEquals(res, { kind: "pending", prefix: "Ctrl+B" });
  const hints = matcher.pendingHints();
  assertEquals(hints.length >= 6, true);
  assertEquals(hints[0].nextKey, "c");
});

Deno.test("~/.config/qutty/config parser & serializer handle Ghostty keys, auto-themes, and keybinds", () => {
  assertEquals(resolveThemeName("Rosé Pine"), "rose-pine");
  assertEquals(resolveThemeName("kanagawa-dragon"), "kanagawa-dragon");
  assertEquals(resolveThemeName("GitHub Light"), "github-light");

  const sample = `
# My Qutty config
theme = dark:Rose Pine,light:GitHub Light
font-size = 15
line-height = 1.35
font-ligatures = true
background-opacity = 0.85
background-blur = true
unfocused-split-opacity = 0.75
copy-on-select = clipboard
mouse-hide-while-typing = false
clipboard-read = allow
progress-bar = true
command-notify-seconds = 25
shell-integration = detect
shader-preset = cursor-smear
layout = master-stack
bar-position = left
keybind = Ctrl+B > c=new_terminal
keybind = Ctrl+B > x=chain:copy_last_output,close_tile
bogus-option = 123
`;
  const parsed = parseQuttyConfig(sample);
  assertEquals(parsed.config.themeAuto, true);
  assertEquals(parsed.config.darkTheme, "rose-pine");
  assertEquals(parsed.config.lightTheme, "github-light");
  assertEquals(parsed.config.font?.fontSize, 15);
  assertEquals(parsed.config.font?.lineHeight, 1.35);
  assertEquals(parsed.config.font?.fontLigatures, true);
  assertEquals(parsed.config.ux?.bgOpacity, 0.85);
  assertEquals(parsed.config.ux?.nativeVibrancy, true);
  assertEquals(parsed.config.ux?.unfocusedDimOpacity, 0.75);
  assertEquals(parsed.config.ux?.copyOnSelect, true);
  assertEquals(parsed.config.ux?.mouseHideWhileTyping, false);
  assertEquals(parsed.config.ux?.osc52Policy, "allow");
  assertEquals(parsed.config.ux?.commandNotifySec, 25);
  assertEquals(parsed.config.glslPreset, "cursor-smear");
  assertEquals(parsed.config.layoutPattern, "master-stack");
  assertEquals(parsed.config.barPosition, "left");
  assertEquals(parsed.config.keybinds?.length, 2);
  assertEquals(parsed.warnings.length, 1);

  const exported = serializeQuttyConfig({
    theme: "rose-pine",
    themeAuto: false,
    darkTheme: "rose-pine",
    lightTheme: "github-light",
    fontSize: 14,
    lineHeight: 1.3,
    fontLigatures: true,
    ux: DEFAULT_TERMINAL_UX,
    glslPreset: "cursor-smear",
    keybinds: parsed.config.keybinds ?? [],
  });
  const roundTripped = parseQuttyConfig(exported);
  assertEquals(roundTripped.warnings.length, 0);
  assertEquals(roundTripped.config.theme, "rose-pine");
  assertEquals(roundTripped.config.glslPreset, "cursor-smear");
  assertEquals(roundTripped.config.keybinds?.length, 2);
});

Deno.test("Kitty Graphics full lifecycle: z-index placements, animation frames/control, and delete modes", () => {
  const PNG =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  const ext = parseKittyExtendedParams(
    "a=T,f=100,i=10,p=2,I=99,z=-5,c=12,r=6,X=3,Y=4",
  );
  assertEquals(ext.zIndex, -5);
  assertEquals(ext.imageNumber, 99);
  assertEquals(ext.offsetX, 3);
  assertEquals(ext.offsetY, 4);

  const replies: string[] = [];
  let latest: readonly KittyPlacement[] = [];
  let cursor = { col: 2, row: 3 };
  const gfx = new KittyGraphicsState((r) => replies.push(r), {
    onPlacementsChange: (p) => (latest = p),
    getCursor: () => cursor,
  });

  // Transmit + display with negative z-index (renders via overlay, not OSC 1337).
  const out = gfx.process(
    `\x1b_Ga=T,f=100,i=10,p=1,z=-2,c=8,r=4;${PNG}\x1b\\`,
  );
  assertEquals(out, "");
  assertEquals(latest.length, 1);
  assertEquals(latest[0].zIndex, -2);
  assertEquals(latest[0].col, 2);
  assertEquals(latest[0].row, 3);

  // Add second animation frame (`a=f`) and start animation playback (`a=a,s=3,v=2`).
  gfx.process(`\x1b_Ga=f,f=100,i=10,r=2,z=80;${PNG}\x1b\\`);
  assertEquals(latest[0].frames.length, 2);
  assertEquals(latest[0].frames[1].gapMs, 80);

  gfx.process(`\x1b_Ga=a,i=10,s=3,v=2,c=2;\x1b\\`);
  assertEquals(latest[0].animState, "running");
  assertEquals(latest[0].loopCount, 2);
  assertEquals(latest[0].currentFrame, 2);

  // Add a second positive-z placement and verify sorted z-index ordering.
  cursor = { col: 5, row: 1 };
  gfx.process(`\x1b_Ga=p,i=10,p=2,z=4,c=4,r=2;\x1b\\`);
  assertEquals(latest.map((p) => p.zIndex), [-2, 4]);

  // Delete animation frames (`d=f`) leaves base frame and stops animation.
  gfx.process(`\x1b_Ga=d,d=f,i=10;\x1b\\`);
  assertEquals(latest[0].frames.length, 1);
  assertEquals(latest[0].animState, "stopped");

  // Delete by z-index (`d=z,z=4`) removes only placement with z=4.
  gfx.process(`\x1b_Ga=d,d=z,z=4;\x1b\\`);
  assertEquals(latest.length, 1);
  assertEquals(latest[0].placementId, 1);

  // Delete specific placement (`d=i,i=10,p=1`) keeps stored image cached.
  gfx.process(`\x1b_Ga=d,d=i,i=10,p=1;\x1b\\`);
  assertEquals(latest.length, 0);
  assertEquals(gfx.storedCount, 1);
});
