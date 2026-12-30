// Unit tests for:
// - Feature #3: Automatic Keep-Awake While Agents Work
//   (`lib/power/keep-awake.ts` & `desktop/keep-awake.ts`)
// - Feature #7: Screen-Recording Privacy Mode + Remote Device Permission Tiers
//   (`lib/privacy/stream-privacy.ts` & `lib/remote/device-permissions.ts`)
//
// Run: deno test -A tests/keep_awake_privacy_remote_test.ts

import {
  assertEquals,
  assertMatch,
  assertNotEquals,
  assertStringIncludes,
} from "@std/assert";
import {
  keepAwakeCommandForPlatform,
  type KeepAwakeReason,
  type KeepAwakeReasonKind,
  type KeepAwakeStatus,
  KeepAwakeTracker,
  type KeepAwakeTrackerOptions,
} from "../lib/power/keep-awake.ts";
import {
  KeepAwakeController,
  type KeepAwakeControllerOptions,
  type KeepAwakeProcess,
  type KeepAwakeSpawner,
} from "../desktop/keep-awake.ts";
import {
  anonymizeEmail,
  anonymizeHostname,
  DEFAULT_STREAM_PRIVACY,
  redactForStream,
  sanitizeStreamPrivacy,
  type StreamPrivacyConfig,
} from "../lib/privacy/stream-privacy.ts";
import {
  canRemoteDevicePerform,
  DEFAULT_REMOTE_ACCESS_POLICY,
  type PairedRemoteDevice,
  registerRemoteDevice,
  type RegisterRemoteDeviceInput,
  type RemoteAccessPolicy,
  type RemoteDeviceAction,
  type RemoteDeviceTier,
  resetAllRemoteAccess,
  revokeRemoteDevice,
  sanitizeRemoteAccessPolicy,
  setRemoteDeviceTier,
} from "../lib/remote/device-permissions.ts";

// =============================================================================
// 1. KeepAwakeTracker & keepAwakeCommandForPlatform
// =============================================================================

Deno.test("KeepAwakeTracker: reference-counted acquire/release, disable, and clear", () => {
  let clock = 1_000;
  const opts: KeepAwakeTrackerOptions = { enabled: true, now: () => clock };
  const tracker = new KeepAwakeTracker(opts);
  const events: boolean[] = [];
  const unsubscribe = tracker.onChange((active) => events.push(active));

  assertEquals(tracker.isActive(), false);
  const kind: KeepAwakeReasonKind = "agent";
  const disposeFirst = tracker.acquire({
    id: "agent-1",
    kind,
    label: "Claude coding task",
  });
  assertEquals(tracker.isActive(), true);

  clock = 2_000;
  tracker.acquire({
    id: "swarm-1",
    kind: "swarm",
    label: "Parallel review swarm",
  });
  assertEquals(tracker.isActive(), true);

  // Re-acquiring same ID increments reference count.
  const disposeNested = tracker.acquire({
    id: "agent-1",
    kind: "agent",
    label: "Claude coding task",
  });
  assertEquals(tracker.status("darwin", true).reasons.length, 2);

  // Releasing one nested ref keeps agent-1 alive.
  disposeNested();
  // Calling disposer twice is a safe no-op.
  disposeNested();
  assertEquals(tracker.status("darwin", true).reasons.length, 2);
  assertEquals(tracker.isActive(), true);

  // Releasing the original ref removes agent-1, but swarm-1 keeps active true.
  disposeFirst();
  assertEquals(tracker.status("darwin", true).reasons.length, 1);
  assertEquals(tracker.isActive(), true);

  // Disabling immediately flips active to false while preserving tracked reasons.
  tracker.setEnabled(false);
  assertEquals(tracker.isActive(), false);
  const disabledSnap: KeepAwakeStatus = tracker.status("darwin", true);
  assertEquals(disabledSnap.enabled, false);
  assertEquals(disabledSnap.active, false);
  assertEquals(disabledSnap.reasons.length, 1);

  // Re-enabling immediately restores active while swarm-1 is still running.
  tracker.setEnabled(true);
  assertEquals(tracker.isActive(), true);

  // Releasing the final reason drops active to false immediately.
  tracker.release("swarm-1");
  assertEquals(tracker.isActive(), false);
  assertEquals(tracker.status("darwin", true).reasons, []);

  // Releasing an unknown ID is a no-op and does not fire listeners.
  const beforeNoop = events.length;
  tracker.release("missing-id");
  assertEquals(events.length, beforeNoop);

  // clear() releases all reasons at once.
  const manualReason: KeepAwakeReason = {
    id: "manual-1",
    kind: "manual",
    label: "Keep awake manually",
    startedAt: 5_000,
  };
  tracker.acquire(manualReason);
  tracker.acquire({ id: "wf-1", kind: "workflow", label: "Nightly build" });
  assertEquals(tracker.isActive(), true);
  tracker.clear();
  assertEquals(tracker.isActive(), false);
  assertEquals(tracker.status("darwin", true).reasons, []);

  // Unsupported platform reports active=false in status().
  tracker.acquire(manualReason);
  assertEquals(tracker.status("freebsd", false).active, false);
  assertEquals(tracker.status("freebsd", false).supported, false);

  unsubscribe();
  const countAfterUnsub = events.length;
  tracker.clear();
  assertEquals(events.length, countAfterUnsub);
});

