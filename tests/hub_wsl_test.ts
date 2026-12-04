// The hub inside WSL tiles (lib/hub/wsl.ts, lib/shells/windows.ts `wslEnvValue`): WSLENV at
// spawn, the probe and its parsing, the route (interop, the Linux relay, or why neither), the
// relay's paths through `wslpath`, the config strings an agent in the distro gets, and the
// consent-gated Install over a file system inside the distro (a fake `wsl.exe` here). Pure: runs
// on every OS; the scripts themselves run under a real `sh` on Linux.

import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
} from "@std/assert";
import { WSL_HUB_ENV, wslEnvValue } from "../lib/shells/windows.ts";
import {
  isWslTarget,
  parseWslProbe,
  parseWslTarget,
  WSL_FS_SCRIPT,
  WSL_PROBE_SCRIPT,
  wslBinPath,
  wslConfigFs,
  wslconfigNetworking,
  type WslDistroState,
  wslFsArgs,
  wslHubPaths,
  wslHubRelayFile,
  wslIntegrationChange,
  wslIntegrationStatus,
  type WslProbe,
  wslProbeArgs,
  wslRoute,
  type WslRun,
  wslShellFiles,
  wslShellRoute,
  wslTarget,
} from "../lib/hub/wsl.ts";
import {
  claudeHooks,
  claudeMcpEntry,
  codexHubArgs,
  codexMcpEntry,
  hookCommand,
  hubPaths,
  isInteropExe,
} from "../lib/hub/launch.ts";
import { addHermes } from "../lib/hub/integration-hermes.ts";
import { QUTTY_AGENT_SCRIPT } from "../lib/hub/shell-scripts.ts";
import { WslDistros } from "../desktop/hub-windows.ts";
import { posixOnly, windowsOnly } from "./os_helpers.ts";

const BIN = "/mnt/c/Users/Jane Doe/.qutty/bin";
const WIN_BIN = "C:\\Users\\Jane Doe\\.qutty\\bin";

const probe = (over: Partial<WslProbe> = {}): WslProbe => ({
  home: "/home/jane",
  interop: true,
  wsl2: true,
  bin: BIN,
  hermes: false,
  ...over,
});

// ---------------------------------------------------------------------------------------------
// WSLENV
// ---------------------------------------------------------------------------------------------

Deno.test("wslEnvValue: the hub's variables both ways (no /u), after what was there, once", () => {
  assertEquals(
    wslEnvValue(undefined, WSL_HUB_ENV),
    "QUTTY_HUB:QUTTY_TILE_TOKEN:QUTTY_TILE_ID",
  );
  assertEquals(
    wslEnvValue("WT_SESSION:WT_PROFILE_ID/u", [
      "QUTTY_HUB",
      "QUTTY_TILE_TOKEN",
    ]),
    "WT_SESSION:WT_PROFILE_ID/u:QUTTY_HUB:QUTTY_TILE_TOKEN",
  );
  // Already listed (any case, any flags): not again; empty parts dropped.
  assertEquals(
    wslEnvValue("::qutty_hub/p::", ["QUTTY_HUB", "QUTTY_TILE_ID"]),
    "qutty_hub/p:QUTTY_TILE_ID",
  );
  assertEquals(wslEnvValue("", []), "");
});

// ---------------------------------------------------------------------------------------------
// The probe
// ---------------------------------------------------------------------------------------------

Deno.test("wslProbeArgs: the script under /bin/sh, the Windows bin folder as $1", () => {
  assertEquals(wslProbeArgs("Ubuntu-24.04", WIN_BIN), [
    "-d",
    "Ubuntu-24.04",
    "--exec",
    "/bin/sh",
    "-c",
    WSL_PROBE_SCRIPT,
    "qutty-probe",
    WIN_BIN,
  ]);
  assertStringIncludes(WSL_PROBE_SCRIPT, "/proc/sys/fs/binfmt_misc/WSLInterop");
  assertStringIncludes(WSL_PROBE_SCRIPT, `wslpath -u "$1"`);
  assertStringIncludes(WSL_PROBE_SCRIPT, "wslinfo --networking-mode");
});

