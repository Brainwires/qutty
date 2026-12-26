// Issue #267 — Remote SSH Workspace Host tests:
// - `ssh://<host>/<path>` URI parsing/formatting & host-alias/path injection rejection
// - POSIX shell-quoting & OpenSSH ControlMaster argv safety
// - `RemoteHostPhase` discriminated-union reducer & Unified Host Tree model
// - Full mock-SSH integration tests:
//   1. Remote file tree, read, atomic write (temp + mv), CRUD, Quick Open, Ripgrep + grep fallback, Replace
//   2. Remote Git / SCM (status, diff, stage, commit, log, branches, worktrees) over SshHostTransport
//   3. Remote LSP forwarding over SSH stdio (initialize, diagnostics, hover, definition, graceful shutdown)
//   4. Disconnect mid-edit preserves unsaved local buffer and recovers cleanly on reconnect

import {
  assert,
  assertEquals,
  assertFalse,
  assertMatch,
  assertRejects,
  assertThrows,
} from "@std/assert";
import {
  buildUnifiedHostTree,
  EMPTY_REMOTE_CAPABILITIES,
  formatRemoteSshUri,
  INITIAL_REMOTE_HOST_PHASE,
  isAbsoluteOrRemotePath,
  isDisconnectError,
  isValidRemoteAbsPath,
  isValidRemoteHostAlias,
  parseRemoteCapabilitiesProbe,
  parseRemoteSshUri,
  posixShellJoin,
  posixShellQuote,
  reduceRemoteHost,
  type RemoteHostPhase,
  remoteJoinUri,
  remoteParentUri,
  remoteRelPath,
  remoteTargetFromHost,
} from "../lib/ssh/workspace-host.ts";
import {
  type HostCommandResult,
  type HostStdioProcess,
  HostTransportRegistry,
  parseGrepOutput,
  parseRipgrepJsonOutput,
  RemoteHostDisconnectedError,
  sshWorkspaceControlExitArgv,
  sshWorkspaceExecArgv,
  type TransportCommandRunner,
} from "../desktop/host-transport.ts";
import { EditorService } from "../desktop/editor.ts";
import { PipeProgramRunner, ScmService } from "../desktop/scm.ts";
import { LspService } from "../desktop/lsp.ts";
import { SshService } from "../desktop/ssh.ts";
import {
  encodeLspMessage,
  LspFrameDecoder,
} from "../lib/editor/lsp-protocol.ts";
import { editorTitle } from "../lib/editor/types.ts";
import { repoName, sanitizeScmTile } from "../lib/scm/tile.ts";

const enc = new TextEncoder();
const dec = new TextDecoder();

