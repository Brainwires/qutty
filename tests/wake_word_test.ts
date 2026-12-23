import { assert, assertEquals } from "@std/assert";
import {
  buildPhoneticVariants,
  buildWakeTrainingPrompts,
  DEFAULT_WAKE_CONFIG,
  DEFAULT_WAKE_PHRASE,
  matchWakePhrase,
  sanitizeWakeConfig,
} from "../lib/voice/wake.ts";
import {
  acquireWakeSingletonLock,
  cleanupBrokenWakeLaunchAgent,
  findWhisperModelPath,
  installWakeDaemon,
  isGuiAppBundleBinary,
  isPidAlive,
  readAliveDaemonPid,
  readFreshWakeTrigger,
  readWakeConfig,
  releaseWakeSingletonLock,
  renderWakeLinuxSystemdUnit,
  renderWakeMacosPlist,
  renderWakeWindowsLauncher,
  uninstallWakeDaemon,
  WAKE_DAEMON_ARG,
  wakeAppSupportDirs,
  wakeDaemonStatus,
  writeWakeConfig,
  writeWakeTrigger,
} from "../desktop/wake-daemon.ts";
import { WHISPER_BASE_EN } from "../lib/voice/model.ts";
import { createDemoVoice } from "../lib/voice/client.ts";

Deno.test("wake phrase matcher: default Hey, Qutty + phonetic cuttie variants", () => {
  assertEquals(DEFAULT_WAKE_PHRASE, "Hey, Qutty");

  const variants = buildPhoneticVariants("Hey, Qutty");
  assert(variants.includes("hey qutty"));
  assert(variants.includes("hey cuttie"));
  assert(variants.includes("hey cutie"));
  assert(variants.includes("hey cutty"));

  for (
    const sample of ["Hey, Qutty", "hey cuttie", "Hey cutie!", "hey cutty"]
  ) {
    const res = matchWakePhrase(sample, DEFAULT_WAKE_CONFIG);
    assert(res.matched, `expected "${sample}" to match`);
    assertEquals(res.remainder, "");
  }

  const withCmd = matchWakePhrase(
    "Hey cuttie, summarize the window please",
    DEFAULT_WAKE_CONFIG,
  );
  assert(withCmd.matched);
  assertEquals(withCmd.remainder, "summarize the window please");

  const nonMatch = matchWakePhrase(
    "open a new browser tab",
    DEFAULT_WAKE_CONFIG,
  );
  assertEquals(nonMatch.matched, false);
});

Deno.test("wake phrase matcher: custom phrases, aliases, sensitivity, and training prompts", () => {
  const custom = sanitizeWakeConfig({
    enabled: true,
    phrase: "Computer",
    aliases: ["Hey Jarvis"],
    sensitivity: "strict",
  });
  const m1 = matchWakePhrase("Computer, run deno test", custom);
  assert(m1.matched);
  assertEquals(m1.remainder, "run deno test");

  const mAlias = matchWakePhrase("Hey Jarvis open containers", custom);
  assert(mAlias.matched);
  assertEquals(mAlias.remainder, "open containers");

  // Strict rejects 1-char typo; balanced allows it on >= 6-char phrases.
  assertEquals(matchWakePhrase("Computor run tests", custom).matched, false);
  const balanced = { ...custom, sensitivity: "balanced" as const };
  assert(matchWakePhrase("Computor run tests", balanced).matched);

  const prompts = buildWakeTrainingPrompts("Hey, Nova");
  assertEquals(prompts.length, 3);
  assertEquals(prompts[0], "Hey, Nova");
  assert(prompts[1].startsWith("Hey, Nova,"));
  assert(prompts[2].startsWith("Hey, Nova,"));
});