Deno.test("parseWslProbe: WSL 2 with interop, WSL 1, mirrored, no drives, garbage", () => {
  assertEquals(
    parseWslProbe(
      `home=/home/jane\ninterop=1\nkernel=5.15.167.4-microsoft-standard-WSL2\nnet=nat\nbin=${BIN}/\n`,
    ),
    {
      home: "/home/jane",
      interop: true,
      wsl2: true,
      networking: "nat",
      bin: BIN,
      hermes: false,
    },
  );
  assertEquals(
    parseWslProbe(
      "home=/root/\r\ninterop=0\r\nkernel=4.4.0-19041-Microsoft\r\nnet=\r\nhermes=1\r\n",
    ),
    { home: "/root", interop: false, wsl2: false, hermes: true },
  );
  assertEquals(
    parseWslProbe(
      "home=/home/j\ninterop=0\nkernel=6.6.36.6-microsoft-standard-WSL2\nnet=Mirrored\n",
    )
      ?.networking,
    "mirrored",
  );
  assertEquals(parseWslProbe("home=\ninterop=1\n"), undefined);
  assertEquals(
    parseWslProbe("wsl: The distribution was not found."),
    undefined,
  );
});

Deno.test("wslconfigNetworking: [wsl2] networkingMode only", () => {
  assertEquals(
    wslconfigNetworking(
      "[wsl2]\r\nmemory=8GB\r\nnetworkingMode = mirrored # new\r\n",
    ),
    "mirrored",
  );
  assertEquals(
    wslconfigNetworking("[experimental]\nnetworkingMode=mirrored\n"),
    undefined,
  );
  assertEquals(wslconfigNetworking('[WSL2]\nnetworkingmode="NAT"\n'), "nat");
  assertEquals(wslconfigNetworking(""), undefined);
});

Deno.test("wslBinPath: wslpath's answer (injected), trimmed; nothing when it gave no path", async () => {
  const seen: string[] = [];
  const bin = await wslBinPath(WIN_BIN, {
    wslpath: (p) => {
      seen.push(p);
      return Promise.resolve(`${BIN}/\n`);
    },
  });
  assertEquals(seen, [WIN_BIN]);
  assertEquals(bin, BIN);
  // A distro with `automount.root = /`: whatever wslpath says.
  assertEquals(
    await wslBinPath(WIN_BIN, {
      wslpath: () => Promise.resolve("/c/Users/Jane Doe/.qutty/bin"),
    }),
    "/c/Users/Jane Doe/.qutty/bin",
  );
  for (const answer of [undefined, "", "wslpath: C:\\x: Invalid argument"]) {
    assertEquals(
      await wslBinPath(WIN_BIN, { wslpath: () => Promise.resolve(answer) }),
      undefined,
    );
  }
  assertEquals(
    await wslBinPath(WIN_BIN, {
      wslpath: () => Promise.reject(new Error("x")),
    }),
    undefined,
  );
});

// ---------------------------------------------------------------------------------------------
// The route
// ---------------------------------------------------------------------------------------------

Deno.test("wslRoute: interop first; the Linux relay where the loopback is shared; else why not", () => {
  const relay = { linuxRelay: true };
  assertEquals(wslRoute("Ubuntu", probe(), relay), { kind: "interop" });
  assertEquals(wslRoute("Ubuntu", probe(), { linuxRelay: false }), {
    kind: "interop",
  });
  // Interop off: WSL 1 and mirrored WSL 2 share Windows' 127.0.0.1.
  assertEquals(
    wslRoute("Ubuntu", probe({ interop: false, wsl2: false }), relay),
    { kind: "relay" },
  );
  assertEquals(
    wslRoute(
      "Ubuntu",
      probe({ interop: false, networking: "mirrored" }),
      relay,
    ),
    { kind: "relay" },
  );
  // Older WSL (no wslinfo): .wslconfig's mode.
  assertEquals(
    wslRoute("Ubuntu", probe({ interop: false }), {
      ...relay,
      networking: "mirrored",
    }),
    { kind: "relay" },
  );
  // NAT (the default): not available, and why.
  const nat = wslRoute("Ubuntu", probe({ interop: false }), relay);
  assertEquals(nat.kind, "unavailable");
  const why = nat.kind === "unavailable" ? nat.reason : "";
  assertStringIncludes(why, "Not available in this WSL setup");
  assertStringIncludes(why, "Windows interop is off in Ubuntu");
  assertStringIncludes(why, "nat networking");
  assertStringIncludes(why, "networkingMode=mirrored");
  // Shared loopback but no Linux relay built.
  const unbuilt = wslRoute("Ubuntu", probe({ interop: false, wsl2: false }), {
    linuxRelay: false,
  });
  assertStringIncludes(
    unbuilt.kind === "unavailable" ? unbuilt.reason : "",
    "deno task relay:build:linux",
  );
  // No Windows drives in the distro.
  const noBin = wslRoute("Ubuntu", probe({ bin: undefined }), relay);
  assertStringIncludes(
    noBin.kind === "unavailable" ? noBin.reason : "",
    "does not mount Windows' drives",
  );
});