function toB64(text: string): string {
  const bytes = enc.encode(text);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

// ---------------------------------------------------------------------------------------------
// 1. URI parsing, formatting, and host-alias / path injection rejection
// ---------------------------------------------------------------------------------------------

Deno.test("workspace-host: ssh://<host>/<path> URI parse, format, parent, join, and relPath", () => {
  const parsed = parseRemoteSshUri("ssh://devbox/home/alice/repo");
  assertEquals(parsed, { host: "devbox", remotePath: "/home/alice/repo" });
  assertEquals(
    formatRemoteSshUri("devbox", "/home/alice/repo/"),
    "ssh://devbox/home/alice/repo",
  );
  assertEquals(formatRemoteSshUri("devbox", "/"), "ssh://devbox/");
  assertEquals(parseRemoteSshUri("ssh://devbox/"), {
    host: "devbox",
    remotePath: "/",
  });
  assertEquals(
    parseRemoteSshUri("ssh://alice@10.0.0.8:2222/srv/app"),
    { host: "alice@10.0.0.8:2222", remotePath: "/srv/app" },
  );

  assert(isAbsoluteOrRemotePath("/local/path"));
  assert(isAbsoluteOrRemotePath("ssh://devbox/home/alice/repo"));
  assertFalse(isAbsoluteOrRemotePath("relative/path"));
  assertFalse(isAbsoluteOrRemotePath("ssh://-oProxyCommand=id/tmp"));

  assertEquals(
    remoteParentUri("ssh://devbox/home/alice/repo/src/main.ts"),
    "ssh://devbox/home/alice/repo/src",
  );
  assertEquals(remoteParentUri("ssh://devbox/home"), "ssh://devbox/");
  assertEquals(remoteParentUri("ssh://devbox/"), "ssh://devbox/");

  assertEquals(
    remoteJoinUri("ssh://devbox/home/alice", "repo", "src/main.ts"),
    "ssh://devbox/home/alice/repo/src/main.ts",
  );
  assertEquals(
    remoteRelPath(
      "ssh://devbox/home/alice/repo/src/main.ts",
      "ssh://devbox/home/alice/repo",
    ),
    "src/main.ts",
  );
  assertEquals(
    remoteRelPath(
      "ssh://other/home/alice/repo/src/main.ts",
      "ssh://devbox/home/alice/repo",
    ),
    null,
  );
  assertEquals(remoteTargetFromHost("devbox"), { alias: "devbox" });
  assertEquals(remoteTargetFromHost("alice@10.0.0.8:2222"), {
    user: "alice",
    host: "10.0.0.8",
    port: 2222,
  });

  // Editor & SCM tile helpers format remote URIs cleanly
  assertEquals(
    editorTitle({ path: "ssh://devbox/home/alice/main.ts" }),
    "main.ts (devbox)",
  );
  assertEquals(
    editorTitle({ root: "ssh://devbox/home/alice/repo" }),
    "Editor (devbox)",
  );
  assertEquals(repoName("ssh://devbox/home/alice/qutty"), "qutty (devbox)");
  assertEquals(
    sanitizeScmTile({ root: "ssh://devbox/home/alice/qutty" }),
    { root: "ssh://devbox/home/alice/qutty" },
  );
});

Deno.test("workspace-host: rejects option injection, shell metacharacters, whitespace, NUL, and traversal", () => {
  const maliciousHosts = [
    "",
    "-oProxyCommand=sh",
    "-Jbastion",
    "--version",
    "devbox; rm -rf /",
    "devbox|cat",
    "devbox&id",
    "devbox$(whoami)",
    "devbox`id`",
    "dev box",
    "dev\tbox",
    "dev\nbox",
    "dev\0box",
    "user@-evil",
    "-user@devbox",
    "devbox:99999",
    "devbox:abc",
    "devbox'quote",
    'devbox"quote',
  ];
  for (const h of maliciousHosts) {
    assertFalse(
      isValidRemoteHostAlias(h),
      `host '${JSON.stringify(h)}' must be rejected`,
    );
    assertEquals(parseRemoteSshUri(`ssh://${h}/home/alice`), null);
    assertThrows(() => formatRemoteSshUri(h, "/home/alice"));
  }
  assertFalse(isValidRemoteHostAlias("devbox/sub"));
  assertThrows(() => formatRemoteSshUri("devbox/sub", "/home/alice"));

  const badPaths = [
    "",
    "relative/path",
    "/home/../etc/passwd",
    "/home/alice/a\0b",
    "/home/alice/a\nb",
    "/home/alice/a\rb",
  ];
  for (const p of badPaths) {
    assertFalse(
      isValidRemoteAbsPath(p),
      `path '${JSON.stringify(p)}' must be rejected`,
    );
  }
  assertEquals(parseRemoteSshUri("ssh://devbox/home/../etc/passwd"), null);
  assertEquals(parseRemoteSshUri("ssh://devbox/home/a\0b"), null);
  assertThrows(() => remoteJoinUri("ssh://devbox/home/alice", "../etc"));
});

Deno.test("workspace-host: POSIX shell quoting and ControlMaster argv safety", () => {
  assertEquals(posixShellQuote("simple"), "'simple'");
  assertEquals(posixShellQuote("a'b; rm -rf /"), `'a'\\''b; rm -rf /'`);
  assertEquals(
    posixShellQuote("$(whoami) `id` $HOME"),
    `'$(whoami) \`id\` $HOME'`,
  );
  assertThrows(() => posixShellQuote("bad\0arg"));

  assertEquals(
    posixShellJoin(["rg", "--", "foo'bar", "."]),
    `'rg' '--' 'foo'\\''bar' '.'`,
  );

  const argv = sshWorkspaceExecArgv("devbox", "ls -la", {
    controlPath: "/tmp/qutty-%C",
  });
  assert(argv.includes("ControlMaster=auto"));
  assert(argv.includes("ControlPersist=10m"));
  assert(argv.includes("BatchMode=yes"));
  assert(argv.includes("ControlPath=/tmp/qutty-%C"));
  const sep = argv.indexOf("--");
  assert(sep > 0, "must have strict '--' argument separator");
  assertEquals(argv[sep + 1], "devbox");
  assertEquals(argv[sep + 2], "ls -la");

  assertThrows(() => sshWorkspaceExecArgv("-oProxyCommand=id", "true"));

  const exitArgv = sshWorkspaceControlExitArgv("devbox", {
    controlPath: "/tmp/qutty-%C",
  });
  assert(exitArgv !== null);
  assert(exitArgv.includes("-O"));
  assert(exitArgv.includes("exit"));
  assertEquals(exitArgv[exitArgv.indexOf("--") + 1], "devbox");
});

// ---------------------------------------------------------------------------------------------
// 2. RemoteHostPhase reducer, capabilities probe, disconnect classifier, Unified Host Tree
// ---------------------------------------------------------------------------------------------

Deno.test("workspace-host: RemoteHostPhase lifecycle transitions", () => {
  const caps = {
    rg: true,
    git: true,
    python3: true,
    node: false,
    deno: true,
    lspServers: ["deno", "rust-analyzer"],
  };

  let p: RemoteHostPhase = INITIAL_REMOTE_HOST_PHASE;
  assertEquals(p, { kind: "disconnected" });

  p = reduceRemoteHost(p, { type: "connect", host: "devbox" });
  assertEquals(p, { kind: "connecting", host: "devbox", attempt: 1 });

  p = reduceRemoteHost(p, {
    type: "connected",
    host: "devbox",
    remoteHome: "/home/alice",
    capabilities: caps,
    connectedAt: 1000,
  });
  assertEquals(p, {
    kind: "connected",
    host: "devbox",
    remoteHome: "/home/alice",
    capabilities: caps,
    connectedAt: 1000,
  });

  p = reduceRemoteHost(p, {
    type: "connectionLost",
    host: "devbox",
    error: "Broken pipe",
  });
  assertEquals(p, {
    kind: "reconnecting",
    host: "devbox",
    attempt: 1,
    lastError: "Broken pipe",
  });

  p = reduceRemoteHost(p, { type: "reconnect", host: "devbox" });
  assertEquals(p, {
    kind: "reconnecting",
    host: "devbox",
    attempt: 2,
    lastError: "Broken pipe",
  });

  p = reduceRemoteHost(p, {
    type: "connected",
    host: "devbox",
    remoteHome: "/home/alice",
    capabilities: caps,
    connectedAt: 2000,
  });
  assertEquals(p.kind, "connected");
  if (p.kind === "connected") assertEquals(p.connectedAt, 2000);

  p = reduceRemoteHost(p, {
    type: "error",
    host: "devbox",
    message: "Permission denied",
  });
  assertEquals(p, {
    kind: "error",
    host: "devbox",
    message: "Permission denied",
  });

  p = reduceRemoteHost(p, { type: "disconnect" });
  assertEquals(p, { kind: "disconnected" });
});

Deno.test("workspace-host: capabilities probe parser, disconnect detector, and Unified Host Tree", () => {
  const parsed = parseRemoteCapabilitiesProbe([
    "HOME=/home/alice",
    "TOOL=rg",
    "TOOL=git",
    "TOOL=deno",
    "LSP=deno",
    "LSP=rust-analyzer",
    "LSP=deno",
  ].join("\n"));
  assertEquals(parsed.remoteHome, "/home/alice");
  assertEquals(parsed.capabilities, {
    rg: true,
    git: true,
    python3: false,
    node: false,
    deno: true,
    lspServers: ["deno", "rust-analyzer"],
  });

  assert(isDisconnectError("client_loop: send disconnect: Broken pipe", 255));
  assert(isDisconnectError("Connection reset by peer"));
  assertFalse(isDisconnectError("No such file or directory", 1));

  const tree = buildUnifiedHostTree({
    localHome: "/Users/alice",
    localFolders: ["/Users/alice/local-repo"],
    localAgents: { total: 1, busy: 1, harnesses: ["claude"] },
    sshHosts: [
      {
        alias: "devbox",
        aliases: ["devbox"],
        hostName: "10.0.0.10",
        user: "alice",
        directives: [],
        source: "~/.ssh/config",
        editable: false,
      },
      {
        alias: "staging",
        aliases: ["staging"],
        hostName: "staging.internal",
        directives: [],
        source: "~/.ssh/config",
        editable: false,
      },
    ],
    discoveredHosts: [
      {
        provider: "tailscale",
        alias: "gpu-box",
        hostName: "gpu-box.ts.net",
        tags: ["tailscale"],
        state: "online",
        detail: "Linux · 100.64.0.9",
      },
    ],
    phases: {
      devbox: {
        kind: "connected",
        host: "devbox",
        remoteHome: "/home/alice",
        capabilities: EMPTY_REMOTE_CAPABILITIES,
        connectedAt: 123,
      },
    },
    openRemoteFolders: ["ssh://devbox/home/alice/repo"],
    probes: {
      devbox: {
        target: "devbox",
        reachable: true,
        sessions: [],
        agents: [{ pid: 99, harness: "codex", command: "codex" }],
        checkedAt: 123,
      },
    },
  });

  assertEquals(tree.map((e) => e.id), [
    "local",
    "ssh:devbox",
    "tailscale:gpu-box",
    "ssh:staging",
  ]);
  assertEquals(tree[0].openFolders, ["/Users/alice/local-repo"]);
  assertEquals(tree[1].phase.kind, "connected");
  assertEquals(tree[1].openFolders, ["ssh://devbox/home/alice/repo"]);
  assertEquals(tree[1].agentRollup, {
    total: 1,
    busy: 1,
    harnesses: ["codex"],
  });
  assertEquals(tree[2].kind, "tailscale");
});

// ---------------------------------------------------------------------------------------------
// 3. Mock-SSH Transport Integration Tests:
//    Remote FS + Atomic Write + Quick Open + Ripgrep / Grep Fallback + Replace + Disconnect/Reconnect
// ---------------------------------------------------------------------------------------------

/**
 * Deterministic mock SSH runner simulating a remote Linux host with:
 * - Real POSIX `/bin/sh` execution sandboxed into a temporary directory representing the remote host
 *   (or controlled failures for disconnect / missing `rg` tests!)
 * - Verification that every SSH invocation carries ControlMaster flags and strict `--` separation
 */
function createMockSshRunner(opts: {
  expectedHost: string;
  remoteHome: string;
  failRg?: boolean;
  disconnected?: () => boolean;
  onExec?: (argv: readonly string[], remoteCmd: string) => void;
  onSpawnLsp?: (
    argv: readonly string[],
    remoteCmd: string,
  ) => HostStdioProcess;
}): TransportCommandRunner {
  return {
    async exec(program, args, execOpts = {}): Promise<HostCommandResult> {
      assertEquals(program, "ssh");
      const sep = args.indexOf("--");
      assert(sep > 0, `expected '--' in ssh argv: ${args.join(" ")}`);
      assertEquals(args[sep + 1], opts.expectedHost);
      const remoteCmd = args[sep + 2] ?? "";
      opts.onExec?.(args, remoteCmd);

      // `ssh -O exit`
      if (args.includes("-O") && args.includes("exit")) {
        return { code: 0, stdout: new Uint8Array(0), stderr: "" };
      }

      // Simulated disconnect / network drop
      if (opts.disconnected?.()) {
        return {
          code: 255,
          stdout: new Uint8Array(0),
          stderr: "client_loop: send disconnect: Broken pipe\n",
        };
      }

      // Capabilities probe
      if (remoteCmd.includes('printf "HOME=%s\\n"')) {
        const lines = [
          `HOME=${opts.remoteHome}`,
          ...(opts.failRg ? [] : ["TOOL=rg"]),
          "TOOL=git",
          "TOOL=deno",
          "LSP=deno",
        ];
        return {
          code: 0,
          stdout: enc.encode(lines.join("\n") + "\n"),
          stderr: "",
        };
      }

      // Simulated missing `rg` to test `grep -rn` fallback
      if (opts.failRg && remoteCmd.includes("'rg' '--json'")) {
        return {
          code: 127,
          stdout: new Uint8Array(0),
          stderr: "sh: rg: command not found\n",
        };
      }

      // Simulated `rg --json` when `rg` may not exist locally in CI, or execute via /bin/sh
      if (remoteCmd.includes("'rg' '--json'")) {
        // Check if real `rg` is installed; if not, synthesize `rg --json` from temp dir!
        const hasRg = await new Deno.Command("/bin/sh", {
          args: ["-c", "command -v rg"],
          stdin: "null",
          stdout: "null",
          stderr: "null",
        }).output().then((o) => o.success, () => false);
        if (!hasRg) {
          // Run grep and format as rg --json lines so test is 100% portable even without rg on PATH.
          const cdMatch = /^cd '([^']+)' && /.exec(remoteCmd);
          const root = cdMatch?.[1] ?? opts.remoteHome;
          const grepOut = await new Deno.Command("grep", {
            args: ["-rn", "greetUser", "."],
            cwd: root,
            stdin: "null",
            stdout: "piped",
            stderr: "null",
          }).output();
          const jsonLines: string[] = [];
          for (const line of dec.decode(grepOut.stdout).split("\n")) {
            const m = /^([^:]+):(\d+):(.*)$/.exec(line);
            if (!m) continue;
            const start = Math.max(0, m[3].indexOf("greetUser"));
            jsonLines.push(JSON.stringify({
              type: "match",
              data: {
                path: { text: m[1] },
                line_number: Number(m[2]),
                lines: { text: m[3] + "\n" },
                submatches: [{ start, end: start + 9 }],
              },
            }));
          }
          return {
            code: jsonLines.length > 0 ? 0 : 1,
            stdout: enc.encode(jsonLines.join("\n") + "\n"),
            stderr: "",
          };
        }
      }

      // Run the remote POSIX shell script locally inside the temp directory representing the remote FS!
      const child = new Deno.Command("/bin/sh", {
        args: ["-c", remoteCmd],
        stdin: execOpts.stdin !== undefined ? "piped" : "null",
        stdout: "piped",
        stderr: "piped",
      }).spawn();
      if (execOpts.stdin !== undefined) {
        const w = child.stdin.getWriter();
        const bytes = typeof execOpts.stdin === "string"
          ? enc.encode(execOpts.stdin)
          : execOpts.stdin;
        await w.write(bytes);
        await w.close();
      }
      const out = await child.output();
      return {
        code: out.code,
        stdout: out.stdout,
        stderr: dec.decode(out.stderr),
      };
    },

    spawnStdio(program, args): HostStdioProcess {
      assertEquals(program, "ssh");
      const sep = args.indexOf("--");
      assert(sep > 0);
      assertEquals(args[sep + 1], opts.expectedHost);
      const remoteCmd = args[sep + 2] ?? "";
      if (!opts.onSpawnLsp) {
        throw new Error("Unexpected spawnStdio call");
      }
      return opts.onSpawnLsp(args, remoteCmd);
    },
  };
}

