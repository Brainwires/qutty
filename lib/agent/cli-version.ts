/**
 * The agent CLIs' versions against what Qutty's adapters were verified on: Claude Code's
 * stream-json (lib/agent/claude-stream.ts), Codex's app-server protocol
 * (lib/agent/codex-app-server.ts) and what Antigravity's `agy acp` sends over the Agent Client
 * Protocol (lib/agent/acp.ts) change between releases, so a tile notes a CLI newer than the
 * newest tested one (a subtle notice, nothing blocks), and the adapters count the events they do
 * not know (the tile's debug info).
 *
 * Pure.
 *
 * @module
 */

/** The versions each CLI was verified on (inclusive), from the adapters' fixtures and notes. */
export const TESTED_CLI = {
  /** claude-stream.ts: fixtures recorded on 2.1.326; this machine's 2.1.304 read too. */
  claude: { name: "Claude Code", min: "2.1.300", max: "2.1.326" },
  /** codex-app-server.ts: `generate-ts` and a handshake on codex-cli 0.167.0. */
  codex: { name: "Codex", min: "0.160.0", max: "0.167.0" },
  /**
   * acp.ts and desktop/agent-acp.ts: `agy --help`, `agy acp --help` and the bundled changelog of
   * agy 1.5.24 (no session was run).
   */
  agy: { name: "Antigravity", min: "1.5.0", max: "1.5.24" },
} as const;

export type TestedCli = keyof typeof TESTED_CLI;

/** The first `a.b.c` in a `--version` line (`2.1.304 (Claude Code)`, `codex-cli 0.167.0`). */
export function parseVersion(text: string): string | undefined {
  return /(\d+)\.(\d+)\.(\d+)/.exec(text)?.[0];
}

/** `a` compared with `b` (`a.b.c` numbers): negative, zero or positive. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/**
 * What the tile records for `cli`'s `--version` output: the version, the newest tested, and
 * whether it is newer. `undefined` when the output has no version.
 */
export function cliVersionInfo(
  cli: TestedCli,
  output: string,
): { version: string; tested: string; newer: boolean } | undefined {
  const version = parseVersion(output);
  if (!version) return undefined;
  const tested = TESTED_CLI[cli].max;
  return { version, tested, newer: compareVersions(version, tested) > 0 };
}

/** The notice a CLI newer than the tested range gets. */
export function versionNotice(cli: TestedCli, version: string): string {
  const t = TESTED_CLI[cli];
  return `${t.name} ${version} is newer than Qutty was tested with (up to ${t.max}); ` +
    `if something looks off, the tile's debug info lists what it did not recognise.`;
}

/**
 * Counts the event types an adapter does not know (the tile's debug info): the adapter logs a
 * name the first time and reports its count now and then ({@linkcode UnknownEvents.reported}),
 * so a stream of an unknown delta does not flood the page.
 */
export class UnknownEvents {
  #counts = new Map<string, number>();

  /** Count `name`; how many times it has been seen now. */
  see(name: string): number {
    const n = (this.#counts.get(name) ?? 0) + 1;
    this.#counts.set(name, n);
    return n;
  }

  /** Whether the `count`-th sighting is reported (the first ten, then at powers of two). */
  static reported(count: number): boolean {
    return count <= 10 || (count & (count - 1)) === 0;
  }
}
