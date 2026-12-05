// The shared Docker sandbox on Windows with Docker Desktop (lib/sandbox/windows.ts and its use in
// lib/sandbox/docker.ts, lib/sandbox/lifecycle.ts, desktop/sandbox.ts, desktop/hub.ts): finding
// docker.exe, the engine's state and its messages, the `-v` binds of Windows paths (spaces, UNC,
// `\\wsl$`), the user the tiles run as, where a tile starts, the hub's address and Linux files
// inside the container. Pure, with a fake docker: no Docker runs here (Windows CI's Docker runs
// Windows containers only; the real-PC check is in docs/windows.md).

import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
  assertThrows,
} from "@std/assert";
import {
  bindSource,
  containerCommand,
  containerShell,
  reservedProjectDir,
  SANDBOX_HUB_DIR,
  sandboxHubFiles,
  sandboxHubPaths,
  WINDOWS_DOCKER_MESSAGES,
  WINDOWS_INFO_ARGS,
  windowsDockerCandidates,
  windowsDockerState,
  windowsProject,
  windowsProjectDir,
  windowsWorkdir,
  WSL_DEFAULT_USER,
  wslMountPath,
} from "../lib/sandbox/windows.ts";
import {
  execArgs,
  keepaliveArgs,
  runArgs,
  sandboxSpec,
  specHash,
} from "../lib/sandbox/docker.ts";
import {
  SandboxController,
  wslCreateMessage,
} from "../lib/sandbox/lifecycle.ts";
import {
  DEFAULT_SANDBOX,
  isProjectPath,
  type SandboxSettings,
  sanitizeSandbox,
} from "../lib/sandbox/settings.ts";
import { DemoDocker } from "../lib/sandbox/demo.ts";
import { hubWiring } from "../lib/hub/wiring.ts";
import { claudeHooksSettings } from "../lib/hub/launch.ts";
import {
  hostUser,
  sandboxFacts,
  sandboxPrepared,
  SandboxService,
} from "../desktop/sandbox.ts";
import { installHubFiles } from "../desktop/hub.ts";
import { hubPaths } from "../lib/hub/launch.ts";
import { fixture } from "./socket_helpers.ts";
import { windowsOnly } from "./os_helpers.ts";

const HOME = "C:\\Users\\Jane Doe";
const QUTTY_SANDBOX = "C:\\Users\\Jane Doe\\.qutty\\sandbox";
const SHARED: SandboxSettings = {
  ...DEFAULT_SANDBOX,
  mode: "shared",
  image: "img",
};

const winFacts = (
  over: Partial<Parameters<typeof sandboxSpec>[1]> = {},
) => ({
  name: "qutty-sandbox-main",
  quttyDir: QUTTY_SANDBOX,
  hostConfigs: [] as string[],
  linux: false,
  windows: true,
  ...over,
});

// --- docker.exe, and the engine ---------------------------------------------------------------

Deno.test("windows sandbox: docker.exe from PATH, then Docker Desktop's folders", () => {
  const env: Record<string, string> = {
    ProgramFiles: "D:\\Apps\\",
    LOCALAPPDATA: "C:\\Users\\Jane Doe\\AppData\\Local",
  };
  assertEquals(windowsDockerCandidates((n) => env[n]), [
    "docker",
    "D:\\Apps\\Docker\\Docker\\resources\\bin\\docker.exe",
    "C:\\Users\\Jane Doe\\AppData\\Local\\Programs\\Docker\\Docker\\resources\\bin\\docker.exe",
    "C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe",
  ]);
  // No variables: PATH, then the default install folder.
  assertEquals(windowsDockerCandidates(() => undefined), [
    "docker",
    "C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe",
  ]);
});