Deno.test({
  name:
    "mock-SSH integration: remote file tree, read, atomic write (temp+mv), CRUD, Quick Open, ripgrep & grep fallback, replace",
  ignore: Deno.build.os === "windows",
  async fn() {
    const remoteRoot = await Deno.makeTempDir({ prefix: "qutty-ssh-ws-" });
    try {
      await Deno.mkdir(`${remoteRoot}/src`, { recursive: true });
      await Deno.mkdir(`${remoteRoot}/node_modules`, { recursive: true });
      await Deno.writeTextFile(
        `${remoteRoot}/node_modules/ignored.ts`,
        "export const greetUser = 0;\n",
      );
      await Deno.writeTextFile(
        `${remoteRoot}/src/main.ts`,
        'import { greetUser } from "./greet.ts";\nexport const out = greetUser("world");\n',
      );
      await Deno.writeTextFile(
        `${remoteRoot}/src/greet.ts`,
        "export function greetUser(name: string): string {\n  return `Hello, ${name}!`;\n}\n",
      );

      let failRg = false;
      const seenCmds: string[] = [];
      const runner = createMockSshRunner({
        expectedHost: "devbox",
        remoteHome: remoteRoot,
        get failRg() {
          return failRg;
        },
        onExec: (argv, cmd) => {
          assert(argv.includes("ControlMaster=auto") || argv.includes("exit"));
          assert(argv.includes("BatchMode=yes"));
          seenCmds.push(cmd);
        },
      });
      const registry = new HostTransportRegistry({
        conn: { controlPath: "/tmp/qutty-t-%C" },
        runner,
      });
      const editor = new EditorService({ transports: registry });
      const ssh = new SshService({
        home: remoteRoot,
        emit: () => {},
        transports: registry,
      });

      // Connect & probe capabilities
      const phase = await ssh.workspaceConnect("devbox");
      assertEquals(phase.kind, "connected");
      if (phase.kind === "connected") {
        assertEquals(phase.remoteHome, remoteRoot);
        assertEquals(phase.capabilities.rg, true);
        assertEquals(phase.capabilities.git, true);
        assert(phase.capabilities.lspServers.includes("deno"));
      }
      assertEquals(ssh.workspaceHosts()["devbox"]?.kind, "connected");

      const rootUri = formatRemoteSshUri("devbox", remoteRoot);
      const mainUri = remoteJoinUri(rootUri, "src/main.ts");

      // Remote file tree (skips node_modules, formats entries as ssh:// URIs)
      const entries = await editor.listDir(rootUri);
      assertEquals(entries.map((e) => e.name), ["src"]);
      assertEquals(entries[0].isDir, true);
      assertEquals(entries[0].path, remoteJoinUri(rootUri, "src"));

      // Remote read
      const readData = await editor.read(mainUri);
      assertEquals(readData.path, mainUri);
      assertEquals(readData.binary, false);
      assertMatch(readData.text ?? "", /greetUser\("world"\)/);

      // Remote atomic write (temp sibling + mv -f)
      const updatedText =
        'import { greetUser } from "./greet.ts";\nexport const out = greetUser("Qutty");\n';
      const writeRes = await editor.write(mainUri, toB64(updatedText));
      assertEquals(writeRes.size, enc.encode(updatedText).byteLength);
      assert(
        seenCmds.some((c) => c.includes(".qutty-tmp-") && c.includes("mv -f")),
        "expected atomic write via sibling temp file + mv -f",
      );
      assertEquals(
        await Deno.readTextFile(`${remoteRoot}/src/main.ts`),
        updatedText,
      );

      // Remote CRUD: createFile, createDir, rename, remove
      const createdDir = remoteJoinUri(rootUri, "docs");
      await editor.createDir(createdDir);
      const createdFile = remoteJoinUri(createdDir, "draft.md");
      await editor.createFile(createdFile);
      const renamedFile = remoteJoinUri(createdDir, "notes.md");
      await editor.rename(createdFile, renamedFile);
      assertEquals((await editor.stat(renamedFile)).exists, true);
      await editor.remove(createdDir);
      assertEquals((await editor.stat(createdDir)).exists, false);

      // Quick Open listFiles (find fallback because no .git yet)
      const files = await editor.listFiles(rootUri);
      assertEquals(files, ["src/greet.ts", "src/main.ts"]);

      // Remote Ripgrep Find-in-Files
      const rgHits = await editor.search(rootUri, "greetUser");
      assert(rgHits.length >= 2, `expected >=2 rg hits, got ${rgHits.length}`);
      assert(rgHits.every((h) => h.path.startsWith("ssh://devbox/")));

      // Remote grep -rn fallback when rg is missing (exit 127)
      failRg = true;
      const grepHits = await editor.search(rootUri, "greetUser");
      assert(grepHits.length >= 2, "expected grep fallback to find matches");
      assert(grepHits.every((h) => h.path.startsWith("ssh://devbox/")));

      // Remote Search & Replace preview + atomic apply
      const preview = await editor.replacePreview(
        rootUri,
        "greetUser",
        "welcomeUser",
      );
      assertEquals(preview.files.length, 2);
      const applyRes = await editor.replaceApply(
        rootUri,
        "greetUser",
        "welcomeUser",
        preview.files.map((f) => f.path),
      );
      assertEquals(applyRes.filesUpdated, 2);
      assertEquals(applyRes.errors, []);
      assertMatch(
        await Deno.readTextFile(`${remoteRoot}/src/main.ts`),
        /welcomeUser/,
      );

      // Disconnect resets phase to disconnected
      const disc = await ssh.workspaceDisconnect("devbox");
      assertEquals(disc, { kind: "disconnected" });

      // Cleanly dispose SshService
      await ssh.dispose();
    } finally {
      await Deno.remove(remoteRoot, { recursive: true }).catch(() => {});
    }
  },
});