// ---------------------------------------------------------------------------------------------
// The config strings
// ---------------------------------------------------------------------------------------------

Deno.test("WSL config strings: the Windows relay by its /mnt/c path, POSIX hook commands, WSLENV passed on", () => {
  const paths = wslHubPaths("/home/jane", BIN, "interop");
  assertEquals(paths, {
    dir: "/home/jane/.qutty",
    bin: BIN,
    mcp: `${BIN}/qutty-mcp.exe`,
    hook: `${BIN}/qutty-hook.exe`,
    claudeMcpConfig: "/home/jane/.qutty/claude-mcp.json",
    claudeHooks: "/home/jane/.qutty/claude-hooks.json",
  });
  assert(isInteropExe(paths.mcp));
  assertEquals(isInteropExe("C:\\Users\\x\\qutty-mcp.exe"), false);
  assertEquals(isInteropExe("/home/x/.qutty/bin/qutty-mcp"), false);
  // Claude Code and Codex in Linux run hooks through sh.
  assertEquals(
    hookCommand(paths),
    "'/mnt/c/Users/Jane Doe/.qutty/bin/qutty-hook.exe' claude",
  );
  assertEquals(
    hookCommand(paths, "codex"),
    "'/mnt/c/Users/Jane Doe/.qutty/bin/qutty-hook.exe' codex",
  );
  assertEquals(claudeMcpEntry(paths.mcp), {
    type: "stdio",
    command: "/mnt/c/Users/Jane Doe/.qutty/bin/qutty-mcp.exe",
    args: [],
    env: {},
  });
  assertEquals(
    (claudeHooks(paths).Stop[0] as { hooks: { command: string }[] }).hooks[0]
      .command,
    "'/mnt/c/Users/Jane Doe/.qutty/bin/qutty-hook.exe' claude",
  );
  // Codex hands an MCP server only the variables it names: WSLENV too, or the exe gets none.
  assertEquals(codexMcpEntry(paths.mcp).env_vars, [
    "QUTTY_SOCK",
    "QUTTY_TILE_ID",
    "QUTTY_HUB",
    "QUTTY_TILE_TOKEN",
    "WSLENV",
  ]);
  const args = codexHubArgs(paths);
  assertStringIncludes(
    args.join("\n"),
    'mcp_servers.qutty.command="/mnt/c/Users/Jane Doe/.qutty/bin/qutty-mcp.exe"',
  );
  assertStringIncludes(
    args.join("\n"),
    '"/<session-flags>/config.toml:stop:0:0"',
  );
  // Hermes passes on only its `env`: WSLENV too.
  const yaml = addHermes(undefined, paths);
  assertStringIncludes(yaml, `    command: "${BIN}/qutty-mcp.exe"`);
  assertStringIncludes(yaml, "      WSLENV: ${WSLENV}\n");

  // The Linux relay (interop off): no .exe, no WSLENV.
  const relay = wslHubPaths("/home/jane", BIN, "relay");
  assertEquals(relay.mcp, `${BIN}/linux/qutty-mcp`);
  assertEquals(
    hookCommand(relay),
    "'/mnt/c/Users/Jane Doe/.qutty/bin/linux/qutty-hook' claude",
  );
  assertEquals(codexMcpEntry(relay.mcp).env_vars.includes("WSLENV"), false);
  assertEquals(addHermes(undefined, relay).includes("WSLENV"), false);
});