Deno.test("windows sandbox: docker info → usable, not installed, not running, Windows containers", () => {
  assertEquals(WINDOWS_INFO_ARGS, [
    "info",
    "--format",
    "{{.ServerVersion}}|{{.OSType}}",
  ]);
  assertEquals(windowsDockerState({ code: 0, out: "29.1.3|linux\n" }), {
    ok: true,
    version: "29.1.3",
  });
  assertEquals(windowsDockerState(undefined), {
    ok: false,
    message: WINDOWS_DOCKER_MESSAGES.notInstalled,
  });
  // Docker Desktop stopped: the client prints a lone `|` and the pipe error, exit 1.
  assertEquals(
    windowsDockerState({
      code: 1,
      out:
        "|\nerror during connect: open //./pipe/dockerDesktopLinuxEngine: The system cannot find the file specified.\n",
    }),
    { ok: false, message: WINDOWS_DOCKER_MESSAGES.notRunning },
  );
  assertEquals(
    windowsDockerState({ code: 0, out: "28.0.1|windows\n" }),
    { ok: false, message: WINDOWS_DOCKER_MESSAGES.windowsContainers },
  );
  assertStringIncludes(
    WINDOWS_DOCKER_MESSAGES.notRunning,
    "Start Docker Desktop",
  );
  assertStringIncludes(
    WINDOWS_DOCKER_MESSAGES.windowsContainers,
    "Switch to Linux containers",
  );
  assertStringIncludes(
    WINDOWS_DOCKER_MESSAGES.notInstalled,
    "Install Docker Desktop",
  );
});

Deno.test("windows sandbox: the controller's check uses docker info and says why it cannot run", async () => {
  const d = new DemoDocker();
  const ctl = new SandboxController({
    docker: d,
    name: "ctr",
    facts: {
      quttyDir: QUTTY_SANDBOX,
      hostConfigs: [],
      linux: false,
      windows: {},
    },
  });
  ctl.configure(SHARED);
  assertEquals(await ctl.check(), true);
  assert(d.calls.includes("info --format"));
  assertEquals(d.calls.includes("version --format"), false);
  assertEquals(ctl.status().docker, "29.9.2");

  d.osType = "windows";
  assertEquals(await ctl.check(), false);
  assertEquals(ctl.status().phase, "unavailable");
  assertEquals(ctl.status().message, WINDOWS_DOCKER_MESSAGES.windowsContainers);

  d.osType = "linux";
  d.daemon = false;
  await assertRejects(() => ctl.ensure(), Error, "not running");
  assertEquals(ctl.status().message, WINDOWS_DOCKER_MESSAGES.notRunning);

  d.installed = false;
  assertEquals(await ctl.check(), false);
  assertEquals(ctl.status().message, WINDOWS_DOCKER_MESSAGES.notInstalled);

  d.installed = true;
  d.daemon = true;
  assertEquals(await ctl.check(), true);
  assertEquals(ctl.status().phase, "stopped");
});

// --- paths ------------------------------------------------------------------------------------

Deno.test("windows sandbox: project folders, by kind (drive, WSL, share)", () => {
  assertEquals(windowsProject("C:\\Users\\Jane Doe\\src\\my app"), {
    kind: "drive",
    path: "C:\\Users\\Jane Doe\\src\\my app",
  });
  // Forward slashes, doubled separators, a trailing one, the `\\?\` prefix.
  assertEquals(windowsProject("C:/Users/Jane Doe//src/"), {
    kind: "drive",
    path: "C:\\Users\\Jane Doe\\src",
  });
  assertEquals(windowsProject("\\\\?\\D:\\work\\x"), {
    kind: "drive",
    path: "D:\\work\\x",
  });
  // A drive root keeps its separator: `D:` alone is drive-relative (and `-v D::/mnt/d` no mount).
  assertEquals(windowsProject("D:\\"), { kind: "drive", path: "D:\\" });
  assertEquals(windowsProject("d:/"), { kind: "drive", path: "d:\\" });
  assertEquals(windowsProject("\\\\wsl$\\Ubuntu\\home\\jane\\my app"), {
    kind: "wsl",
    distro: "Ubuntu",
    linuxPath: "/home/jane/my app",
  });
  assertEquals(
    windowsProject("\\\\wsl.localhost\\Ubuntu-24.04\\home\\jane\\"),
    {
      kind: "wsl",
      distro: "Ubuntu-24.04",
      linuxPath: "/home/jane",
    },
  );
  assertEquals(windowsProject("//wsl$/Debian/srv/p").kind, "wsl");
  for (
    const share of ["\\\\nas\\projects\\app", "\\\\?\\UNC\\nas\\projects\\app"]
  ) {
    const p = windowsProject(share);
    assertEquals(p.kind, "refused", share);
    assertStringIncludes(
      (p as { message: string }).message,
      "cannot mount a network folder",
    );
  }
});