// ---------------------------------------------------------------------------------------------
// 4. Mock-SSH Remote Git / SCM Integration Test
// ---------------------------------------------------------------------------------------------

Deno.test({
  name:
    "mock-SSH integration: remote Git status, diff, stage, commit, log, branches, worktrees via ScmService",
  ignore: Deno.build.os === "windows",
  async fn() {
    const remoteRepo = await Deno.makeTempDir({ prefix: "qutty-ssh-git-" });
    const gitEnv = {
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    };
    const runLocalGit = async (args: string[]) => {
      const out = await new Deno.Command("git", {
        args,
        cwd: remoteRepo,
        env: gitEnv,
        stdin: "null",
        stdout: "piped",
        stderr: "piped",
      }).output();
      assert(
        out.success,
        `git ${args.join(" ")} failed: ${dec.decode(out.stderr)}`,
      );
    };

    try {
      await runLocalGit(["init", "-b", "main"]);
      await runLocalGit(["config", "user.name", "Test"]);
      await runLocalGit(["config", "user.email", "test@example.com"]);
      await Deno.writeTextFile(
        `${remoteRepo}/hello.ts`,
        "export const v = 1;\n",
      );
      await runLocalGit(["add", "hello.ts"]);
      await runLocalGit(["commit", "-m", "initial commit"]);

      // Make a working-tree modification and an untracked file on the "remote" repo
      await Deno.writeTextFile(
        `${remoteRepo}/hello.ts`,
        "export const v = 2;\n",
      );
      await Deno.writeTextFile(`${remoteRepo}/extra.txt`, "new file\n");

      const seenGitCmds: string[] = [];
      const runner = createMockSshRunner({
        expectedHost: "devbox",
        remoteHome: remoteRepo,
        onExec: (_argv, cmd) => {
          if (cmd.includes("'git'")) seenGitCmds.push(cmd);
        },
      });
      const registry = new HostTransportRegistry({
        conn: { controlPath: "/tmp/qutty-git-%C" },
        runner,
      });
      const scm = new ScmService({
        runner: new PipeProgramRunner(),
        transports: registry,
      });

      const remoteUri = formatRemoteSshUri("devbox", remoteRepo);
      const fileUri = remoteJoinUri(remoteUri, "hello.ts");

      // repoRoot resolves remote file to remote repo root URI
      const foundRoot = await scm.repoRoot(fileUri);
      assert(foundRoot !== null && foundRoot.startsWith("ssh://devbox/"));

      // status
      const st = await scm.status(remoteUri);
      assertEquals(st.branch.head, "main");
      assert(
        st.changes.some((c) => c.path === "hello.ts" && c.group === "changes"),
      );
      assert(
        st.changes.some((c) =>
          c.path === "extra.txt" && c.group === "untracked"
        ),
      );

      // diff
      const diff = await scm.diff({
        root: remoteUri,
        path: "hello.ts",
        kind: "changes",
      });
      assert(diff !== null);
      assertEquals(diff.newPath, "hello.ts");
      assert(diff.hunks.length >= 1);

      // stage + commit
      const staged = await scm.stage({
        root: remoteUri,
        paths: ["hello.ts", "extra.txt"],
      });
      assertEquals(staged.ok, true);
      const committed = await scm.commit({
        root: remoteUri,
        message: "remote commit over ssh",
        mode: "staged",
      });
      assertEquals(committed.ok, true);

      // log, branches, worktrees
      const commits = await scm.log(remoteUri, 10);
      assertEquals(commits[0]?.subject, "remote commit over ssh");
      const branches = await scm.branches(remoteUri);
      assert(branches.some((b) => b.name === "main" && b.current));
      const wts = await scm.worktrees(remoteUri);
      assert(wts.length >= 1);
      assert(wts[0].path.startsWith("ssh://devbox/"));

      // watch on remote URI returns a clean watch handle without failing
      const watchId = await scm.watch(remoteUri, "test");
      scm.unwatch(watchId);

      // Confirm git commands went through SSH with `-C <remoteRepo>`
      assert(seenGitCmds.length >= 5);
      assert(seenGitCmds.every((c) => c.includes("'-C'")));
    } finally {
      await Deno.remove(remoteRepo, { recursive: true }).catch(() => {});
    }
  },
});