Deno.test("wake daemon: config, singleton PID lock, trigger handoff, and OS service units", async () => {
  const tmp = await Deno.makeTempDir({ prefix: "qutty-wake-test-" });
  const home = `${tmp}/home`;
  const cfgDir = `${tmp}/config`;
  await Deno.mkdir(home, { recursive: true });
  await Deno.mkdir(cfgDir, { recursive: true });

  try {
    // 1. Config persistence roundtrip
    const saved = writeWakeConfig(
      {
        enabled: true,
        phrase: "Hey, Qutty",
        aliases: ["okay cuttie"],
        sensitivity: "relaxed",
        launchAppOnWake: true,
        autoSubmitCommand: true,
      },
      cfgDir,
    );
    assertEquals(readWakeConfig(cfgDir), saved);

    // 2. Singleton PID lock guarantees one active listener across processes
    assertEquals(acquireWakeSingletonLock(cfgDir, Deno.pid), true);
    assertEquals(readAliveDaemonPid(cfgDir), Deno.pid);
    // Another process PID cannot steal the lock while Deno.pid is alive
    assertEquals(acquireWakeSingletonLock(cfgDir, Deno.pid + 99_999), false);
    releaseWakeSingletonLock(cfgDir, Deno.pid);
    assertEquals(readAliveDaemonPid(cfgDir), undefined);

    // 3. Atomic trigger handoff + expiry
    const now = Date.now();
    writeWakeTrigger(
      {
        id: "wake-1",
        triggeredAt: now,
        phrase: "Hey, Qutty",
        matchedVariant: "hey cuttie",
        transcript: "Hey cuttie, check CI",
        remainder: "check CI",
      },
      cfgDir,
    );
    const fresh = readFreshWakeTrigger(cfgDir, now + 1_000);
    assert(fresh !== null);
    assertEquals(fresh.remainder, "check CI");
    assertEquals(readFreshWakeTrigger(cfgDir, now + 60_000), null);

    // 4. OS service templates include --qutty-wake-daemon & safe crash-only restart
    const plist = renderWakeMacosPlist({
      programPath: "/usr/local/bin/qutty-wake",
      args: [WAKE_DAEMON_ARG],
      logDir: `${cfgDir}/logs`,
    });
    assert(plist.includes("dev.brainwires.qutty.wake"));
    assert(plist.includes(WAKE_DAEMON_ARG));
    assert(plist.includes("<key>KeepAlive</key>"));
    assert(plist.includes("<key>SuccessfulExit</key>"));
    assert(plist.includes("<false/>"));
    assert(plist.includes("<key>ThrottleInterval</key>"));
    assert(!/<key>KeepAlive<\/key>\s*<true\/>/.test(plist));
    assert(plist.includes("<key>RunAtLoad</key>"));

    const systemd = renderWakeLinuxSystemdUnit({
      programPath: "/usr/local/bin/qutty",
      args: [WAKE_DAEMON_ARG],
    });
    assert(systemd.includes("Restart=on-failure"));
    assert(systemd.includes(WAKE_DAEMON_ARG));

    const winCmd = renderWakeWindowsLauncher({
      programPath: "C:\\Program Files\\Qutty\\qutty.exe",
      args: [WAKE_DAEMON_ARG],
    });
    assert(winCmd.includes(WAKE_DAEMON_ARG));

    // 4b. Packaged macOS .app GUI binaries must NEVER be registered as a LaunchAgent, and any
    // legacy broken plist from beta.2 must be auto-cleaned.
    assertEquals(
      isGuiAppBundleBinary("/Applications/Qutty.app/Contents/MacOS/qutty"),
      true,
    );
    assertEquals(isGuiAppBundleBinary("/usr/local/bin/qutty-wake"), false);

    const blocked = await installWakeDaemon({
      homeDir: home,
      configDir: cfgDir,
      platform: "macos",
      programPath: "/Applications/Qutty.app/Contents/MacOS/qutty",
      skipOsActivation: true,
    });
    assertEquals(blocked.installed, false);
    assertEquals(blocked.supported, false);

    const legacyPlistPath =
      `${home}/Library/LaunchAgents/dev.brainwires.qutty.wake.plist`;
    await Deno.mkdir(`${home}/Library/LaunchAgents`, { recursive: true });
    await Deno.writeTextFile(
      legacyPlistPath,
      `<plist><dict><key>ProgramArguments</key><array><string>/Applications/Qutty.app/Contents/MacOS/qutty</string></array><key>KeepAlive</key><true/></dict></plist>`,
    );
    assertEquals(
      await cleanupBrokenWakeLaunchAgent({
        homeDir: home,
        skipOsActivation: true,
      }),
      true,
    );
    assertEquals(
      await cleanupBrokenWakeLaunchAgent({
        homeDir: home,
        skipOsActivation: true,
      }),
      false,
    );

    // 5. Install / status / uninstall across macOS, Linux, Windows
    for (const platform of ["macos", "linux", "windows"] as const) {
      const before = wakeDaemonStatus({
        homeDir: home,
        configDir: cfgDir,
        platform,
      });
      assertEquals(before.installed, false);

      const afterInstall = await installWakeDaemon({
        homeDir: home,
        configDir: cfgDir,
        platform,
        programPath: "/opt/qutty/qutty",
        skipOsActivation: true,
      });
      assertEquals(afterInstall.installed, true);
      assertEquals(afterInstall.platform, platform);

      const afterUninstall = await uninstallWakeDaemon({
        homeDir: home,
        configDir: cfgDir,
        platform,
        skipOsActivation: true,
      });
      assertEquals(afterUninstall.installed, false);
    }
  } finally {
    await Deno.remove(tmp, { recursive: true });
  }
});