Deno.test("WSL targets: wsl:<distro>:<agent or shell>, nothing else", () => {
  assertEquals(wslTarget("Ubuntu-24.04", "codex"), "wsl:Ubuntu-24.04:codex");
  assertEquals(parseWslTarget("wsl:Ubuntu:claude"), {
    distro: "Ubuntu",
    what: "claude",
  });
  assertEquals(parseWslTarget("wsl:Debian:bash"), {
    distro: "Debian",
    what: "bash",
  });
  assert(isWslTarget("wsl:Ubuntu:zsh"));
  for (
    const bad of [
      "wsl:Ubuntu:fish",
      "wsl:Ubuntu:powershell",
      "wsl::claude",
      "wsl:-x:claude",
      "wsl:a b:claude",
      "claude",
      "wsl:Ubuntu:claude:x",
    ]
  ) {
    assertEquals(parseWslTarget(bad), undefined, bad);
    assertEquals(isWslTarget(bad), false, bad);
  }
});

// ---------------------------------------------------------------------------------------------
// Files inside the distro, and Install
// ---------------------------------------------------------------------------------------------

/** A fake `wsl.exe` that runs {@linkcode WSL_FS_SCRIPT}'s operations on a map. */
function fakeWsl(
  files: Map<string, string>,
  links = new Map<string, string>(),
) {
  const ops: string[] = [];
  const run: WslRun = (args, stdin) => {
    assertEquals(args.slice(0, 7), [
      "-d",
      "Ubuntu",
      "--exec",
      "/bin/sh",
      "-c",
      WSL_FS_SCRIPT,
      "qutty-fs",
    ]);
    const [op, path, mode] = args.slice(7);
    ops.push(`${op} ${path}`);
    const ok = (stdout = "") => Promise.resolve({ code: 0, stdout });
    switch (op) {
      case "read":
        return files.has(path)
          ? ok(files.get(path))
          : Promise.resolve({ code: 3, stdout: "" });
      case "mode":
        return files.has(path)
          ? ok("600\n")
          : Promise.resolve({ code: 3, stdout: "" });
      case "realpath": {
        // `readlink -f`: a link anywhere along the path is followed.
        let real = path;
        for (const [from, to] of links) {
          if (real === from || real.startsWith(`${from}/`)) {
            real = to + real.slice(from.length);
          }
        }
        return ok(`${real}\n`);
      }
      case "remove":
        files.delete(path);
        return ok();
      case "write":
        assert(/^[0-7]{3}$/.test(mode), mode);
        files.set(path, stdin ?? "");
        return ok();
    }
    return Promise.resolve({ code: 2, stdout: "" });
  };
  return {
    run,
    ops,
    writes: () => ops.filter((o) => /^(write|remove) /.test(o)),
  };
}

Deno.test("wslFsArgs: one operation, its path, the mode for a write", () => {
  assertEquals(
    wslFsArgs("Debian", "write", "/home/j/.claude.json", 0o600).slice(7),
    [
      "write",
      "/home/j/.claude.json",
      "600",
    ],
  );
  assertEquals(wslFsArgs("Debian", "read", "/x").slice(0, 2), ["-d", "Debian"]);
  assertEquals(wslFsArgs("Debian", "read", "/x").length, 9);
});