Deno.test("keepAwakeCommandForPlatform: exact OS inhibitor commands", () => {
  assertEquals(keepAwakeCommandForPlatform("darwin", 4242), [
    "caffeinate",
    "-i",
    "-w",
    "4242",
  ]);
  assertEquals(keepAwakeCommandForPlatform("linux", 4242), [
    "systemd-inhibit",
    "--what=idle",
    "--who=Qutty",
    "--why=AI agents working",
    "sleep",
    "infinity",
  ]);

  const winCmd = keepAwakeCommandForPlatform("windows", 4242);
  assertNotEquals(winCmd, null);
  assertEquals(winCmd![0], "powershell.exe");
  const script = winCmd!.at(-1)!;
  assertStringIncludes(script, "SetThreadExecutionState");
  assertStringIncludes(script, "ES_CONTINUOUS");
  assertStringIncludes(script, "ES_SYSTEM_REQUIRED");
  assertStringIncludes(script, "4242");

  assertEquals(keepAwakeCommandForPlatform("freebsd", 4242), null);
});

// =============================================================================
// 2. KeepAwakeController (mock spawner lifecycle)
// =============================================================================

interface MockProcRecord {
  cmd: readonly string[];
  killed: number;
  lastSignal?: Deno.Signal;
  resolveExit: () => void;
}

function createMockSpawner() {
  const spawned: MockProcRecord[] = [];
  const spawn: KeepAwakeSpawner = (cmd): KeepAwakeProcess => {
    let resolveExit!: () => void;
    const status = new Promise<void>((resolve) => {
      resolveExit = resolve;
    });
    const rec: MockProcRecord = {
      cmd: [...cmd],
      killed: 0,
      resolveExit,
    };
    spawned.push(rec);
    return {
      status,
      kill(signal?: Deno.Signal) {
        rec.killed += 1;
        rec.lastSignal = signal;
        rec.resolveExit();
      },
    };
  };
  return { spawned, spawn };
}

Deno.test("KeepAwakeController: spawns once, kills on zero, handles disable and dispose", () => {
  const mock = createMockSpawner();
  const snapshots: KeepAwakeStatus[] = [];
  const opts: KeepAwakeControllerOptions = {
    os: "darwin",
    pid: 9876,
    now: () => 10_000,
    spawn: mock.spawn,
  };
  const ctrl = new KeepAwakeController(opts);
  const unsub = ctrl.onChange((s) => snapshots.push(s));

  assertEquals(ctrl.isActive(), false);
  assertEquals(mock.spawned.length, 0);

  // Acquiring first job spawns inhibitor exactly once.
  const releaseA = ctrl.acquire({
    id: "agent-a",
    kind: "agent",
    label: "Agent A",
  });
  assertEquals(mock.spawned.length, 1);
  assertEquals(mock.spawned[0].cmd, ["caffeinate", "-i", "-w", "9876"]);
  assertEquals(ctrl.isActive(), true);
  assertEquals(ctrl.status().active, true);

  // Acquiring second job does NOT spawn a duplicate inhibitor.
  ctrl.acquire({ id: "agent-b", kind: "swarm", label: "Swarm B" });
  assertEquals(mock.spawned.length, 1);
  assertEquals(mock.spawned[0].killed, 0);

  // Releasing first job keeps inhibitor alive while second job remains.
  releaseA();
  assertEquals(mock.spawned.length, 1);
  assertEquals(mock.spawned[0].killed, 0);
  assertEquals(ctrl.isActive(), true);

  // Releasing final job kills inhibitor cleanly.
  ctrl.release("agent-b");
  assertEquals(mock.spawned[0].killed, 1);
  assertEquals(ctrl.isActive(), false);

  // Acquiring again spawns a fresh inhibitor; disabling kills it immediately.
  ctrl.acquire({ id: "wf-1", kind: "workflow", label: "Workflow" });
  assertEquals(mock.spawned.length, 2);
  assertEquals(ctrl.isActive(), true);

  ctrl.setEnabled(false);
  assertEquals(mock.spawned[1].killed, 1);
  assertEquals(ctrl.isActive(), false);

  // Re-enabling restarts inhibitor while wf-1 is still held.
  ctrl.setEnabled(true);
  assertEquals(mock.spawned.length, 3);
  assertEquals(ctrl.isActive(), true);

  // dispose() kills inhibitor and prevents any future spawns.
  ctrl.dispose();
  assertEquals(mock.spawned[2].killed, 1);
  assertEquals(ctrl.isActive(), false);

  ctrl.acquire({ id: "after-dispose", kind: "agent", label: "Ignored" });
  assertEquals(mock.spawned.length, 3);
  assertEquals(snapshots.length > 0, true);
  unsub();
});