Deno.test("windows sandbox: settings keep Windows project paths (and still refuse bad ones)", () => {
  for (
    const ok of [
      "C:\\Users\\Jane Doe\\proj",
      "C:/Users/me/proj",
      "\\\\wsl$\\Ubuntu\\home\\me\\proj",
      "\\\\nas\\share\\proj", // refused with a message when the sandbox starts
    ]
  ) assert(isProjectPath(ok), ok);
  for (
    const bad of [
      "C:\\",
      "C:",
      "C:\\a\\..\\b",
      'C:\\a"b',
      "C:\\a:b",
      "C:\\a\nb",
      "C:\\a|b",
    ]
  ) assert(!isProjectPath(bad), bad);
  assertEquals(
    sanitizeSandbox({ project: " C:\\Users\\me\\proj\\ " }).project,
    "C:\\Users\\me\\proj",
  );
  assertEquals(sanitizeSandbox({ project: "C:\\" }).project, "");
  // POSIX paths as before.
  assertEquals(sanitizeSandbox({ project: "/srv/x/" }).project, "/srv/x");
});

Deno.test("windows sandbox: bind sources for docker.exe and for a distro's docker", () => {
  assertEquals(
    wslMountPath("C:\\Users\\Jane Doe\\.qutty\\sandbox"),
    "/mnt/c/Users/Jane Doe/.qutty/sandbox",
  );
  assertEquals(wslMountPath("D:\\"), "/mnt/d");
  // docker.exe: drive paths as they are; a WSL folder cannot be mounted by it.
  assertEquals(bindSource("C:\\a b\\c", undefined), "C:\\a b\\c");
  assertEquals(bindSource("\\\\wsl$\\Ubuntu\\home\\me", undefined), undefined);
  // The distro's docker: its own folders by their Linux path, drives under /mnt.
  assertEquals(bindSource("\\\\wsl$\\Ubuntu\\home\\me", "ubuntu"), "/home/me");
  assertEquals(bindSource("C:\\a b\\c", "Ubuntu"), "/mnt/c/a b/c");
  assertEquals(bindSource("\\\\wsl$\\Debian\\home\\me", "Ubuntu"), undefined);
  assertEquals(bindSource("\\\\nas\\share", "Ubuntu"), undefined);
});

Deno.test("windows sandbox: docker run argv for a project path with spaces", () => {
  const spec = sandboxSpec(
    {
      ...SHARED,
      project: "C:\\Users\\Jane Doe\\src\\my app",
      hostAgentConfigs: true,
    },
    winFacts({ hostConfigs: ["C:\\Users\\Jane Doe\\.claude"] }),
  );
  assertEquals(spec.windows, {});
  assertEquals(spec.user, undefined);
  const args = runArgs(spec);
  assertEquals(args, [
    "run",
    "-d",
    "--init",
    "--name",
    "qutty-sandbox-main",
    "--hostname",
    "qutty-sandbox",
    "--label",
    "org.qutty.sandbox=1",
    "--label",
    `org.qutty.config=${specHash(spec)}`,
    "--user",
    "0:0",
    "-e",
    "HOME=/root",
    "-e",
    "IS_SANDBOX=1",
    "--mount",
    "type=volume,source=qutty-sandbox-home,target=/root",
    "-v",
    "C:\\Users\\Jane Doe\\.qutty\\sandbox:/opt/qutty:ro",
    "-v",
    "C:\\Users\\Jane Doe\\src\\my app:/mnt/c/Users/Jane Doe/src/my app",
    "-v",
    "C:\\Users\\Jane Doe\\.claude:/mnt/host/.claude:ro",
    "-w",
    "/mnt/c/Users/Jane Doe/src/my app",
    "img",
    "sh",
    "-c",
    args[args.length - 3],
    "qutty-sandbox",
    "/opt/qutty/bin",
  ]);
  // The entry script makes `/usr/local/bin` wrappers that run the mounted shims with bash.
  const entry = args[args.length - 3];
  assertStringIncludes(entry, 'exec bash %s "$@"');
  assertStringIncludes(entry, 'chmod 755 "/usr/local/bin/$n"');
  // Read-only project; no project (the home is the start folder); network off.
  const ro = runArgs(
    sandboxSpec({
      ...SHARED,
      project: "D:\\p",
      projectWritable: false,
      network: false,
    }, winFacts()),
  );
  assert(ro.includes("D:\\p:/mnt/d/p:ro"));
  assertEquals(ro.slice(ro.indexOf("--network"), ro.indexOf("--network") + 2), [
    "--network",
    "none",
  ]);
  const none = runArgs(sandboxSpec(SHARED, winFacts()));
  assertEquals(none.filter((a) => a.includes(":/mnt/")), []);
  assertEquals(none[none.indexOf("-w") + 1], "/root");
});

