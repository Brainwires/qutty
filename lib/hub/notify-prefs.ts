// Per-agent notification preferences: delivery choice (system notification, in-app toast, both,
// or off) and synthesized sound alerts for "done" and "needs you" per agent.
// Pure and client-safe.

export type NotifyDelivery = "system" | "toast" | "both" | "off";

export type NotifySound = "none" | "chime" | "ping" | "soft" | "bell";

export const NOTIFY_DELIVERIES: readonly {
  id: NotifyDelivery;
  label: string;
}[] = [
  { id: "system", label: "System notification" },
  { id: "toast", label: "In-app toast" },
  { id: "both", label: "System + in-app toast" },
  { id: "off", label: "Off" },
];

export const NOTIFY_SOUNDS: readonly { id: NotifySound; label: string }[] = [
  { id: "none", label: "None" },
  { id: "chime", label: "Chime" },
  { id: "ping", label: "Ping" },
  { id: "soft", label: "Soft" },
  { id: "bell", label: "Bell" },
];

/** Known agent keys offered for per-agent sound customization in Settings. */
export const NOTIFY_AGENTS: readonly { id: string; label: string }[] = [
  { id: "claude", label: "Claude Code" },
  { id: "codex", label: "Codex" },
  { id: "agy", label: "Antigravity" },
  { id: "opencode", label: "OpenCode" },
  { id: "hermes", label: "Hermes" },
];

export interface AgentSoundProfile {
  done: NotifySound;
  needsYou: NotifySound;
}

export interface AgentNotifyPrefs {
  delivery: NotifyDelivery;
  defaultDone: NotifySound;
  defaultNeedsYou: NotifySound;
  perAgent: Record<string, AgentSoundProfile>;
}

export const DEFAULT_AGENT_NOTIFY_PREFS: AgentNotifyPrefs = {
  delivery: "system",
  defaultDone: "none",
  defaultNeedsYou: "none",
  perAgent: {},
};

const DELIVERY_SET = new Set<string>(NOTIFY_DELIVERIES.map((d) => d.id));
const SOUND_SET = new Set<string>(NOTIFY_SOUNDS.map((s) => s.id));
const AGENT_KEY_RE = /^[a-z0-9_-]{1,32}$/;

function isDelivery(v: unknown): v is NotifyDelivery {
  return typeof v === "string" && DELIVERY_SET.has(v);
}

function isSound(v: unknown): v is NotifySound {
  return typeof v === "string" && SOUND_SET.has(v);
}

/** Normalize an agent label/id (e.g. "Claude Code", "codex") into its override key. */
export function normalizeNotifyAgentKey(agent: string): string {
  const lower = agent.trim().toLowerCase();
  if (lower.includes("claude")) return "claude";
  if (lower.includes("codex")) return "codex";
  if (lower.includes("antigravity") || lower === "agy") return "agy";
  if (lower.includes("opencode")) return "opencode";
  if (lower.includes("hermes")) return "hermes";
  return lower.replace(/[^a-z0-9_-]+/g, "").slice(0, 32);
}

/** Sanitize untrusted/stored preferences onto `base`. */
export function sanitizeAgentNotifyPrefs(
  raw: unknown,
  base: AgentNotifyPrefs = DEFAULT_AGENT_NOTIFY_PREFS,
): AgentNotifyPrefs {
  const out: AgentNotifyPrefs = {
    delivery: base.delivery,
    defaultDone: base.defaultDone,
    defaultNeedsYou: base.defaultNeedsYou,
    perAgent: { ...base.perAgent },
  };
  if (!raw || typeof raw !== "object") return out;
  const r = raw as Record<string, unknown>;
  if (isDelivery(r.delivery)) out.delivery = r.delivery;
  if (isSound(r.defaultDone)) out.defaultDone = r.defaultDone;
  if (isSound(r.defaultNeedsYou)) out.defaultNeedsYou = r.defaultNeedsYou;
  if (r.perAgent && typeof r.perAgent === "object") {
    const next: Record<string, AgentSoundProfile> = {};
    for (
      const [k, v] of Object.entries(r.perAgent as Record<string, unknown>)
    ) {
      if (!AGENT_KEY_RE.test(k) || !v || typeof v !== "object") continue;
      const p = v as Record<string, unknown>;
      const done = isSound(p.done) ? p.done : out.defaultDone;
      const needsYou = isSound(p.needsYou) ? p.needsYou : out.defaultNeedsYou;
      next[k] = { done, needsYou };
    }
    out.perAgent = next;
  }
  return out;
}

/** Resolve the sound to play for `agent` and `kind` (`done` vs `needsYou`). */
export function resolveAgentSound(
  prefs: AgentNotifyPrefs,
  agent: string,
  kind: "done" | "needsYou",
): NotifySound {
  if (prefs.delivery === "off") return "none";
  const key = normalizeNotifyAgentKey(agent);
  const override = prefs.perAgent[key];
  if (override) return kind === "done" ? override.done : override.needsYou;
  return kind === "done" ? prefs.defaultDone : prefs.defaultNeedsYou;
}

/** Whether system notifications should be posted under `prefs`. */
export function wantsSystemNotify(
  notifyAgents: boolean,
  prefs: AgentNotifyPrefs,
): boolean {
  return notifyAgents &&
    (prefs.delivery === "system" || prefs.delivery === "both");
}

/** Whether in-app toast banners should be shown under `prefs`. */
export function wantsToastNotify(
  notifyAgents: boolean,
  prefs: AgentNotifyPrefs,
): boolean {
  return notifyAgents &&
    (prefs.delivery === "toast" || prefs.delivery === "both");
}

interface ToneSpec {
  notes: readonly [freqHz: number, startSec: number, durSec: number][];
  type: OscillatorType;
  gain: number;
}

const SOUND_SPECS: Record<Exclude<NotifySound, "none">, ToneSpec> = {
  chime: {
    notes: [[523.25, 0, 0.14], [659.25, 0.09, 0.22]],
    type: "sine",
    gain: 0.12,
  },
  ping: {
    notes: [[880, 0, 0.18]],
    type: "sine",
    gain: 0.1,
  },
  soft: {
    notes: [[392, 0, 0.16], [493.88, 0.1, 0.2]],
    type: "triangle",
    gain: 0.09,
  },
  bell: {
    notes: [[587.33, 0, 0.16], [880, 0.08, 0.26]],
    type: "sine",
    gain: 0.12,
  },
};

/** Play a brief synthesized Web Audio alert (no-op in non-DOM environments or `"none"`). */
export function playNotifySound(sound: NotifySound): void {
  if (sound === "none") return;
  const Ctor = (globalThis as unknown as {
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
  }).AudioContext ?? (globalThis as unknown as {
    webkitAudioContext?: typeof AudioContext;
  }).webkitAudioContext;
  if (!Ctor) return;
  try {
    const ctx = new Ctor();
    const spec = SOUND_SPECS[sound];
    const now = ctx.currentTime;
    let end = now;
    for (const [freq, offset, dur] of spec.notes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = spec.type;
      osc.frequency.setValueAtTime(freq, now + offset);
      gain.gain.setValueAtTime(0.0001, now + offset);
      gain.gain.exponentialRampToValueAtTime(spec.gain, now + offset + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + offset + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + offset);
      osc.stop(now + offset + dur + 0.02);
      end = Math.max(end, now + offset + dur + 0.05);
    }
    setTimeout(
      () => void ctx.close().catch(() => {}),
      (end - now) * 1000 + 100,
    );
  } catch { /* audio blocked or unavailable */ }
}
