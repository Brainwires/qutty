/**
 * The agent hub inside WSL tiles (Windows): an agent started in a WSL distro (`claude` in Ubuntu)
 * gets Qutty's MCP tools and hooks, the pure parts. desktop/hub.ts runs `wsl.exe` and reads the
 * files.
 *
 * **The route: interop.** WSL can start Windows programs, and a Windows program's 127.0.0.1 is
 * Windows' loopback, where the hub listens. So inside the distro the agent's config points at the
 * Windows relay itself, by its Linux path: `/mnt/c/Users/Jane Doe/.qutty/bin/qutty-mcp.exe` and
 * `'/mnt/c/Users/Jane Doe/.qutty/bin/qutty-hook.exe' claude` (the Windows `~\.qutty\bin` through
 * `wslpath -u`). A WSL tile is started with `WSLENV=QUTTY_HUB:QUTTY_TILE_TOKEN:QUTTY_TILE_ID`
 * (lib/shells/windows.ts `wslEnvValue`, desktop/pty.ts), which hands those variables into the
 * distro and, from the agent there, back out to the relay it starts. An agent that passes only
 * the variables it is told to (Codex's `env_vars`, Hermes's `env`) is told `WSLENV` too
 * (lib/hub/launch.ts `isInteropExe`).
 *
 * **Fallback: the Linux relay.** When interop is off (no `/proc/sys/fs/binfmt_misc/WSLInterop`,
 * `[interop] enabled=false` in `/etc/wsl.conf`), the config points at qutty-relay built for Linux
 * (`x86_64-unknown-linux-musl`, `deno task relay:build:linux`), installed next to the exe as
 * `~\.qutty\bin\linux\qutty-mcp` and `qutty-hook`. A Linux program reaches Windows' 127.0.0.1 only
 * where the distro shares Windows' network: WSL 1, or WSL 2 with `networkingMode=mirrored`. WSL 2's
 * default NAT gives the distro its own loopback, so there the row says the hub is not available in
 * this WSL setup, and why.
 *
 * **The config** lives in the distro's Linux home (`~/.claude.json`, `~/.claude/settings.json`,
 * `~/.codex/config.toml`, `~/.hermes/config.yaml`), written by the same installer as on Linux
 * (lib/hub/integration.ts), through the same Install button and only then, over a
 * {@linkcode ConfigFs} that runs each file operation inside the distro (`wsl.exe -d <distro>
 * --exec /bin/sh -c …`, {@linkcode wslFsArgs}), so symlinks, modes and the user's own files are
 * the distro's. What Install created is recorded in the distro's `~/.qutty/integration.json`.
 *
 * **The shell agent in the distro** (its zsh / bash plugins and `qutty-agent`): Install copies
 * them into the distro's `~/.qutty` and adds the same rc line as on Linux
 * (lib/hub/shell-integration.ts), inside the distro. `qutty-agent` reaches the hub over TCP
 * ({@linkcode wslShellRoute}): with interop, through the Windows relay (`qutty-hook.exe send`,
 * its path in the distro's `~/.qutty/hub-relay`); with interop off, bash's own `/dev/tcp` to
 * 127.0.0.1 where the loopback is shared (WSL 1, mirrored networking; no Linux relay needed);
 * under NAT with interop off, not at all, and the row says why.
 *
 * @module
 */

import type {
  IntegrationStatus,
  IntegrationTarget,
  WslAgent,
  WslShell,
  WslTarget,
} from "./protocol.ts";
import {
  type ConfigFs,
  installIntegration,
  integrationFiles,
  integrationStatus,
  uninstallIntegration,
} from "./integration.ts";
import { type HubPaths, hubPaths } from "./launch.ts";
import {
  installShellRc,
  shellAgentPaths,
  shellRcStatus,
  uninstallShellRc,
} from "./shell-integration.ts";
import {
  QUTTY_AGENT_SCRIPT,
  QUTTY_BASH_PLUGIN,
  QUTTY_ZSH_PLUGIN,
} from "./shell-scripts.ts";

// ---------------------------------------------------------------------------------------------
// The probe: what the distro is like
// ---------------------------------------------------------------------------------------------