Deno.test("windows sandbox: a WSL project is created through its distro, as the distro's user", () => {
  const spec = sandboxSpec(
    { ...SHARED, project: "\\\\wsl.localhost\\Ubuntu\\home\\jane\\my app" },
    winFacts({ user: { uid: 1000, gid: 1000 } }),
  );
  assertEquals(spec.windows, { distro: "Ubuntu" });
  assertEquals(spec.user, { uid: 1000, gid: 1000 });
  const args = runArgs(spec);
  assert(args.includes("/mnt/c/Users/Jane Doe/.qutty/sandbox:/opt/qutty:ro"));
  assert(args.includes("/home/jane/my app:/home/jane/my app"));
  assert(args.includes("org.qutty.user=1000:1000"));
  assert(
    args.includes("type=volume,source=qutty-sandbox-home,target=/home/qutty"),
  );
  // A network share is refused with why; root's ids are never used.
  assertThrows(
    () => sandboxSpec({ ...SHARED, project: "\\\\nas\\p\\x" }, winFacts()),
    Error,
    "network folder",
  );
  assertEquals(
    sandboxSpec(
      { ...SHARED, project: "\\\\wsl$\\Ubuntu\\srv\\p" },
      winFacts({ user: { uid: 0, gid: 0 } }),
    ).user,
    undefined,
  );
});

Deno.test("windows sandbox: each project has its own, stable place inside", () => {
  // Drive folders in WSL's form (the drive letter in lower case, the rest as given).
  assertEquals(
    windowsProjectDir("C:\\Users\\Jane Doe\\src\\my app"),
    "/mnt/c/Users/Jane Doe/src/my app",
  );
  assertEquals(
    windowsProjectDir("c:/Users/Jane Doe/src/my app/"),
    "/mnt/c/Users/Jane Doe/src/my app",
  );
  assertEquals(windowsProjectDir("D:\\other app"), "/mnt/d/other app");
  // WSL folders at their own Linux path; shares nowhere.
  assertEquals(
    windowsProjectDir("\\\\wsl$\\Ubuntu\\home\\jane\\p"),
    "/home/jane/p",
  );
  assertEquals(windowsProjectDir("\\\\nas\\share\\p"), undefined);
  // Two projects never share a folder (so neither do their agents' sessions).
  const a = runArgs(
    sandboxSpec({ ...SHARED, project: "C:\\src\\a" }, winFacts()),
  );
  const b = runArgs(
    sandboxSpec({ ...SHARED, project: "C:\\src\\b" }, winFacts()),
  );
  assertEquals(a[a.indexOf("-w") + 1], "/mnt/c/src/a");
  assertEquals(b[b.indexOf("-w") + 1], "/mnt/c/src/b");
  // A WSL folder where the sandbox keeps its own things is refused.
  for (
    const dir of [
      "/",
      "/root",
      "/root/p",
      "/home/qutty",
      "/opt",
      "/opt/qutty/x",
      "/mnt",
      "/usr/src",
    ]
  ) assert(reservedProjectDir(dir), dir);
  for (
    const dir of [
      "/home/jane/p",
      "/mnt/c/src",
      "/mnt/h/x",
      "/srv/p",
      "/optional",
    ]
  ) assertEquals(reservedProjectDir(dir), undefined, dir);
  assertThrows(
    () =>
      sandboxSpec(
        { ...SHARED, project: "\\\\wsl$\\Ubuntu\\root\\p" },
        winFacts(),
      ),
    Error,
    "needs for itself",
  );
});