Deno.test("WSL Install: only on the click; the Linux home's files, the /mnt/c relay; Uninstall gives the bytes back", async () => {
  const claudeJson = JSON.stringify({ numStartups: 3 }, null, 2);
  const files = new Map([["/home/jane/.claude.json", claudeJson]]);
  // ~/.codex is a symlink into a dotfiles checkout: the target is edited.
  const links = new Map([["/home/jane/.codex", "/home/jane/dotfiles/codex"]]);
  const wsl = fakeWsl(files, links);
  const fs = wslConfigFs("Ubuntu", wsl.run);
  const state: WslDistroState = {
    distro: "Ubuntu",
    probe: probe({ hermes: true }),
    route: { kind: "interop" },
    shellRoute: { kind: "interop" },
  };

  // Reading the rows writes nothing.
  const rows = await wslIntegrationStatus(fs, state);
  assertEquals(wsl.writes(), []);
  assertEquals(rows.map((r) => r.target), [
    "wsl:Ubuntu:claude",
    "wsl:Ubuntu:codex",
    "wsl:Ubuntu:hermes",
    "wsl:Ubuntu:zsh",
    "wsl:Ubuntu:bash",
  ]);
  assertEquals(rows.map((r) => r.label), [
    "Claude Code (WSL: Ubuntu)",
    "Codex (WSL: Ubuntu)",
    "Hermes Agent (WSL: Ubuntu)",
    "Shell agent (zsh, WSL: Ubuntu)",
    "Shell agent (bash, WSL: Ubuntu)",
  ]);
  assertEquals(rows[2].changes[0].path, "Ubuntu: ~/.hermes/config.yaml");
  assertEquals(rows[0].installed, false);
  assertEquals(rows[0].changes.map((c) => c.path), [
    "Ubuntu: ~/.claude.json",
    "Ubuntu: ~/.claude/settings.json",
  ]);
  assertStringIncludes(
    rows[0].changes[0].adds,
    `"command": "${BIN}/qutty-mcp.exe"`,
  );

  await wslIntegrationChange(fs, state, "claude", true);
  await wslIntegrationChange(fs, state, "codex", true);
  const cj = JSON.parse(files.get("/home/jane/.claude.json")!);
  assertEquals(cj.numStartups, 3);
  assertEquals(cj.mcpServers.qutty.command, `${BIN}/qutty-mcp.exe`);
  const settings = JSON.parse(files.get("/home/jane/.claude/settings.json")!);
  assertEquals(
    settings.hooks.Stop[0].hooks[0].command,
    "'/mnt/c/Users/Jane Doe/.qutty/bin/qutty-hook.exe' claude",
  );
  const toml = files.get("/home/jane/dotfiles/codex/config.toml")!;
  assertStringIncludes(toml, '"WSLENV"');
  // Trust keyed by the config's Linux path, as Codex in the distro sees it.
  assertStringIncludes(toml, "/home/jane/dotfiles/codex/config.toml:stop:0:0");
  // What Install created is recorded in the distro.
  assert(files.has("/home/jane/.qutty/integration.json"));
  const after = await wslIntegrationStatus(fs, state);
  assertEquals(after.map((r) => r.installed), [
    true,
    true,
    false,
    false,
    false,
  ]);

  await wslIntegrationChange(fs, state, "claude", false);
  await wslIntegrationChange(fs, state, "codex", false);
  assertEquals(files.get("/home/jane/.claude.json"), claudeJson);
  assertEquals(files.has("/home/jane/.claude/settings.json"), false);
  assertEquals(files.has("/home/jane/dotfiles/codex/config.toml"), false);
});

Deno.test("WSL rows when the hub cannot be reached: the reason, no Install", async () => {
  const wsl = fakeWsl(new Map());
  const fs = wslConfigFs("Ubuntu", wsl.run);
  const route = wslRoute("Ubuntu", probe({ interop: false }), {
    linuxRelay: true,
  });
  const state: WslDistroState = {
    distro: "Ubuntu",
    probe: probe({ interop: false }),
    route,
    shellRoute: wslShellRoute("Ubuntu", probe({ interop: false })),
  };
  const rows = await wslIntegrationStatus(fs, state);
  assertEquals(rows.map((r) => r.target), [
    "wsl:Ubuntu:claude",
    "wsl:Ubuntu:codex",
    "wsl:Ubuntu:zsh",
    "wsl:Ubuntu:bash",
  ]);
  for (const row of rows) {
    assertStringIncludes(
      row.unavailable ?? "",
      "Not available in this WSL setup",
    );
    assertEquals(row.changes, []);
  }
  for (const what of ["claude", "bash"] as const) {
    await assertRejects(
      () => wslIntegrationChange(fs, state, what, true),
      Error,
      "Not available in this WSL setup",
    );
  }
  assertEquals(wsl.ops, []);
});

Deno.test("WSL rows over the Linux relay say so", async () => {
  const wsl = fakeWsl(new Map());
  const state: WslDistroState = {
    distro: "Ubuntu",
    probe: probe({ interop: false, networking: "mirrored" }),
    route: { kind: "relay" },
    shellRoute: { kind: "tcp" },
  };
  const rows = await wslIntegrationStatus(
    wslConfigFs("Ubuntu", wsl.run),
    state,
  );
  assertStringIncludes(rows[0].note ?? "", "Linux relay");
  assertStringIncludes(rows[0].changes[0].adds, `${BIN}/linux/qutty-mcp`);
});