/** What {@linkcode WSL_PROBE_SCRIPT} found inside a distro. */
export interface WslProbe {
  /** The Linux home (`/home/jane`). */
  home: string;
  /** Windows programs can be started from the distro (binfmt_misc's WSLInterop is enabled). */
  interop: boolean;
  /** WSL 2 (a real Linux kernel); WSL 1 shares Windows' network. */
  wsl2: boolean;
  /** `wslinfo --networking-mode` (`nat`, `mirrored`, …), lower case; absent on older WSL. */
  networking?: string;
  /** The Windows `~\.qutty\bin` as the distro sees it (`wslpath -u`), when it is there. */
  bin?: string;
  /** Hermes Agent is installed in the distro (`~/.hermes` or `hermes` on its PATH). */
  hermes: boolean;
}

/**
 * The probe, a POSIX `sh -c` script (its `$1`: the Windows bin folder). One `key=value` per line.
 * `$HERMES_HOME` is not looked at: `wsl.exe --exec` reads no profile, which is where it would be.
 */
export const WSL_PROBE_SCRIPT = [
  `printf 'home=%s\\n' "$HOME"`,
  "interop=0",
  "for f in /proc/sys/fs/binfmt_misc/WSLInterop /proc/sys/fs/binfmt_misc/WSLInterop-late; do",
  `  [ -r "$f" ] && [ "$(head -n 1 "$f")" = enabled ] && interop=1`,
  "done",
  `printf 'interop=%s\\n' "$interop"`,
  `printf 'kernel=%s\\n' "$(uname -r)"`,
  `printf 'net=%s\\n' "$(wslinfo --networking-mode 2>/dev/null)"`,
  `b="$(wslpath -u "$1" 2>/dev/null)"`,
  `if [ -n "$b" ] && [ -d "$b" ]; then printf 'bin=%s\\n' "$b"; fi`,
  `if [ -d "$HOME/.hermes" ] || command -v hermes >/dev/null 2>&1; then echo hermes=1; fi`,
].join("\n");

/** `wsl.exe`'s arguments for the probe of `distro`, `winBin` being the Windows `~\.qutty\bin`. */
export function wslProbeArgs(distro: string, winBin: string): string[] {
  return [
    "-d",
    distro,
    "--exec",
    "/bin/sh",
    "-c",
    WSL_PROBE_SCRIPT,
    "qutty-probe",
    winBin,
  ];
}

/** The probe's output, or `undefined` when it is not one (no absolute home). */
export function parseWslProbe(text: string): WslProbe | undefined {
  const v = new Map<string, string>();
  for (const line of text.replace(/\r/g, "").split("\n")) {
    const eq = line.indexOf("=");
    if (eq > 0) v.set(line.slice(0, eq), line.slice(eq + 1).trim());
  }
  const home = v.get("home") ?? "";
  if (!home.startsWith("/")) return undefined;
  const net = (v.get("net") ?? "").toLowerCase();
  const bin = v.get("bin") ?? "";
  return {
    home: home.length > 1 ? home.replace(/\/+$/, "") : home,
    interop: v.get("interop") === "1",
    wsl2: /microsoft-standard|wsl2/i.test(v.get("kernel") ?? ""),
    ...(/^[a-z]+$/.test(net) ? { networking: net } : {}),
    ...(bin.startsWith("/") ? { bin: bin.replace(/\/+$/, "") } : {}),
    hermes: v.get("hermes") === "1",
  };
}

/**
 * `networkingMode` in `%USERPROFILE%\.wslconfig`'s `[wsl2]` section, lower case (`mirrored`,
 * `nat`), for a WSL too old for `wslinfo --networking-mode`. `undefined` when it is not set.
 */
export function wslconfigNetworking(text: string): string | undefined {
  let section = "";
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/[#;].*$/, "").trim();
    const head = /^\[(.+)\]$/.exec(line);
    if (head) {
      section = head[1].trim().toLowerCase();
      continue;
    }
    const kv = /^networkingmode\s*=\s*"?([A-Za-z]+)"?$/i.exec(line);
    if (section === "wsl2" && kv) return kv[1].toLowerCase();
  }
  return undefined;
}

// ---------------------------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------------------------

/** What {@linkcode wslBinPath} asks. */
export interface WslPathDeps {
  /** `wslpath -u <path>` inside the distro (undefined: it failed). */
  wslpath(winPath: string): Promise<string | undefined>;
}