Deno.test("windows sandbox: user mapping — root for drive projects, never getuid on Windows", () => {
  // A drive project ignores any user (Docker Desktop's file sharing owns the files as the user).
  assertEquals(
    sandboxSpec(
      { ...SHARED, project: "C:\\p" },
      winFacts({ user: { uid: 1000, gid: 1000 } }),
    ).user,
    undefined,
  );
  let asked = 0;
  const ids = { uid: () => (asked++, 501), gid: () => (asked++, 20) };
  assertEquals(hostUser("windows", ids), undefined);
  assertEquals(hostUser("darwin", ids), undefined);
  assertEquals(asked, 0);
  assertEquals(hostUser("linux", ids), { uid: 501, gid: 20 });
  // The facts: Windows mounts ~/.qutty\sandbox and has no host user.
  const facts = sandboxFacts({
    os: "windows",
    home: HOME,
    hostConfigs: [],
    user: { uid: 1, gid: 1 },
  });
  assertEquals(facts.quttyDir, QUTTY_SANDBOX);
  assertEquals(facts.linux, false);
  assertEquals(facts.user, undefined);
  assert(facts.windows);
  assertEquals(
    sandboxFacts({ os: "darwin", home: "/Users/me", hostConfigs: [] }),
    { quttyDir: "/Users/me/.qutty", hostConfigs: [], linux: false },
  );
});

Deno.test("windows sandbox: the lifecycle asks the distro for its user once, and creates through WSL", async () => {
  const d = new DemoDocker();
  const asked: string[] = [];
  const ctl = new SandboxController({
    docker: d,
    name: "ctr",
    facts: {
      quttyDir: QUTTY_SANDBOX,
      hostConfigs: [],
      linux: false,
      windows: {
        wslUser: (distro) => {
          asked.push(distro);
          return Promise.resolve({ uid: 1001, gid: 1002 });
        },
      },
    },
  });
  ctl.configure({ ...SHARED, project: "\\\\wsl$\\Ubuntu\\home\\jane\\p" });
  const ready = await ctl.ensure();
  assertEquals(d.wsl, ["Ubuntu"]);
  assertEquals(ready.user, "1001:1002");
  assertEquals(ready.home, "/home/qutty");
  assertEquals(ready.bridge, []);
  assert(d.calls.includes("exec -u")); // the user set up inside
  await ctl.ensure();
  assertEquals(asked, ["Ubuntu"]);
  // The keepalive accepts the console's `keep\r`.
  assertEquals(d.keepalives[0].args, keepaliveArgs("ctr", true));
  assertStringIncludes(d.keepalives[0].args[5], "keep | keep?)");
});

Deno.test("windows sandbox: a drive project is created by docker.exe; an unknown distro user is 1000", async () => {
  const d = new DemoDocker();
  const ctl = new SandboxController({
    docker: d,
    name: "ctr",
    facts: {
      quttyDir: QUTTY_SANDBOX,
      hostConfigs: [],
      linux: false,
      windows: {},
    },
  });
  ctl.configure({ ...SHARED, project: "C:\\Users\\Jane Doe\\p" });
  const ready = await ctl.ensure();
  assertEquals(d.wsl, [undefined]);
  assertEquals(ready.user, undefined);
  assertEquals(ready.home, "/root");
  await ctl.stop();
  // Without a way to ask, a WSL project's tiles run as the first WSL user's ids.
  ctl.configure({ ...SHARED, project: "\\\\wsl$\\Ubuntu\\home\\me" });
  await ctl.restart();
  assertEquals(
    d.container?.user,
    `${WSL_DEFAULT_USER.uid}:${WSL_DEFAULT_USER.gid}`,
  );
  // A share: an error with why, and a stale mark never throws.
  ctl.configure({ ...SHARED, project: "\\\\nas\\p" });
  assertEquals(ctl.status().stale, true);
  await ctl.stop();
  await assertRejects(() => ctl.ensure(), Error, "network folder");
  assertEquals(ctl.status().phase, "error");
});

Deno.test("windows sandbox: a distro without docker says how to turn WSL integration on", () => {
  assertStringIncludes(
    wslCreateMessage("Ubuntu", "exec: docker: not found"),
    "WSL integration for Ubuntu",
  );
  assertEquals(
    wslCreateMessage("Ubuntu", "docker: Error response from daemon: boom"),
    "docker run (in WSL Ubuntu): docker: Error response from daemon: boom",
  );
});