Deno.test("KeepAwakeController: missing OS binary fails gracefully without crashing", () => {
  const errors: unknown[] = [];
  const ctrl = new KeepAwakeController({
    os: "linux",
    pid: 1234,
    spawn: () => {
      throw new Deno.errors.NotFound("systemd-inhibit not found");
    },
    onError: (err) => errors.push(err),
  });

  ctrl.acquire({ id: "agent-1", kind: "agent", label: "Working" });
  assertEquals(errors.length, 1);
  assertEquals(ctrl.isActive(), false);
  assertEquals(ctrl.status().active, false);
  assertEquals(ctrl.status().reasons.length, 1);
  ctrl.clear();
  ctrl.dispose();
});

Deno.test("KeepAwakeController: unsupported OS never spawns and unexpected exit updates active state", async () => {
  const unsupportedMock = createMockSpawner();
  const unsupported = new KeepAwakeController({
    os: "freebsd",
    pid: 100,
    spawn: unsupportedMock.spawn,
  });
  unsupported.acquire({ id: "a1", kind: "agent", label: "Work" });
  assertEquals(unsupportedMock.spawned.length, 0);
  assertEquals(unsupported.isActive(), false);
  assertEquals(unsupported.status().supported, false);
  unsupported.dispose();

  const mock = createMockSpawner();
  const ctrl = new KeepAwakeController({
    os: "linux",
    pid: 555,
    spawn: mock.spawn,
  });
  ctrl.acquire({ id: "a1", kind: "agent", label: "Work" });
  assertEquals(mock.spawned.length, 1);
  assertEquals(ctrl.isActive(), true);
  // Simulate OS inhibitor exiting unexpectedly.
  mock.spawned[0].resolveExit();
  await Promise.resolve();
  assertEquals(ctrl.isActive(), false);
  ctrl.dispose();
});

// =============================================================================
// 3. Stream Privacy Mode (`lib/privacy/stream-privacy.ts`)
// =============================================================================

Deno.test("stream-privacy: sanitizer, deterministic pseudonymizers, and disabled passthrough", () => {
  assertEquals(sanitizeStreamPrivacy(null), DEFAULT_STREAM_PRIVACY);
  assertEquals(
    sanitizeStreamPrivacy({ enabled: true, maskPaths: false, maskEmails: 123 }),
    {
      enabled: true,
      maskEmails: true,
      maskHostnames: true,
      maskTokens: true,
      maskPaths: false,
    },
  );

  // Deterministic pseudonymization (case-insensitive normalization).
  const emailA = anonymizeEmail("alice@company.com");
  const emailB = anonymizeEmail("Alice@Company.COM");
  const emailC = anonymizeEmail("bob@company.com");
  assertMatch(emailA, /^user-[0-9a-f]{4}@masked$/);
  assertEquals(emailA, emailB);
  assertNotEquals(emailA, emailC);

  const hostA = anonymizeHostname("prod-db-01.internal.corp");
  const hostB = anonymizeHostname("PROD-DB-01.INTERNAL.CORP");
  const hostC = anonymizeHostname("10.42.0.19");
  assertMatch(hostA, /^host-[0-9a-f]{4}\.local$/);
  assertEquals(hostA, hostB);
  assertNotEquals(hostA, hostC);

  // Disabled config returns text completely untouched.
  const sensitive =
    "User alice@company.com ran ssh deploy@10.42.0.19 from /Users/nightness/app with Bearer superSecretBearerToken12345 and sk-ant-api03-abcdefghijklmnopqrstuv";
  assertEquals(redactForStream(sensitive, DEFAULT_STREAM_PRIVACY), sensitive);
});