/**
 * The Windows `~\.qutty\bin` (`winBin`) as the distro sees it, from `wslpath -u` (which knows
 * the distro's `automount.root`: `/mnt/c/...` by default, `/c/...` with `root = /`). `undefined`
 * when it gave no absolute path: the drive is not mounted there (automount off), and no guess
 * would be right.
 */
export async function wslBinPath(
  winBin: string,
  deps: WslPathDeps,
): Promise<string | undefined> {
  const asked = (await deps.wslpath(winBin).catch(() => undefined))?.trim();
  return asked?.startsWith("/") ? asked.replace(/\/+$/, "") || "/" : undefined;
}

/** How agents in a distro reach the hub. */
export type WslRoute =
  /** The Windows relay through interop. */
  | { kind: "interop" }
  /** The Linux relay over the shared loopback (WSL 1, or mirrored networking). */
  | { kind: "relay" }
  | { kind: "unavailable"; reason: string };

/**
 * The route for `distro`. `networking`: the mode when the probe could not tell (from
 * `.wslconfig`); `linuxRelay`: the Linux relay is installed next to the exe.
 */
/** Why interop is not there (the reasons' common part). */
const interopOff = (distro: string) =>
  `Windows interop is off in ${distro} ` +
  "(no /proc/sys/fs/binfmt_misc/WSLInterop: [interop] enabled=false in /etc/wsl.conf)";

/** The distro shares Windows' 127.0.0.1 (WSL 1, or WSL 2 with mirrored networking). */
function sharedLoopback(probe: WslProbe, networking?: string): boolean {
  const mode = probe.networking ?? networking ?? "nat";
  return !probe.wsl2 || mode === "mirrored";
}

/** The NAT case: interop off (or no relay to run) and a loopback of its own. */
function natReason(distro: string, probe: WslProbe, networking?: string) {
  const mode = probe.networking ?? networking ?? "nat";
  const why = probe.interop
    ? `${distro} does not mount Windows' drives (automount is off in /etc/wsl.conf), so the ` +
      "Windows relay cannot be run there"
    : interopOff(distro);
  return {
    kind: "unavailable" as const,
    reason:
      `Not available in this WSL setup: ${why}, and WSL 2's ${mode} networking gives ` +
      "the distro its own 127.0.0.1, which does not reach the hub on Windows. Turn interop " +
      "on, or set networkingMode=mirrored under [wsl2] in %USERPROFILE%\\.wslconfig; then " +
      "run wsl --shutdown.",
  };
}

export function wslRoute(
  distro: string,
  probe: WslProbe,
  opts: { networking?: string; linuxRelay: boolean },
): WslRoute {
  if (!probe.bin) {
    return {
      kind: "unavailable",
      reason:
        `Not available in this WSL setup: ${distro} does not mount Windows' drives ` +
        "(automount is off in /etc/wsl.conf), so it cannot reach Qutty's relay.",
    };
  }
  if (probe.interop) return { kind: "interop" };
  const off = interopOff(distro);
  if (!sharedLoopback(probe, opts.networking)) {
    return natReason(distro, probe, opts.networking);
  }
  if (!opts.linuxRelay) {
    return {
      kind: "unavailable",
      reason:
        `${off}, and the Linux relay is not built: deno task relay:build:linux ` +
        "(rustup target add x86_64-unknown-linux-musl), then restart Qutty.",
    };
  }
  return { kind: "relay" };
}

/** How the shell agent's `qutty-agent` in a distro reaches the hub. */
export type WslShellRoute =
  /** Through the Windows relay (`qutty-hook.exe send`), by interop. */
  | { kind: "interop" }
  /** bash's `/dev/tcp` to 127.0.0.1, over the shared loopback. */
  | { kind: "tcp" }
  | { kind: "unavailable"; reason: string };

/**
 * The shell agent's route in `distro`: interop when it is on and Windows' drives are mounted,
 * else plain TCP where the loopback is shared, else why not (`networking`: `.wslconfig`'s mode).
 */
export function wslShellRoute(
  distro: string,
  probe: WslProbe,
  opts: { networking?: string } = {},
): WslShellRoute {
  if (probe.interop && probe.bin) return { kind: "interop" };
  if (sharedLoopback(probe, opts.networking)) return { kind: "tcp" };
  return natReason(distro, probe, opts.networking);
}