// --- tiles ------------------------------------------------------------------------------------

Deno.test("windows sandbox: where a tile starts, what it runs", () => {
  const project = "C:\\Users\\Jane Doe\\src\\My App";
  const inside = "/mnt/c/Users/Jane Doe/src/My App";
  assertEquals(windowsWorkdir("", "C:\\x", "/root"), "/root");
  assertEquals(windowsWorkdir("\\\\nas\\p", "C:\\x", "/root"), "/root");
  assertEquals(windowsWorkdir(project, undefined, "/root"), inside);
  assertEquals(windowsWorkdir(project, project, "/root"), inside);
  assertEquals(
    windowsWorkdir(project, `${project}\\lib\\x y`, "/root"),
    `${inside}/lib/x y`,
  );
  // Windows compares without case; a sibling with the same prefix is not inside.
  assertEquals(
    windowsWorkdir(project, "c:/users/jane doe/src/my app/Lib", "/root"),
    `${inside}/Lib`,
  );
  assertEquals(windowsWorkdir(project, `${project} 2`, "/root"), inside);
  assertEquals(windowsWorkdir(project, "D:\\elsewhere", "/root"), inside);
  // A container path a sandboxed tile reported is kept.
  assertEquals(
    windowsWorkdir(project, `${inside}/src`, "/root"),
    `${inside}/src`,
  );
  assertEquals(windowsWorkdir(project, "/work/src", "/root"), inside);
  // WSL: `\\wsl$` and `\\wsl.localhost` are the same folder; Linux paths keep their case.
  const wsl = "\\\\wsl$\\Ubuntu\\home\\jane\\p";
  assertEquals(
    windowsWorkdir(
      wsl,
      "\\\\wsl.localhost\\Ubuntu\\home\\jane\\p\\src",
      "/home/qutty",
    ),
    "/home/jane/p/src",
  );
  assertEquals(
    windowsWorkdir(wsl, "\\\\wsl$\\Ubuntu\\home\\jane\\P\\src", "/home/qutty"),
    "/home/jane/p",
  );
  assertEquals(
    windowsWorkdir(wsl, "/home/jane/p/x", "/home/qutty"),
    "/home/jane/p/x",
  );

  assertEquals(containerShell("C:\\Program Files\\Git\\bin\\bash.exe"), "bash");
  assertEquals(
    containerShell("C:\\Program Files\\PowerShell\\7\\pwsh.exe"),
    undefined,
  );
  assertEquals(containerShell("C:\\Windows\\System32\\cmd.exe"), undefined);
  assertEquals(containerShell("wsl:Ubuntu"), undefined);
  assertEquals(containerShell(undefined), undefined);
  assertEquals(
    containerCommand("C:\\Users\\me\\AppData\\Roaming\\npm\\claude.cmd"),
    "claude",
  );
  assertEquals(containerCommand("codex"), "codex");
});

Deno.test("windows sandbox: a tile's docker exec, with the hub on 127.0.0.1 only", async () => {
  const d = new DemoDocker();
  const service = new SandboxService({
    docker: d,
    facts: sandboxFacts({ os: "windows", home: HOME, hostConfigs: [] }),
    dockerPath: () =>
      Promise.resolve(
        "C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe",
      ),
    names: () => "ctr",
  });
  service.controller("main").configure({
    ...SHARED,
    project: "C:\\Users\\Jane Doe\\p",
  });
  const cmd = await service.prepare({
    owner: "main",
    cwd: "C:\\Users\\Jane Doe\\p\\src",
    shell: "C:\\Program Files\\PowerShell\\7\\pwsh.exe",
  });
  // No extra listen address: Docker Desktop forwards host.docker.internal to 127.0.0.1.
  assertEquals(cmd.alsoOn, []);
  assertEquals(cmd.cwd, "/mnt/c/Users/Jane Doe/p/src");
  const argv = cmd.argv(["QUTTY_HUB", "QUTTY_TILE_TOKEN"], []);
  assertEquals(argv.slice(argv.indexOf("ctr")), [
    "ctr",
    "sh",
    "-c",
    "if command -v bash >/dev/null 2>&1; then exec bash -l; fi; exec sh -l",
  ]);
  assert(argv.includes("QUTTY_HUB")); // by name: the token never on a command line
  assertEquals(
    argv.some((a) => /^QUTTY_(HUB|TILE_TOKEN)=/.test(a)),
    false,
  );
  // An agent: its bare name, the hub's flags first.
  const agent = sandboxPrepared(
    "docker.exe",
    { container: "ctr", project: "C:\\p", bridge: [], home: "/root" },
    { owner: "main", agent: { name: "claude.cmd", args: ["--x"] } },
    true,
  );
  const a = agent.argv([], ["--mcp-config", "/opt/qutty/claude-mcp.json"]);
  assertEquals(a.slice(a.indexOf("ctr") + 1), [
    "claude",
    "--mcp-config",
    "/opt/qutty/claude-mcp.json",
    "--x",
  ]);
  // macOS keeps the host shell's name and path-mapped folders.
  const mac = sandboxPrepared(
    "/usr/local/bin/docker",
    { container: "ctr", project: "/Users/me/p", bridge: [], home: "/root" },
    { owner: "main", cwd: "/Users/me/p/src", shell: "/bin/zsh" },
    false,
  );
  assertEquals(mac.cwd, "/Users/me/p/src");
  assertEquals(mac.argv([], []).slice(-2), ["zsh", "-l"]);
  assertEquals(
    execArgs("ctr", { workdir: "/mnt/c/p", envNames: [], command: ["x"] })
      .includes("/mnt/c/p"),
    true,
  );
});