Deno.test("stream-privacy: redacts emails, IPs/SSH hosts, API/Bearer tokens, and home paths deterministically", () => {
  const cfg: StreamPrivacyConfig = {
    enabled: true,
    maskEmails: true,
    maskHostnames: true,
    maskTokens: true,
    maskPaths: true,
  };

  const fakeOpenAi = ["sk", "proj", "abcdefghijklmnopqrstuvwxyz123456"].join(
    "-",
  );
  const fakeGh = ["ghp", "1234567890abcdefghijklmnopqrstuvwx"].join("_");
  const fakeSlack = ["xoxb", "123456789012", "123456789012", "AbCdEfGhIjKlMnOp"]
    .join("-");
  const sample = [
    "Author: alice@example.com <alice@example.com>",
    "SSH: ssh -i /Users/nightness/.ssh/id_ed25519 deploy@prod-web-01.corp.internal",
    "Linux path: /home/jdoe/projects/secret",
    "Direct IP: curl http://192.168.10.42:8080/health",
    "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signature123456",
    "Alt bearer: Bearer my_custom_opaque_token_987654",
    `OpenAI: ${fakeOpenAi}`,
    `GitHub: ${fakeGh}`,
    `Slack: ${fakeSlack}`,
  ].join("\n");

  const redacted = redactForStream(sample, cfg);

  // None of the sensitive raw values survive.
  for (
    const leaked of [
      "alice@example.com",
      "nightness",
      "jdoe",
      "prod-web-01.corp.internal",
      "192.168.10.42",
      "eyJhbGciOiJIUzI1NiJ9",
      "my_custom_opaque_token_987654",
      fakeOpenAi,
      fakeGh,
      fakeSlack,
    ]
  ) {
    assertEquals(
      redacted.includes(leaked),
      false,
      `Expected sensitive value to be redacted: ${leaked}`,
    );
  }

  // Expected deterministic replacements are present.
  assertStringIncludes(redacted, anonymizeEmail("alice@example.com"));
  assertStringIncludes(
    redacted,
    `deploy@${anonymizeHostname("prod-web-01.corp.internal")}`,
  );
  assertStringIncludes(redacted, anonymizeHostname("192.168.10.42"));
  assertStringIncludes(redacted, "Bearer [REDACTED]");
  assertMatch(redacted, /\/Users\/user-[0-9a-f]{4}\/\.ssh\/id_ed25519/);
  assertMatch(redacted, /\/home\/user-[0-9a-f]{4}\/projects\/secret/);

  // Deterministic across calls and idempotent on re-redaction.
  assertEquals(redactForStream(sample, cfg), redacted);
  assertEquals(redactForStream(redacted, cfg), redacted);

  // Per-category toggles operate independently.
  const mixed =
    "alice@example.com 10.0.0.5 /Users/nightness/dev sk-proj-abcdefghijklmnopqrstuvwxyz123456";
  const emailsOnly = redactForStream(mixed, {
    enabled: true,
    maskEmails: true,
    maskHostnames: false,
    maskTokens: false,
    maskPaths: false,
  });
  assertEquals(emailsOnly.includes("alice@example.com"), false);
  assertStringIncludes(emailsOnly, "10.0.0.5");
  assertStringIncludes(emailsOnly, "/Users/nightness/dev");
  assertStringIncludes(emailsOnly, "sk-proj-abcdefghijklmnopqrstuvwxyz123456");

  const hostsOnly = redactForStream(mixed, {
    enabled: true,
    maskEmails: false,
    maskHostnames: true,
    maskTokens: false,
    maskPaths: false,
  });
  assertStringIncludes(hostsOnly, "alice@example.com");
  assertEquals(hostsOnly.includes("10.0.0.5"), false);
});

// =============================================================================
// 4. Remote Device Permission Tiers (`lib/remote/device-permissions.ts`)
// =============================================================================