// ---------------------------------------------------------------------------------------------
// 5. Mock-SSH Remote LSP Forwarding Integration Test (stdio JSON-RPC + URI translation + shutdown)
// ---------------------------------------------------------------------------------------------

Deno.test("mock-SSH integration: remote LSP initialize, diagnostics, hover, definition & graceful shutdown over SSH stdio", async () => {
  const receivedMethods: string[] = [];
  let initializedRootUri = "";
  let sawShutdown = false;
  let sawExit = false;

  const createMockLspStdio = (): HostStdioProcess => {
    const clientToServer = new TransformStream<Uint8Array, Uint8Array>();
    const serverToClient = new TransformStream<Uint8Array, Uint8Array>();
    const serverWriter = serverToClient.writable.getWriter();
    let resolveStatus!: (s: { success: boolean; code: number }) => void;
    const status = new Promise<{ success: boolean; code: number }>((r) => {
      resolveStatus = r;
    });
    let done = false;
    const finish = (code = 0) => {
      if (done) return;
      done = true;
      void serverWriter.close().catch(() => {});
      resolveStatus({ success: code === 0, code });
    };

    void (async () => {
      const reader = clientToServer.readable.getReader();
      const decoder = new LspFrameDecoder();
      try {
        while (true) {
          const { value, done: eof } = await reader.read();
          if (eof) break;
          if (!value) continue;
          for (const msg of decoder.push(value)) {
            const method = String(msg.method ?? "");
            receivedMethods.push(method);
            if (method === "initialize") {
              const params = msg.params as { rootUri?: string };
              initializedRootUri = params.rootUri ?? "";
              await serverWriter.write(encodeLspMessage({
                jsonrpc: "2.0",
                id: msg.id,
                result: {
                  capabilities: {
                    hoverProvider: true,
                    definitionProvider: true,
                  },
                },
              }));
            } else if (method === "textDocument/didOpen") {
              const params = msg.params as { textDocument: { uri: string } };
              await serverWriter.write(encodeLspMessage({
                jsonrpc: "2.0",
                method: "textDocument/publishDiagnostics",
                params: {
                  uri: params.textDocument.uri,
                  diagnostics: [
                    {
                      range: {
                        start: { line: 0, character: 6 },
                        end: { line: 0, character: 12 },
                      },
                      severity: 2,
                      message: "Remote lint warning",
                      source: "remote-deno",
                    },
                  ],
                },
              }));
            } else if (method === "textDocument/hover") {
              await serverWriter.write(encodeLspMessage({
                jsonrpc: "2.0",
                id: msg.id,
                result: {
                  contents: {
                    kind: "markdown",
                    value:
                      "```ts\nfunction greetUser(name: string): string\n```",
                  },
                },
              }));
            } else if (method === "textDocument/definition") {
              await serverWriter.write(encodeLspMessage({
                jsonrpc: "2.0",
                id: msg.id,
                result: [
                  {
                    uri: "file:///home/alice/repo/src/greet.ts",
                    range: {
                      start: { line: 0, character: 16 },
                      end: { line: 0, character: 25 },
                    },
                  },
                ],
              }));
            } else if (method === "shutdown") {
              sawShutdown = true;
              await serverWriter.write(encodeLspMessage({
                jsonrpc: "2.0",
                id: msg.id,
                result: null,
              }));
            } else if (method === "exit") {
              sawExit = true;
              finish(0);
              return;
            }
          }
        }
      } catch { /* closed */ }
      finish(0);
    })();

    return {
      stdin: clientToServer.writable,
      stdout: serverToClient.readable,
      status,
      kill: () => finish(0),
    };
  };

  let spawnedRemoteCmd = "";
  const runner: TransportCommandRunner = {
    exec(_program, args) {
      const cmd = args[args.indexOf("--") + 2] ?? "";
      if (cmd.startsWith("command -v -- 'deno'")) {
        return Promise.resolve({
          code: 0,
          stdout: enc.encode("/usr/local/bin/deno\n"),
          stderr: "",
        });
      }
      return Promise.resolve({
        code: 1,
        stdout: new Uint8Array(0),
        stderr: "",
      });
    },
    spawnStdio(program, args) {
      assertEquals(program, "ssh");
      assert(args.includes("ControlMaster=auto"));
      const sep = args.indexOf("--");
      assertEquals(args[sep + 1], "devbox");
      spawnedRemoteCmd = args[sep + 2] ?? "";
      return createMockLspStdio();
    },
  };

  const registry = new HostTransportRegistry({
    conn: { controlPath: "/tmp/qutty-lsp-%C" },
    runner,
  });
  const lsp = new LspService({ transports: registry });

  const rootUri = "ssh://devbox/home/alice/repo";
  const fileUri = "ssh://devbox/home/alice/repo/src/main.ts";
  const code = 'const unused = greetUser("hi");\n';

  const syncRes = await lsp.sync(rootUri, fileUri, code);
  assertEquals(syncRes.available, true);
  assertEquals(syncRes.serverLabel, "deno lsp (devbox)");
  assertEquals(initializedRootUri, "file:///home/alice/repo");
  assertMatch(
    spawnedRemoteCmd,
    /cd '\/home\/alice\/repo' && exec '\/usr\/local\/bin\/deno' 'lsp'/,
  );
  assertEquals(syncRes.diagnostics.length, 1);
  // Diagnostics URI translated back from file:///... to ssh://devbox/...
  assertEquals(syncRes.diagnostics[0].path, fileUri);
  assertEquals(syncRes.diagnostics[0].message, "Remote lint warning");

  const hover = await lsp.hover(rootUri, fileUri, code, 1, 18);
  assert(hover !== null);
  assertMatch(hover.contents, /function greetUser/);

  const defs = await lsp.definition(rootUri, fileUri, code, 1, 18);
  assertEquals(defs, [{
    path: "ssh://devbox/home/alice/repo/src/greet.ts",
    line: 1,
    col: 17,
  }]);

  await lsp.shutdownAll();
  assert(sawShutdown, "expected graceful LSP shutdown request");
  assert(sawExit, "expected graceful LSP exit notification");
  assert(receivedMethods.includes("initialized"));
});