// --- the hub's Linux files --------------------------------------------------------------------

Deno.test("windows sandbox: the hub's wiring inside names /opt/qutty and the /usr/local/bin shims", () => {
  const paths = sandboxHubPaths();
  assertEquals(paths.dir, SANDBOX_HUB_DIR);
  const env = {
    QUTTY_HUB: "host.docker.internal:5000",
    QUTTY_TILE_TOKEN: "t",
    QUTTY_TILE_ID: "pty-1",
  };
  assertEquals(hubWiring("claude", paths, env).args, [
    "--mcp-config",
    "/opt/qutty/claude-mcp.json",
    "--settings",
    "/opt/qutty/claude-hooks.json",
  ]);
  const codex = hubWiring("codex", paths, env).args.join(" ");
  assertStringIncludes(
    codex,
    'mcp_servers.qutty.command="/usr/local/bin/qutty-mcp"',
  );
  assertEquals(codex.includes("\\\\"), false);
  assertStringIncludes(
    claudeHooksSettings(paths),
    '"command": "/usr/local/bin/qutty-hook claude"',
  );
  const files = sandboxHubFiles();
  assertEquals(files.map((f) => f.path), [
    "bin/qutty-mcp",
    "bin/qutty-hook",
    "claude-mcp.json",
    "claude-hooks.json",
    "opencode.json",
    "dsh-qutty.yml",
  ]);
  for (const f of files) {
    assertEquals(f.text.includes("\r"), false, f.path);
    assertEquals(f.text.includes(".exe"), false, f.path);
  }
  assert(files[0].text.startsWith("#!/usr/bin/env bash\n"));
  assertStringIncludes(files[0].text, "/dev/tcp/");
});

Deno.test({
  name:
    "windows sandbox: the hub writes ~/.qutty\\sandbox and wires sandboxed agents to it",
  ignore: windowsOnly,
  async fn() {
    const f = await fixture();
    try {
      await installHubFiles(hubPaths(f.home));
      const dir = `${f.home}\\.qutty\\sandbox`;
      const shim = await Deno.readTextFile(`${dir}\\bin\\qutty-mcp`);
      assertEquals(shim.includes("\r"), false);
      assertStringIncludes(
        await Deno.readTextFile(`${dir}\\claude-mcp.json`),
        "/usr/local/bin/qutty-mcp",
      );
      const { env, args } = f.hub.spawning("pty-9", {
        program: "claude",
        agent: "claude",
        cwd: "/mnt/c/p",
        cols: 80,
        rows: 24,
        sandbox: { alsoOn: [] },
      });
      assert(env.QUTTY_HUB.startsWith("host.docker.internal:"));
      assertEquals(args, [
        "--mcp-config",
        "/opt/qutty/claude-mcp.json",
        "--settings",
        "/opt/qutty/claude-hooks.json",
      ]);
    } finally {
      await f.dispose();
    }
  },
});
