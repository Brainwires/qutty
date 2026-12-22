import { assertEquals, assertStringIncludes } from "@std/assert";
import {
  buildConfigMigrationPlan,
  mergeMigratedConfig,
  MIGRATION_BEGIN_MARKER,
  MIGRATION_END_MARKER,
} from "../lib/workspace/config-migrate.ts";
import {
  applyTerminalConfigMigration,
  detectTerminalConfigMigration,
} from "../desktop/config-migrate.ts";

Deno.test("config-migrate: parses tmux, Ghostty, Kitty, Alacritty, WezTerm, and iTerm2 configs", () => {
  const plan = buildConfigMigrationPlan([
    {
      source: "tmux",
      label: "tmux",
      path: "~/.tmux.conf",
      content: [
        "set -g prefix C-a",
        "bind | split-window -h",
        "bind - split-window -v",
        "bind c new-window",
        "bind z resize-pane -Z",
        "set -g @plugin 'tmux-plugins/tpm'",
      ].join("\n"),
    },
    {
      source: "ghostty",
      label: "Ghostty",
      path: "~/.config/ghostty/config",
      content: [
        "font-family = JetBrains Mono",
        "font-size = 15",
        "theme = tokyo-night",
        "background-opacity = 0.92",
        "copy-on-select = clipboard",
      ].join("\n"),
    },
    {
      source: "kitty",
      label: "Kitty",
      path: "~/.config/kitty/kitty.conf",
      content: "background_blur 20\nmouse_hide_wait 2.0\n",
    },
    {
      source: "alacritty",
      label: "Alacritty",
      path: "~/.config/alacritty/alacritty.toml",
      content: "[selection]\nsave_to_clipboard = true\n",
    },
    {
      source: "wezterm",
      label: "WezTerm",
      path: "~/.wezterm.lua",
      content: `config.color_scheme = "Tokyo Night"\nconfig.keys = { }\n`,
    },
    {
      source: "iterm2",
      label: "iTerm2",
      path: "~/Library/Preferences/com.googlecode.iterm2.plist",
      content: `<plist><dict>
        <key>Normal Font</key><string>Menlo-Regular 14</string>
        <key>Transparency</key><real>0.1</real>
        <key>Blur</key><true/>
      </dict></plist>`,
    },
  ]);

  assertEquals(plan.sources.length, 6);
  assertEquals(plan.validationWarnings.length, 0);
  assertStringIncludes(
    plan.quttyConfigBlock,
    "keybind = ctrl+a>|=new_split:right",
  );
  assertStringIncludes(
    plan.quttyConfigBlock,
    "keybind = ctrl+a>-=new_split:down",
  );
  assertStringIncludes(plan.quttyConfigBlock, "keybind = ctrl+a>c=new_tab");
  assertStringIncludes(plan.quttyConfigBlock, "theme = tokyo-night");
  assertStringIncludes(plan.quttyConfigBlock, "background-blur = true");
  assertEquals(plan.unmapped.length >= 2, true);
  assertStringIncludes(plan.agentPrompt, "~/.config/qutty/config");
});

Deno.test("config-migrate: mergeMigratedConfig is idempotent and desktop apply creates backup", async () => {
  const tmpHome = await Deno.makeTempDir({ prefix: "qutty-migrate-test-" });
  try {
    await Deno.writeTextFile(
      `${tmpHome}/.tmux.conf`,
      "set -g prefix C-a\nbind c new-window\n",
    );
    await Deno.mkdir(`${tmpHome}/.config/ghostty`, { recursive: true });
    await Deno.writeTextFile(
      `${tmpHome}/.config/ghostty/config`,
      "font-size = 16\ntheme = dracula\n",
    );

    const detected = await detectTerminalConfigMigration({ homeDir: tmpHome });
    assertEquals(detected.sources.length, 2);

    const targetConfig = `${tmpHome}/.config/qutty/config`;
    await Deno.mkdir(`${tmpHome}/.config/qutty`, { recursive: true });
    await Deno.writeTextFile(
      targetConfig,
      "# My custom header\nbar-position = bottom\n",
    );

    const applied = await applyTerminalConfigMigration({
      homeDir: tmpHome,
      configPath: targetConfig,
    });
    assertEquals(applied.ok, true);
    assertEquals(applied.backupPath, `${targetConfig}.bak`);

    const written = await Deno.readTextFile(targetConfig);
    assertStringIncludes(written, "# My custom header");
    assertStringIncludes(written, "bar-position = bottom");
    assertStringIncludes(written, MIGRATION_BEGIN_MARKER);
    assertStringIncludes(written, MIGRATION_END_MARKER);
    assertStringIncludes(written, "theme = dracula");

    // Merging a second time replaces the managed block instead of duplicating it.
    const mergedAgain = mergeMigratedConfig(written, detected);
    assertEquals(
      mergedAgain.split(MIGRATION_BEGIN_MARKER).length - 1,
      1,
    );
  } finally {
    await Deno.remove(tmpHome, { recursive: true });
  }
});