// ---------------------------------------------------------------------------------------------
// 6. Disconnect Mid-Edit Preserves Unsaved Buffer & Recovers Cleanly on Reconnect
// ---------------------------------------------------------------------------------------------

Deno.test({
  name:
    "mock-SSH integration: disconnect mid-edit preserves unsaved buffer and saves cleanly after reconnect",
  ignore: Deno.build.os === "windows",
  async fn() {
    const remoteRoot = await Deno.makeTempDir({ prefix: "qutty-ssh-disc-" });
    try {
      const filePath = `${remoteRoot}/app.ts`;
      const original = "export const version = 1;\n";
      await Deno.writeTextFile(filePath, original);

      let isDown = false;
      const runner = createMockSshRunner({
        expectedHost: "devbox",
        remoteHome: remoteRoot,
        disconnected: () => isDown,
      });
      const registry = new HostTransportRegistry({
        conn: { controlPath: "/tmp/qutty-disc-%C" },
        runner,
      });
      const editor = new EditorService({ transports: registry });
      const ssh = new SshService({
        home: remoteRoot,
        emit: () => {},
        transports: registry,
      });

      // 1. Connect & read remote file into local editor buffer
      assertEquals((await ssh.workspaceConnect("devbox")).kind, "connected");
      const fileUri = formatRemoteSshUri("devbox", filePath);
      const opened = await editor.read(fileUri);
      assertEquals(opened.text, original);

      // 2. User edits buffer locally (unsaved), then SSH drops!
      const localUnsavedBuffer = "export const version = 2;\n// unsaved edit\n";
      isDown = true;

      // 3. Attempt save during disconnect -> fails with RemoteHostDisconnectedError,
      //    transitions phase to `reconnecting`, remote file stays untouched, local buffer is preserved!
      await assertRejects(
        () => editor.write(fileUri, toB64(localUnsavedBuffer)),
        RemoteHostDisconnectedError,
        "Remote host devbox disconnected",
      );
      const phaseDuringOutage = registry.ssh("devbox").phase;
      assertEquals(phaseDuringOutage.kind, "reconnecting");
      assertEquals(await Deno.readTextFile(filePath), original);

      // 4. Network recovers -> user clicks Reconnect -> phase returns to `connected`
      isDown = false;
      const reconnected = await ssh.workspaceConnect("devbox");
      assertEquals(reconnected.kind, "connected");

      // 5. Retry save with preserved local unsaved buffer -> succeeds atomically!
      const saved = await editor.write(fileUri, toB64(localUnsavedBuffer));
      assertEquals(saved.size, enc.encode(localUnsavedBuffer).byteLength);
      assertEquals(await Deno.readTextFile(filePath), localUnsavedBuffer);

      await ssh.dispose();
    } finally {
      await Deno.remove(remoteRoot, { recursive: true }).catch(() => {});
    }
  },
});