// ---------------------------------------------------------------------------------------------
// The shell agent inside a distro
// ---------------------------------------------------------------------------------------------

Deno.test("wslShellRoute: interop through the relay; /dev/tcp where the loopback is shared; NAT says why", () => {
  assertEquals(wslShellRoute("Ubuntu", probe()), { kind: "interop" });
  // Interop off: plain TCP on WSL 1 and mirrored WSL 2 (no Linux relay needed).
  assertEquals(
    wslShellRoute("Ubuntu", probe({ interop: false, wsl2: false })),
    { kind: "tcp" },
  );
  assertEquals(
    wslShellRoute("Ubuntu", probe({ interop: false }), {
      networking: "mirrored",
    }),
    { kind: "tcp" },
  );
  // Interop on but no Windows drives: the relay cannot run; mirrored still works.
  assertEquals(
    wslShellRoute("Ubuntu", probe({ bin: undefined, networking: "mirrored" })),
    { kind: "tcp" },
  );
  const nat = wslShellRoute("Ubuntu", probe({ interop: false }));
  const why = nat.kind === "unavailable" ? nat.reason : "";
  assertStringIncludes(why, "Not available in this WSL setup");
  assertStringIncludes(why, "Windows interop is off in Ubuntu");
  assertStringIncludes(why, "networkingMode=mirrored");
  const noDrives = wslShellRoute("Ubuntu", probe({ bin: undefined }));
  assertStringIncludes(
    noDrives.kind === "unavailable" ? noDrives.reason : "",
    "does not mount Windows' drives",
  );
});

Deno.test("wslShellFiles: the plugins and qutty-agent in the distro's ~/.qutty; the relay file for interop only", () => {
  const p = probe();
  const viaRelay = wslShellFiles(p, "interop");
  assertEquals(viaRelay.files.map((f) => [f.path, f.mode.toString(8)]), [
    ["/home/jane/.qutty/bin/qutty-agent", "755"],
    ["/home/jane/.qutty/shell/qutty.zsh", "644"],
    ["/home/jane/.qutty/shell/qutty.bash", "644"],
  ]);
  assertEquals(viaRelay.files[0].text, QUTTY_AGENT_SCRIPT);
  assertEquals(viaRelay.relay, `${BIN}/qutty-hook.exe\n`);
  assertEquals(wslHubRelayFile("/home/jane"), "/home/jane/.qutty/hub-relay");
  assertEquals(wslShellFiles(p, "tcp").relay, undefined);
  // qutty-agent reads the relay file beside its own folder and sends through `send`.
  assertStringIncludes(QUTTY_AGENT_SCRIPT, `"\${0%/*}/../hub-relay"`);
  assertStringIncludes(QUTTY_AGENT_SCRIPT, `"$QUTTY_HUB_RELAY" send "$1"`);
});