/**
 * The hub's paths for agents inside a distro: its own `~/.qutty` (Install's record), and the
 * relay at `bin` (the Windows `~\.qutty\bin`'s Linux path): the `.exe` copies through interop,
 * else the Linux ones in `bin/linux`.
 */
export function wslHubPaths(
  home: string,
  bin: string,
  route: "interop" | "relay",
): HubPaths {
  const dir = `${home === "/" ? "" : home}/.qutty`;
  const shims = route === "interop" ? bin : `${bin}/linux`;
  const exe = route === "interop" ? ".exe" : "";
  return {
    dir,
    bin: shims,
    mcp: `${shims}/qutty-mcp${exe}`,
    hook: `${shims}/qutty-hook${exe}`,
    claudeMcpConfig: `${dir}/claude-mcp.json`,
    claudeHooks: `${dir}/claude-hooks.json`,
  };
}

// ---------------------------------------------------------------------------------------------
// Targets
// ---------------------------------------------------------------------------------------------

const WSL_TARGET =
  /^wsl:([A-Za-z0-9][A-Za-z0-9._-]{0,63}):(claude|codex|hermes|zsh|bash)$/;

/** The integration target of `what` (an agent or a shell) inside `distro`. */
export function wslTarget(
  distro: string,
  what: WslAgent | WslShell,
): WslTarget {
  return `wsl:${distro}:${what}`;
}

/** The distro and what a target names, or `undefined` for one that is not a valid WSL target. */
export function parseWslTarget(
  target: string,
): { distro: string; what: WslAgent | WslShell } | undefined {
  const m = WSL_TARGET.exec(target);
  return m ? { distro: m[1], what: m[2] as WslAgent | WslShell } : undefined;
}

/** Whether `target` is a valid WSL target (the backend's input check). */
export const isWslTarget = (target: string): target is WslTarget =>
  WSL_TARGET.test(target);

// ---------------------------------------------------------------------------------------------
// File access inside the distro
// ---------------------------------------------------------------------------------------------

/** One {@linkcode ConfigFs} operation, run by {@linkcode WSL_FS_SCRIPT}. */
export type WslFsOp = "read" | "write" | "remove" | "mode" | "realpath";

/**
 * The file operations as one `sh -c` script: `$1` the operation, `$2` the path, `$3` the mode
 * (write; the text comes on stdin). Exit 3: no such file (read, mode).
 */
export const WSL_FS_SCRIPT = [
  `case "$1" in`,
  `  read) [ -f "$2" ] || exit 3; exec cat -- "$2" ;;`,
  `  mode) [ -e "$2" ] || exit 3; exec stat -c %a -- "$2" ;;`,
  `  realpath) readlink -f -- "$2" 2>/dev/null || printf '%s\\n' "$2" ;;`,
  `  remove) exec rm -f -- "$2" ;;`,
  `  write)`,
  `    mkdir -p -- "$(dirname -- "$2")" || exit 1`,
  `    t="$2.qutty-tmp.$$"`,
  `    cat > "$t" && chmod "$3" "$t" && mv -f -- "$t" "$2" || { rm -f -- "$t"; exit 1; } ;;`,
  `  *) exit 2 ;;`,
  `esac`,
].join("\n");

/** `wsl.exe`'s arguments for one file operation inside `distro`. */
export function wslFsArgs(
  distro: string,
  op: WslFsOp,
  path: string,
  mode?: number,
): string[] {
  return [
    "-d",
    distro,
    "--exec",
    "/bin/sh",
    "-c",
    WSL_FS_SCRIPT,
    "qutty-fs",
    op,
    path,
    ...(op === "write" ? [(mode ?? 0o644).toString(8)] : []),
  ];
}

/** One run of `wsl.exe` (desktop/hub.ts: a piped child process). */
export type WslRun = (
  args: readonly string[],
  stdin?: string,
) => Promise<{ code: number; stdout: string }>;