// ---------------------------------------------------------------------------------------------
// 7. Standalone parser edge cases (rg --json and grep -rn)
// ---------------------------------------------------------------------------------------------

Deno.test("host-transport: parseRipgrepJsonOutput and parseGrepOutput apply globs and format URIs", () => {
  const rgJson = [
    JSON.stringify({
      type: "match",
      data: {
        path: { text: "./src/a.ts" },
        line_number: 3,
        lines: { text: "  const token = 42;\n" },
        submatches: [{ start: 8, end: 13 }],
      },
    }),
    JSON.stringify({
      type: "match",
      data: {
        path: { text: "./dist/a.js" },
        line_number: 1,
        lines: { text: "const token = 42;\n" },
        submatches: [{ start: 6, end: 11 }],
      },
    }),
  ].join("\n");

  const rgHits = parseRipgrepJsonOutput(
    rgJson,
    (rel) => `ssh://devbox/repo/${rel}`,
    { include: "*.ts" },
  );
  assertEquals(rgHits, [{
    path: "ssh://devbox/repo/src/a.ts",
    line: 3,
    col: 9,
    preview: "const token = 42;",
  }]);

  const grepHits = parseGrepOutput(
    "./src/a.ts:3:  const token = 42;\n./README.md:1:token docs\n",
    "token",
    (rel) => `ssh://devbox/repo/${rel}`,
    { exclude: "*.md" },
  );
  assertEquals(grepHits, [{
    path: "ssh://devbox/repo/src/a.ts",
    line: 3,
    col: 9,
    preview: "const token = 42;",
  }]);
});
