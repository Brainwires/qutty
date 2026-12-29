import { assert, assertEquals } from "@std/assert";
import {
  buildPhoneticVariants,
  buildTargetWakeVariants,
  buildWakeTrainingPrompts,
  DEFAULT_WAKE_CONFIG,
  DEFAULT_WAKE_PHRASE,
  matchSwarmWakePhrase,
  matchWakePhrase,
  sanitizeWakeConfig,
  sanitizeWakeWordConfig,
  type WakeTarget,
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

const SWARM_TARGETS: readonly WakeTarget[] = [
  {
    targetId: "ceo",
    name: "Elena",
    roleTitle: "CEO",
    aliases: ["alina"],
    phrases: ["Chief Executive"],
  },
  {
    targetId: "cto",
    name: "Marcus",
    roleTitle: "CTO",
  },
  {
    targetId: "pm",
    name: "Priya",
    roleTitle: "VP of Product & Strategic Operations Worldwide",
  },
];

Deno.test("swarm wake matcher: multi-companion addressing, role titles, aliases, and fallback", () => {
  const cfg = sanitizeWakeConfig({
    ...DEFAULT_WAKE_CONFIG,
    enabled: true,
    swarmTargets: [...SWARM_TARGETS],
  });

  // buildTargetWakeVariants generates conversational prefixes, roleTitle prefixes, aliases, phrases, and bare name.
  const elenaVariants = buildTargetWakeVariants(SWARM_TARGETS[0]);
  for (
    const expected of [
      "hey elena",
      "ok elena",
      "okay elena",
      "hi elena",
      "yo elena",
      "ay elena",
      "elena",
      "hey alina",
      "alina",
      "hey ceo",
      "okay ceo",
      "chief executive",
    ]
  ) {
    assert(
      elenaVariants.includes(expected),
      `expected variant "${expected}" in ${JSON.stringify(elenaVariants)}`,
    );
  }
  // Over-long roleTitle (>24 chars) is not expanded into conversational wake variants.
  const priyaVariants = buildTargetWakeVariants(SWARM_TARGETS[2]);
  assert(!priyaVariants.some((v) => v.includes("worldwide")));

  // Multi-companion prefixed addressing
  const mElena = matchSwarmWakePhrase("Hey Elena, check CI", cfg);
  assert(mElena.matched);
  assertEquals(mElena.targetId, "ceo");
  assertEquals(mElena.targetName, "Elena");
  assertEquals(mElena.remainder, "check CI");

  const mMarcus = matchSwarmWakePhrase("Okay Marcus, review PR 295", cfg);
  assert(mMarcus.matched);
  assertEquals(mMarcus.targetId, "cto");
  assertEquals(mMarcus.targetName, "Marcus");
  assertEquals(mMarcus.remainder, "review PR 295");

  // Direct start-of-utterance bare name addressing vs mid-sentence non-match
  const mPriya = matchSwarmWakePhrase("Priya, update the roadmap", cfg);
  assert(mPriya.matched);
  assertEquals(mPriya.targetId, "pm");
  assertEquals(mPriya.targetName, "Priya");
  assertEquals(mPriya.remainder, "update the roadmap");

  const mCasual = matchSwarmWakePhrase("I talked to Priya yesterday", cfg);
  assertEquals(mCasual.matched, false);
  // Prepositions before names ("to", "by", "on", "is") must never fuzzy-match short prefixes ("yo", "ay", "ok", "hi")
  for (
    const casual of [
      "Send the update to Elena",
      "Written by Marcus yesterday",
      "Check on Elena later",
      "Is Priya online right now?",
    ]
  ) {
    assertEquals(
      matchSwarmWakePhrase(casual, cfg).matched,
      false,
      `unexpected false positive for "${casual}"`,
    );
  }
  // Short role titles like CTO (3 chars) must not fuzzy-match other 3-char roles like CEO
  assertEquals(
    matchSwarmWakePhrase("Hey CEO, status?", DEFAULT_WAKE_CONFIG, [
      { targetId: "cto", name: "Marcus", roleTitle: "CTO" },
    ]).matched,
    false,
  );

  // Bare fuzzy match allowed for >=6-char name with trailing command under balanced, rejected under strict
  const mBareFuzzy = matchSwarmWakePhrase(
    "Markus, check the auth diff",
    cfg,
  );
  assert(mBareFuzzy.matched);
  assertEquals(mBareFuzzy.targetId, "cto");
  assertEquals(mBareFuzzy.remainder, "check the auth diff");

  const mBareStrict = matchSwarmWakePhrase(
    "Markus, check the auth diff",
    { ...cfg, sensitivity: "strict" },
  );
  assertEquals(mBareStrict.matched, false);

  // Role-title addressing
  const mRole = matchSwarmWakePhrase("Hey CTO, how is the build?", cfg);
  assert(mRole.matched);
  assertEquals(mRole.targetId, "cto");
  assertEquals(mRole.targetName, "Marcus");
  assertEquals(mRole.remainder, "how is the build?");

  // Phonetic alias matching
  const mAlias = matchSwarmWakePhrase(
    "Hey Alina, what's the release status?",
    cfg,
  );
  assert(mAlias.matched);
  assertEquals(mAlias.targetId, "ceo");
  assertEquals(mAlias.targetName, "Elena");
  assertEquals(mAlias.remainder, "what's the release status?");

  // Explicit target phrase
  const mPhrase = matchSwarmWakePhrase(
    "Chief Executive: send the board update",
    cfg,
  );
  assert(mPhrase.matched);
  assertEquals(mPhrase.targetId, "ceo");
  assertEquals(mPhrase.remainder, "send the board update");

  // Longer variant beats shorter partial hit
  const longerMatch = matchSwarmWakePhrase(
    "Hey Elena Vance, check CI",
    DEFAULT_WAKE_CONFIG,
    [
      { targetId: "short", name: "Elena" },
      { targetId: "full", name: "Elena Vance" },
    ],
  );
  assert(longerMatch.matched);
  assertEquals(longerMatch.targetId, "full");
  assertEquals(longerMatch.remainder, "check CI");

  // Fallback to default "Hey, Qutty" when no swarm companion matches
  const mDefault = matchSwarmWakePhrase(
    "Hey, Qutty, summarize the window",
    cfg,
  );
  assert(mDefault.matched);
  assertEquals(mDefault.targetId, undefined);
  assertEquals(mDefault.targetName, undefined);
  assertEquals(mDefault.remainder, "summarize the window");

  // When no swarm targets are configured, identical to matchWakePhrase
  const singleSample = "Hey cuttie, open a new terminal";
  assertEquals(
    matchSwarmWakePhrase(singleSample, DEFAULT_WAKE_CONFIG),
    matchWakePhrase(singleSample, DEFAULT_WAKE_CONFIG),
  );
});

Deno.test("swarm wake config sanitization, 32-target cap, and trigger event round-trip", async () => {
  assertEquals(sanitizeWakeWordConfig, sanitizeWakeConfig);

  // Backwards-compatible default without swarmTargets
  const base = sanitizeWakeConfig({ enabled: true, phrase: "Hey, Qutty" });
  assertEquals("swarmTargets" in base, false);

  // Clean round-trip with valid + invalid + duplicate entries, capped at 32
  const manyTargets = Array.from({ length: 40 }, (_, i) => ({
    targetId: `agent-${i}`,
    name: `Agent ${i}`,
    roleTitle: i === 0 ? "CTO" : undefined,
    aliases: i === 0 ? ["  chief  ", ""] : undefined,
    phrases: i === 0 ? ["Yo Chief"] : undefined,
  }));
  const sanitized = sanitizeWakeWordConfig({
    enabled: true,
    phrase: "Hey, Qutty",
    swarmTargets: [
      null,
      { targetId: "", name: "EmptyId" },
      { targetId: "no-name", name: "   " },
      ...manyTargets,
      { targetId: "agent-0", name: "Duplicate" },
    ],
  });
  assert(sanitized.swarmTargets !== undefined);
  assertEquals(sanitized.swarmTargets.length, 32);
  assertEquals(sanitized.swarmTargets[0], {
    targetId: "agent-0",
    name: "Agent 0",
    roleTitle: "CTO",
    phrases: ["Yo Chief"],
    aliases: ["chief"],
  });
  // JSON round-trip preserves structure identically
  assertEquals(
    sanitizeWakeConfig(JSON.parse(JSON.stringify(sanitized))),
    sanitized,
  );

  // WakeTriggerEvent persists targetId and targetName through wake-trigger.json
  const tmp = await Deno.makeTempDir({ prefix: "qutty-swarm-trigger-" });
  try {
    const now = Date.now();
    writeWakeTrigger(
      {
        id: "wake-swarm-1",
        triggeredAt: now,
        phrase: "Hey, Qutty",
        matchedVariant: "hey elena",
        transcript: "Hey Elena, check CI",
        remainder: "check CI",
        targetId: "ceo",
        targetName: "Elena",
      },
      tmp,
    );
    const ev = readFreshWakeTrigger(tmp, now + 500);
    assert(ev !== null);
    assertEquals(ev.targetId, "ceo");
    assertEquals(ev.targetName, "Elena");
    assertEquals(ev.remainder, "check CI");
  } finally {
    await Deno.remove(tmp, { recursive: true });
  }
});