/** A {@linkcode ConfigFs} on the distro's own files, through `run`. */
export function wslConfigFs(distro: string, run: WslRun): ConfigFs {
  const op = async (o: WslFsOp, path: string, mode?: number, stdin?: string) =>
    await run(wslFsArgs(distro, o, path, mode), stdin);
  const fail = (what: string, path: string) =>
    new Error(`cannot ${what} ${path} in ${distro} (WSL)`);
  return {
    async read(path) {
      const r = await op("read", path);
      if (r.code === 3) return undefined;
      if (r.code !== 0) throw fail("read", path);
      return r.stdout;
    },
    async write(path, text, mode) {
      if ((await op("write", path, mode, text)).code !== 0) {
        throw fail("write", path);
      }
    },
    async remove(path) {
      if ((await op("remove", path)).code !== 0) throw fail("remove", path);
    },
    async mode(path) {
      const r = await op("mode", path);
      const n = parseInt(r.stdout.trim(), 8);
      return r.code === 0 && Number.isFinite(n) ? n & 0o777 : undefined;
    },
    async realPath(path) {
      const r = await op("realpath", path);
      const out = r.stdout.replace(/\n$/, "");
      return r.code === 0 && out.startsWith("/") ? out : path;
    },
  };
}

// ---------------------------------------------------------------------------------------------
// The rows
// ---------------------------------------------------------------------------------------------

/** What the panel needs about one distro. */
export interface WslDistroState {
  distro: string;
  probe: WslProbe;
  /** The agents' route ({@linkcode wslRoute}). */
  route: WslRoute;
  /** The shell agent's route ({@linkcode wslShellRoute}). */
  shellRoute: WslShellRoute;
}

const AGENT_LABELS: Record<WslAgent, string> = {
  claude: "Claude Code",
  codex: "Codex",
  hermes: "Hermes Agent",
};

/** The agents a distro gets rows for: Claude Code and Codex, and Hermes when it is there. */
const agentsOf = (probe: WslProbe): WslAgent[] =>
  probe.hermes ? ["claude", "codex", "hermes"] : ["claude", "codex"];

const SHELLS: readonly WslShell[] = ["zsh", "bash"];

const labelOf = (what: WslAgent | WslShell, distro: string) =>
  what === "zsh" || what === "bash"
    ? `Shell agent (${what}, WSL: ${distro})`
    : `${AGENT_LABELS[what]} (WSL: ${distro})`;

/** `p` shown with the distro: `~/.claude.json` → `Ubuntu: ~/.claude.json` (once). */
const inDistro = (distro: string, p: string) =>
  p.startsWith(`${distro}: `) ? p : `${distro}: ${p}`;

/** A row that cannot be installed, and why. */
const unavailableRow = (
  distro: string,
  what: WslAgent | WslShell,
  reason: string,
): IntegrationStatus => ({
  target: wslTarget(distro, what),
  label: labelOf(what, distro),
  installed: false,
  unavailable: reason,
  changes: [],
});

/** The paths the shell agent's files have in the distro's own `~/.qutty`. */
const shellHome = (home: string) => hubPaths(home);

/** `~/.qutty/hub-relay` in the distro: the Windows relay `qutty-agent` sends through. */
export const wslHubRelayFile = (home: string) =>
  `${shellHome(home).dir}/hub-relay`;

/**
 * The files Install copies into the distro for the shell agent (path, text, mode), and the
 * relay file's text for `route` (`undefined`: removed, plain TCP).
 */
export function wslShellFiles(
  probe: WslProbe,
  route: "interop" | "tcp",
): {
  files: { path: string; text: string; mode: number }[];
  relay: string | undefined;
} {
  const sp = shellAgentPaths(shellHome(probe.home));
  return {
    files: [
      { path: sp.agent, text: QUTTY_AGENT_SCRIPT, mode: 0o755 },
      { path: sp.zsh, text: QUTTY_ZSH_PLUGIN, mode: 0o644 },
      { path: sp.bash, text: QUTTY_BASH_PLUGIN, mode: 0o644 },
    ],
    relay: route === "interop" && probe.bin
      ? `${probe.bin}/qutty-hook.exe\n`
      : undefined,
  };
}