Deno.test("WSL shell Install: files copied and the rc line added inside the distro, on the click only", async () => {
  const bashrc = "# ~/.bashrc\nalias ll='ls -l'\n";
  const files = new Map([["/home/jane/.bashrc", bashrc]]);
  const wsl = fakeWsl(files);
  const fs = wslConfigFs("Ubuntu", wsl.run);
  const state: WslDistroState = {
    distro: "Ubuntu",
    probe: probe(),
    route: { kind: "interop" },
    shellRoute: { kind: "interop" },
  };
  const rows = await wslIntegrationStatus(fs, state);
  assertEquals(wsl.writes(), []);
  const bash = rows.find((r) => r.target === "wsl:Ubuntu:bash")!;
  assertEquals(bash.installed, false);
  assertEquals(bash.changes.map((c) => c.path), ["Ubuntu: ~/.bashrc"]);
  // The same rc line as on Linux, with the distro's own copy of the plugin.
  assertStringIncludes(
    bash.changes[0].adds,
    `if [ -n "\${QUTTY_SOCK-}\${QUTTY_HUB-}" ] && [ -r /home/jane/.qutty/shell/qutty.bash ]; then . /home/jane/.qutty/shell/qutty.bash; fi`,
  );
  assertStringIncludes(bash.note ?? "", "Windows relay (interop)");

  await wslIntegrationChange(fs, state, "bash", true);
  assertEquals(
    files.get("/home/jane/.qutty/bin/qutty-agent"),
    QUTTY_AGENT_SCRIPT,
  );
  assertEquals(
    files.get("/home/jane/.qutty/hub-relay"),
    `${BIN}/qutty-hook.exe\n`,
  );
  assert(files.get("/home/jane/.bashrc")!.startsWith(bashrc));
  const after = await wslIntegrationStatus(fs, state);
  assertEquals(
    after.find((r) => r.target === "wsl:Ubuntu:bash")!.installed,
    true,
  );

  // Interop turned off on WSL 1: Install again drops the relay file (plain TCP).
  const tcp: WslDistroState = { ...state, shellRoute: { kind: "tcp" } };
  const stale = (await wslIntegrationStatus(fs, tcp)).find((r) =>
    r.target === "wsl:Ubuntu:bash"
  )!;
  assertEquals(stale.installed, false);
  assertStringIncludes(stale.note ?? "", "Install refreshes");
  await wslIntegrationChange(fs, tcp, "bash", true);
  assertEquals(files.has("/home/jane/.qutty/hub-relay"), false);

  await wslIntegrationChange(fs, tcp, "bash", false);
  assertEquals(files.get("/home/jane/.bashrc"), bashrc);
});

Deno.test("Hermes's messages name the file they are about (Windows, WSL)", () => {
  const broken = "mcp_servers: [unclosed";
  const winPaths = hubPaths("C:\\Users\\Jane Doe");
  const winConfig = "C:\\Users\\Jane Doe\\AppData\\Local\\hermes\\config.yaml";
  let thrown = "";
  try {
    addHermes(broken, winPaths, winConfig);
  } catch (e) {
    thrown = (e as Error).message;
  }
  assertEquals(thrown, `${winConfig} is not valid YAML; fix it first`);
  try {
    addHermes(
      "mcp_servers:\n  qutty:\n    command: x\n",
      wslHubPaths("/home/jane", BIN, "interop"),
      "Ubuntu: ~/.hermes/config.yaml",
    );
  } catch (e) {
    thrown = (e as Error).message;
  }
  assertEquals(
    thrown,
    "Ubuntu: ~/.hermes/config.yaml already configures an MCP server named qutty.",
  );
});

Deno.test({
  name:
    "qutty-agent through ~/.qutty/hub-relay: `send <seconds>` with the line on stdin",
  ignore: posixOnly,
  fn: async () => {
    const dir = await Deno.makeTempDir({ prefix: "qutty-agent-relay-" });
    try {
      Deno.mkdirSync(`${dir}/bin`);
      Deno.writeTextFileSync(`${dir}/bin/qutty-agent`, QUTTY_AGENT_SCRIPT);
      // A stand-in for qutty-hook.exe: records its arguments and stdin, answers a count.
      Deno.writeTextFileSync(
        `${dir}/relay`,
        `#!/bin/sh\nprintf '%s %s\\n' "$1" "$2" > '${dir}/args'\ncat > '${dir}/stdin'\necho 4\n`,
      );
      Deno.chmodSync(`${dir}/relay`, 0o755);
      Deno.writeTextFileSync(`${dir}/hub-relay`, `${dir}/relay\n`);
      const out = await new Deno.Command("bash", {
        args: [`${dir}/bin/qutty-agent`, "--unread"],
        env: {
          QUTTY_HUB: "127.0.0.1:9",
          QUTTY_TILE_TOKEN: "tok",
          QUTTY_SOCK: "",
          QUTTY_HUB_RELAY: "",
        },
        stdout: "piped",
        stderr: "piped",
      }).output();
      assertEquals(new TextDecoder().decode(out.stdout), "4\n");
      assertEquals(Deno.readTextFileSync(`${dir}/args`), "send 1\n");
      assertEquals(
        Deno.readTextFileSync(`${dir}/stdin`),
        '{"qutty":"unread"}\n',
      );
    } finally {
      await Deno.remove(dir, { recursive: true });
    }
  },
});