Deno.test("device-permissions: full vs limited tiers, revocation, sanitizer, and kill-switch reset", () => {
  const initial: RemoteAccessPolicy = sanitizeRemoteAccessPolicy(null);
  assertEquals(initial, DEFAULT_REMOTE_ACCESS_POLICY);

  // Sanitizer fails closed to "limited" for invalid tiers and deduplicates IDs.
  const sanitized = sanitizeRemoteAccessPolicy({
    accessEpoch: 2,
    lastResetAt: 500,
    devices: [
      {
        id: "dev-1",
        name: "Work Phone",
        platform: "ios",
        tier: "admin-root", // invalid -> must fail closed to "limited"
        pairedAt: 100,
        lastSeenAt: 200,
      },
      {
        id: "dev-1",
        name: "Duplicate",
        platform: "ios",
        tier: "full",
        pairedAt: 300,
        lastSeenAt: 400,
      },
      { id: "   ", name: "Bad", platform: "android", tier: "full" },
    ],
  });
  assertEquals(sanitized.accessEpoch, 2);
  assertEquals(sanitized.lastResetAt, 500);
  assertEquals(sanitized.devices.length, 1);
  assertEquals(sanitized.devices[0].tier, "limited");

  // Register full-access and limited-access devices.
  const fullInput: RegisterRemoteDeviceInput = {
    id: "ipad-pro",
    name: "iPad Pro",
    platform: "ios",
    tier: "full",
  };
  let policy = registerRemoteDevice(initial, fullInput, 1_000);
  policy = registerRemoteDevice(
    policy,
    {
      id: "watch-viewer",
      name: "Shared Tablet",
      platform: "android",
    },
    2_000,
  );

  const fullDev: PairedRemoteDevice = policy.devices.find((d) =>
    d.id === "ipad-pro"
  )!;
  const limitedDev: PairedRemoteDevice = policy.devices.find((d) =>
    d.id === "watch-viewer"
  )!;
  assertEquals(fullDev.tier, "full");
  assertEquals(limitedDev.tier, "limited");

  const allActions: RemoteDeviceAction[] = [
    "view",
    "chat",
    "approve-tool",
    "run-command",
    "update-app",
  ];

  // Full tier permits all actions.
  for (const action of allActions) {
    assertEquals(canRemoteDevicePerform(fullDev, action), true);
  }

  // Limited tier allows ONLY view & chat; strictly denies privileged actions.
  assertEquals(canRemoteDevicePerform(limitedDev, "view"), true);
  assertEquals(canRemoteDevicePerform(limitedDev, "chat"), true);
  assertEquals(canRemoteDevicePerform(limitedDev, "approve-tool"), false);
  assertEquals(canRemoteDevicePerform(limitedDev, "run-command"), false);
  assertEquals(canRemoteDevicePerform(limitedDev, "update-app"), false);

  // Downgrading tier from full -> limited immediately blocks approve-tool / run-command.
  const nextTier: RemoteDeviceTier = "limited";
  const downgraded = setRemoteDeviceTier(policy, "ipad-pro", nextTier);
  const downgradedDev = downgraded.devices.find((d) => d.id === "ipad-pro")!;
  assertEquals(canRemoteDevicePerform(downgradedDev, "approve-tool"), false);
  assertEquals(canRemoteDevicePerform(downgradedDev, "run-command"), false);
  assertEquals(canRemoteDevicePerform(downgradedDev, "view"), true);
  // Original policy was not mutated.
  assertEquals(fullDev.tier, "full");

  // Revoking a device denies ALL actions including view & chat.
  const revokedPolicy = revokeRemoteDevice(policy, "ipad-pro");
  const revokedDev = revokedPolicy.devices.find((d) => d.id === "ipad-pro")!;
  assertEquals(revokedDev.revoked, true);
  for (const action of allActions) {
    assertEquals(canRemoteDevicePerform(revokedDev, action), false);
  }
  assertEquals(canRemoteDevicePerform(null, "view"), false);

  // Instant kill-switch increments accessEpoch, clears all paired devices, records lastResetAt.
  const afterReset = resetAllRemoteAccess(policy, 9_999);
  assertEquals(afterReset.accessEpoch, policy.accessEpoch + 1);
  assertEquals(afterReset.devices, []);
  assertEquals(afterReset.lastResetAt, 9_999);
  // Calling kill-switch again increments accessEpoch monotonically.
  const afterSecondReset = resetAllRemoteAccess(afterReset, 12_345);
  assertEquals(afterSecondReset.accessEpoch, policy.accessEpoch + 2);
  assertEquals(afterSecondReset.lastResetAt, 12_345);
});
