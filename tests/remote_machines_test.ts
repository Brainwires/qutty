import { assert, assertEquals } from "@std/assert";
import {
  parseRemoteProbeOutput,
  REMOTE_PROBE_SCRIPT,
  summarizeRemoteMachines,
  tmuxAttachCommand,
} from "../lib/remote-machines.ts";
import { remoteProbeArgv } from "../lib/ssh-command.ts";
import type { SshHost } from "../lib/ssh-config.ts";

Deno.test("remoteProbeArgv: uses BatchMode=yes, ControlPath, -T, and REMOTE_PROBE_SCRIPT", () => {
  const argv = remoteProbeArgv(
    { alias: "prod-box" },
    { controlPath: "/tmp/qutty-ssh/%C" },
  );
  assert(argv.includes("BatchMode=yes"));
  assert(argv.includes("ControlMaster=no"));
  assert(argv.includes("ControlPath=/tmp/qutty-ssh/%C"));
  assert(argv.includes("-T"));
  assertEquals(argv.at(-2), "prod-box");
  assertEquals(argv.at(-1), REMOTE_PROBE_SCRIPT);
});

Deno.test("parseRemoteProbeOutput: extracts tmux sessions and coding agents", () => {
  const sample = [
    "===TMUX===",
    "qutty\t3\t1",
    "dev-work\t2\t0",
    "bad;name\t1\t0",
    "===AGENTS===",
    "1204 /usr/local/bin/claude --continue",
    "1590 node /opt/codex/bin/codex exec fix",
    "1801 /home/me/.local/bin/opencode",
    "2022 python -m http.server",
  ].join("\n");

  const probe = parseRemoteProbeOutput("prod-box", sample, 1000);
  assertEquals(probe.reachable, true);
  assertEquals(probe.sessions, [
    { name: "qutty", windows: 3, attached: true },
    { name: "dev-work", windows: 2, attached: false },
  ]);
  assertEquals(probe.agents, [
    {
      pid: 1204,
      harness: "claude",
      command: "/usr/local/bin/claude --continue",
    },
    {
      pid: 1590,
      harness: "codex",
      command: "node /opt/codex/bin/codex exec fix",
    },
    { pid: 1801, harness: "opencode", command: "/home/me/.local/bin/opencode" },
  ]);
});

Deno.test("tmuxAttachCommand: validates session names and rejects shell metacharacters", () => {
  assertEquals(tmuxAttachCommand("qutty"), "tmux attach -t qutty");
  assertEquals(tmuxAttachCommand("dev_1.2-a"), "tmux attach -t dev_1.2-a");
  assertEquals(tmuxAttachCommand("bad;rm -rf /"), undefined);
  assertEquals(tmuxAttachCommand(""), undefined);
});

Deno.test("summarizeRemoteMachines: sorts active tiles first, then reachable hosts, then alphabetical", () => {
  const mk = (alias: string): SshHost => ({
    alias,
    aliases: [alias],
    directives: [],
    source: "qutty",
    editable: true,
    forwards: [],
  });
  const rows = summarizeRemoteMachines(
    [mk("zeta"), mk("alpha"), mk("beta")],
    [{ id: "t4", target: { alias: "zeta" } }],
    {
      beta: {
        target: "beta",
        reachable: true,
        sessions: [{ name: "main", windows: 1, attached: false }],
        agents: [],
        checkedAt: 500,
      },
    },
  );
  assertEquals(rows.map((r) => r.label), ["zeta", "beta", "alpha"]);
  assertEquals(rows[0].activeTileIds, ["t4"]);
  assertEquals(rows[1].probe?.sessions.length, 1);
});