// ---------------------------------------------------------------------------------------------
// The scripts under a real sh (Linux: GNU stat and readlink)
// ---------------------------------------------------------------------------------------------

const linuxOnly = Deno.build.os !== "linux";

async function sh(args: string[], stdin?: string) {
  const child = new Deno.Command("/bin/sh", {
    args,
    stdin: stdin === undefined ? "null" : "piped",
    stdout: "piped",
    stderr: "null",
  }).spawn();
  if (stdin !== undefined) {
    const w = child.stdin.getWriter();
    await w.write(new TextEncoder().encode(stdin));
    await w.close();
  }
  const out = await child.output();
  return { code: out.code, stdout: new TextDecoder().decode(out.stdout) };
}

Deno.test({
  name:
    "WSL_FS_SCRIPT under sh: read, write (atomic, with its mode), mode, realpath, remove",
  ignore: linuxOnly,
  fn: async () => {
    const dir = await Deno.makeTempDir({ prefix: "qutty-wslfs-" });
    try {
      // The same argument list wsl.exe would get after `--exec /bin/sh`.
      const run: WslRun = (args, stdin) => sh(args.slice(4), stdin);
      const fs = wslConfigFs("Ubuntu", run);
      const file = `${dir}/a b/.claude.json`;
      assertEquals(await fs.read(file), undefined);
      assertEquals(await fs.mode(file), undefined);
      await fs.write(file, "héllo\n", 0o600);
      assertEquals(await fs.read(file), "héllo\n");
      assertEquals(await fs.mode(file), 0o600);
      Deno.symlinkSync(file, `${dir}/link`);
      assertEquals(await fs.realPath(`${dir}/link`), await Deno.realPath(file));
      assertEquals(
        await fs.realPath(`${dir}/missing/x`),
        `${dir}/missing/x`,
      );
      await fs.remove(file);
      assertEquals(await fs.read(file), undefined);
      assertEquals([...Deno.readDirSync(`${dir}/a b`)], []);
    } finally {
      await Deno.remove(dir, { recursive: true });
    }
  },
});

Deno.test({
  name:
    "WSL_PROBE_SCRIPT under sh: outside WSL it reports a home and no interop",
  ignore: linuxOnly,
  fn: async () => {
    const r = await sh(["-c", WSL_PROBE_SCRIPT, "qutty-probe", WIN_BIN]);
    assertEquals(r.code, 0);
    const p = parseWslProbe(r.stdout);
    assert(p, r.stdout);
    assertEquals(p.home, (Deno.env.get("HOME") ?? "").replace(/\/+$/, ""));
    assertEquals(p.interop, false);
    assertEquals(p.bin, undefined);
  },
});

// ---------------------------------------------------------------------------------------------
// A real WSL (Windows, only where the machine has a distro; GitHub's images have none)
// ---------------------------------------------------------------------------------------------

Deno.test({
  name:
    "WSL (Windows): each distro on this machine is probed, routed and given its rows",
  ignore: windowsOnly,
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const bin = await Deno.makeTempDir({ prefix: "qutty-wsl-bin-" });
    try {
      const distros = new WslDistros(bin, () => false);
      const states = await distros.states();
      if (states.length === 0) {
        console.log(
          "no WSL distro on this machine: the probe, the route and the rows are checked on a " +
            "real PC (docs/windows.md, Test it on a real PC)",
        );
        return;
      }
      for (const s of states) {
        console.log(
          `${s.distro}: ${JSON.stringify(s.probe)} → ${s.route.kind}`,
        );
        assert(s.probe.home.startsWith("/"), s.distro);
        if (s.route.kind === "interop") {
          assertStringIncludes(s.probe.bin ?? "", "qutty-wsl-bin-");
        }
        const run = await distros.fsRunner();
        assert(run);
        // Status only: nothing is written into the distro.
        const rows = await wslIntegrationStatus(wslConfigFs(s.distro, run), s);
        assert(rows.length >= 2);
        for (const row of rows) assert(isWslTarget(row.target), row.target);
      }
    } finally {
      await Deno.remove(bin, { recursive: true }).catch(() => {});
    }
  },
});