Deno.test("demo voice backend supports wake-word RPCs", async () => {
  const voice = createDemoVoice();
  const s0 = await voice.wakeStatus();
  assertEquals(s0.config.phrase, DEFAULT_WAKE_PHRASE);
  assertEquals(s0.daemon.installed, false);

  const s1 = await voice.wakeSaveConfig({
    ...s0.config,
    enabled: true,
    phrase: "Computer",
  });
  assertEquals(s1.config.enabled, true);
  assertEquals(s1.config.phrase, "Computer");

  const s2 = await voice.wakeInstallDaemon();
  assertEquals(s2.daemon.installed, true);
  assertEquals(s2.daemon.running, true);

  const s3 = await voice.wakeUninstallDaemon();
  assertEquals(s3.daemon.installed, false);
});

Deno.test("wake daemon: discovers org.qutty.Qutty Whisper model paths and checks PID liveness without SIGCONT", async () => {
  const tmp = await Deno.makeTempDir({ prefix: "qutty-wake-paths-" });
  const norm = (p: string | null | undefined) => p?.replace(/\\/g, "/") ?? null;
  const tmpNorm = tmp.replace(/\\/g, "/");
  try {
    // 1. org.qutty.Qutty is prioritized first on macOS, Linux, and Windows
    assertEquals(
      norm(wakeAppSupportDirs({ os: "darwin", homeDir: tmp })[0]),
      `${tmpNorm}/Library/Application Support/org.qutty.Qutty`,
    );
    assertEquals(
      norm(
        wakeAppSupportDirs({ os: "linux", homeDir: tmp, xdgDataHome: "" })[0],
      ),
      `${tmpNorm}/.local/share/org.qutty.Qutty`,
    );
    assertEquals(
      norm(
        wakeAppSupportDirs({
          os: "windows",
          homeDir: tmp,
          appData: `${tmp}/AppData/Roaming`,
        })[0],
      ),
      `${tmpNorm}/AppData/Roaming/org.qutty.Qutty`,
    );

    // 2. findWhisperModelPath discovers models downloaded by desktop/voice.ts under org.qutty.Qutty
    const macModelDir =
      `${tmp}/Library/Application Support/org.qutty.Qutty/models`;
    const macModel = `${macModelDir}/${WHISPER_BASE_EN.file}`;
    await Deno.mkdir(macModelDir, { recursive: true });
    await Deno.writeTextFile(macModel, "whisper-stub");
    assertEquals(
      norm(findWhisperModelPath({ os: "darwin", homeDir: tmp })),
      norm(macModel),
    );

    const linuxModelDir = `${tmp}/.local/share/org.qutty.Qutty/models`;
    const linuxModel = `${linuxModelDir}/${WHISPER_BASE_EN.file}`;
    await Deno.mkdir(linuxModelDir, { recursive: true });
    await Deno.writeTextFile(linuxModel, "whisper-stub");
    assertEquals(
      norm(
        findWhisperModelPath({ os: "linux", homeDir: tmp, xdgDataHome: "" }),
      ),
      norm(linuxModel),
    );

    // 3. PID liveness check works cleanly via signal 0 / OpenProcess
    assertEquals(isPidAlive(Deno.pid), true);
    assertEquals(isPidAlive(0), false);
    assertEquals(isPidAlive(-5), false);
    assertEquals(isPidAlive(999_999_999), false);
  } finally {
    await Deno.remove(tmp, { recursive: true });
  }
});