/** The shell rows of a distro: the rc opt-in, and whether the copied files are current. */
async function shellRows(
  fs: ConfigFs,
  state: WslDistroState,
): Promise<IntegrationStatus[]> {
  const { distro, probe, shellRoute } = state;
  if (shellRoute.kind === "unavailable") {
    return SHELLS.map((s) => unavailableRow(distro, s, shellRoute.reason));
  }
  const want = wslShellFiles(probe, shellRoute.kind);
  let current = true;
  for (const f of want.files) {
    if (await fs.read(f.path) !== f.text) current = false;
  }
  const relayFile = wslHubRelayFile(probe.home);
  if (await fs.read(relayFile) !== want.relay) current = false;
  const how = shellRoute.kind === "interop"
    ? "It reaches the hub through Qutty's Windows relay (interop)."
    : "Interop is off: it reaches the hub over the shared 127.0.0.1.";
  const rows = await shellRcStatus(fs, probe.home, shellHome(probe.home));
  return rows.flatMap((row) => {
    const what = row.target;
    if (what !== "zsh" && what !== "bash") return [];
    const stale = row.installed && !current;
    return [{
      ...row,
      target: wslTarget(distro, what),
      label: labelOf(what, distro),
      installed: row.installed && current,
      note: stale
        ? "Out of date (from an older Qutty): Install refreshes the copied files."
        : `${
          row.note ?? ""
        } Install also copies the plugins and qutty-agent into ~/.qutty in ` +
          `the distro. ${how}`,
      changes: row.changes.map((c) => ({
        ...c,
        path: inDistro(distro, c.path),
      })),
    }];
  });
}

/** The panel's rows for one distro: its agents and shells, installed or not, or why not. */
export async function wslIntegrationStatus(
  fs: ConfigFs,
  state: WslDistroState,
): Promise<IntegrationStatus[]> {
  const { distro, probe, route } = state;
  const agents = agentsOf(probe);
  let rows: IntegrationStatus[];
  if (route.kind === "unavailable") {
    rows = agents.map((a) => unavailableRow(distro, a, route.reason));
  } else {
    const paths = wslHubPaths(probe.home, probe.bin!, route.kind);
    const status = await integrationStatus(
      fs,
      integrationFiles(probe.home, paths),
      paths,
      { shells: false, hermes: probe.hermes, where: distro },
    );
    const note = route.kind === "relay"
      ? "Interop is off in this distro: the agents use the Linux relay over the shared 127.0.0.1."
      : undefined;
    rows = status.flatMap((row) => {
      const agent = row.target as IntegrationTarget;
      if (agent !== "claude" && agent !== "codex" && agent !== "hermes") {
        return [];
      }
      return [{
        ...row,
        target: wslTarget(distro, agent),
        label: labelOf(agent, distro),
        ...(row.note || note
          ? { note: [row.note, note].filter(Boolean).join(" ") }
          : {}),
        changes: row.changes.map((c) => ({
          ...c,
          path: inDistro(distro, c.path),
        })),
      }];
    });
  }
  return [...rows, ...await shellRows(fs, state)];
}

/** Install or Uninstall a shell's opt-in inside the distro (Install copies the files first). */
async function wslShellChange(
  fs: ConfigFs,
  state: WslDistroState,
  shell: WslShell,
  install: boolean,
): Promise<void> {
  const { probe, shellRoute } = state;
  const paths = shellHome(probe.home);
  if (!install) return await uninstallShellRc(fs, probe.home, paths, shell);
  if (shellRoute.kind === "unavailable") throw new Error(shellRoute.reason);
  const want = wslShellFiles(probe, shellRoute.kind);
  for (const f of want.files) await fs.write(f.path, f.text, f.mode);
  const relayFile = wslHubRelayFile(probe.home);
  if (want.relay !== undefined) await fs.write(relayFile, want.relay, 0o644);
  else if (await fs.read(relayFile) !== undefined) await fs.remove(relayFile);
  await installShellRc(fs, probe.home, paths, shell);
}

/**
 * Install (`install`) or Uninstall an agent's config or a shell's opt-in inside the distro, after
 * the user's click.
 */
export async function wslIntegrationChange(
  fs: ConfigFs,
  state: WslDistroState,
  what: WslAgent | WslShell,
  install: boolean,
): Promise<void> {
  if (what === "zsh" || what === "bash") {
    return await wslShellChange(fs, state, what, install);
  }
  const { probe, route, distro } = state;
  if (route.kind === "unavailable") {
    if (install) throw new Error(route.reason);
    return;
  }
  const paths = wslHubPaths(probe.home, probe.bin!, route.kind);
  const files = integrationFiles(probe.home, paths);
  if (install) {
    await installIntegration(fs, files, paths, what, { where: distro });
  } else await uninstallIntegration(fs, files, paths, what);
}
