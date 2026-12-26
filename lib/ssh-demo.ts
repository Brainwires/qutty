// The demo backend's SSH half (plain-browser development and the e2e suite): a few hosts as if
// read from `~/.ssh/config` and one saved in qutty.conf, an in-memory save/delete, the real argv
// builder, a fake remote directory tree for the picker, and transfers that tick to 100% on a
// timer. The ssh "session" itself is the demo shell with a remote-looking prompt (see
// `remoteOf` and lib/pty-client.ts).

import type {
  SshCommand,
  SshDownloadArgs,
  SshForwardArgs,
  SshForwardStatus,
  SshHostsResult,
  SshListArgs,
  SshSaveForwardsArgs,
  SshTransferEvent,
  SshTransferStarted,
  SshUploadArgs,
} from "../desktop/ssh.ts";
import {
  type SshHost,
  type SshHostInput,
  type SshTarget,
  targetLabel,
} from "./ssh-config.ts";
import type { RemoteMachineProbe } from "./remote-machines.ts";
import type { SshKeyEntry, SshKeyType } from "./ssh/keys.ts";
import type { DiscoveredHost, KnownHostEntry } from "./ssh/termius.ts";
import {
  INITIAL_REMOTE_HOST_PHASE,
  type RemoteHostCapabilities,
  type RemoteHostPhase,
} from "./ssh/workspace-host.ts";
import {
  remoteBaseName,
  remoteOperandPath,
  sshArgv,
  type SshDirEntry,
  type SshListing,
  type SshRecent,
} from "./ssh-command.ts";
import {
  addForward,
  favoriteText,
  removeForward,
  type SshForward,
} from "./ssh-forward.ts";

const USER_CONFIG = "/Users/demo/.ssh/config";
const QUTTY_CONF = "/Users/demo/.ssh/qutty.conf";

function demoHosts(): SshHost[] {
  return [
    {
      alias: "web-1",
      aliases: ["web-1"],
      hostName: "web-1.example.com",
      user: "deploy",
      identityFile: "~/.ssh/id_ed25519",
      directives: [{ key: "ForwardAgent", value: "yes" }],
      source: USER_CONFIG,
      editable: false,
    },
    {
      alias: "db",
      aliases: ["db", "db-primary"],
      hostName: "10.0.0.5",
      user: "postgres",
      port: 2222,
      proxyJump: "bastion",
      directives: [{ key: "LocalForward", value: "5432 localhost:5432" }],
      source: USER_CONFIG,
      editable: false,
    },
    {
      alias: "prod-api",
      aliases: ["prod-api"],
      hostName: "api.example.com",
      user: "ops",
      directives: [],
      tint: "red",
      tags: ["prod"],
      favorite: true,
      tmux: true,
      forwards: ["L 8080:localhost:80"],
      source: QUTTY_CONF,
      editable: true,
    },
  ];
}

const DEMO_TREE: Record<string, SshDirEntry[]> = {
  "/home/demo": [
    { name: "src", kind: "dir", size: 4096 },
    { name: "notes.md", kind: "file", size: 1480 },
    { name: "backup.tar.gz", kind: "file", size: 52_428_800 },
    { name: "report final.pdf", kind: "file", size: 220_144 },
    { name: "latest", kind: "link", size: 8, target: "notes.md" },
  ],
  "/home/demo/src": [
    { name: "main.rs", kind: "file", size: 3021 },
    { name: "lib.rs", kind: "file", size: 998 },
  ],
};

/** What a `spawn` with `program: "ssh"` stands for: the destination after `--`. */
export function remoteOf(
  args: string[],
): { user: string; host: string } | undefined {
  const dest = args[args.indexOf("--") + 1];
  if (dest === undefined || args.indexOf("--") < 0) return undefined;
  const host = demoHosts().find((h) => h.aliases.includes(dest));
  if (host) return { user: host.user ?? "demo", host: host.hostName ?? dest };
  const at = dest.indexOf("@");
  return at < 0
    ? { user: "demo", host: dest }
    : { user: dest.slice(0, at), host: dest.slice(at + 1) };
}

/** The SSH methods of the demo backend. `emit` delivers transfer events to the page. */
export function createDemoSsh(emit: (event: SshTransferEvent) => void) {
  let hosts = demoHosts();
  let recents: SshRecent[] = [];
  let demoKnownHosts: KnownHostEntry[] = [
    {
      lineNumber: 1,
      hosts: "prod-1.example.com,203.0.113.10",
      hashed: false,
      keyType: "ssh-ed25519",
      keyPreview: "AAAAC3NzaC1lZD…9xDemo01",
    },
    {
      lineNumber: 2,
      hosts: "|1|demoHashSalt==|demoHostHash==",
      hashed: true,
      keyType: "ecdsa-sha2-nistp256",
      keyPreview: "AAAAE2VjZHNhLX…7zDemo02",
    },
  ];
  let nextTransfer = 0;
  const running = new Map<
    string,
    {
      timer: ReturnType<typeof setInterval>;
      seq: number;
      kind: SshTransferEvent["kind"];
    }
  >();

  const find = (alias: string) => hosts.find((h) => h.aliases.includes(alias));
  /** The connections that were opened (their "master" is up), with the forwards added on them. */
  const masters = new Map<string, SshForward[]>();
  const workspacePhases = new Map<string, RemoteHostPhase>();
  const status = (label: string): SshForwardStatus => {
    const active = masters.get(label);
    return { master: active !== undefined, active: [...(active ?? [])] };
  };

  /** A transfer that advances 20% every 150 ms per file, then reports done. */
  const start = (
    kind: SshTransferEvent["kind"],
    files: string[],
  ): SshTransferStarted => {
    const transferId = `demo-transfer-${++nextTransfer}`;
    let index = 0;
    let percent = 0;
    const tick = () => {
      const r = running.get(transferId)!;
      percent = Math.min(100, percent + 20);
      const filesDone = index + (percent === 100 ? 1 : 0);
      const done = filesDone === files.length;
      emit({
        transferId,
        seq: ++r.seq,
        kind,
        file: files[index],
        percent,
        filesDone,
        ...(kind === "upload" ? { fileCount: files.length } : {}),
        done,
      });
      if (percent === 100) {
        index++;
        percent = 0;
      }
      if (done) stop(transferId);
    };
    running.set(transferId, { timer: setInterval(tick, 150), seq: 0, kind });
    return { transferId };
  };
  const stop = (transferId: string) => {
    const r = running.get(transferId);
    if (r) clearInterval(r.timer);
    running.delete(transferId);
    return r;
  };

  return {
    sshHosts(): Promise<SshHostsResult> {
      return Promise.resolve({ hosts: [...hosts], recents: [...recents] });
    },
    sshSaveHost(input: SshHostInput): Promise<SshHost> {
      const previous = find(input.previousAlias ?? input.alias);
      if (previous && !previous.editable) {
        return Promise.reject(new Error("that host is in ~/.ssh/config"));
      }
      const { previousAlias: _, ...fields } = input;
      const saved: SshHost = {
        aliases: [input.alias],
        directives: previous?.directives ?? [],
        // Like qutty.conf: the form does not edit the favourite forwards, a save keeps them.
        ...(previous?.forwards ? { forwards: previous.forwards } : {}),
        ...fields,
        source: QUTTY_CONF,
        editable: true,
      };
      hosts = previous
        ? hosts.map((h) => (h === previous ? saved : h))
        : [...hosts, saved];
      return Promise.resolve(saved);
    },
    sshDeleteHost(alias: string): Promise<void> {
      const host = find(alias);
      if (!host?.editable) return Promise.reject(new Error("no such host"));
      hosts = hosts.filter((h) => h !== host);
      return Promise.resolve();
    },
    sshCommand(target: SshTarget): Promise<SshCommand> {
      const host = "alias" in target ? find(target.alias) : undefined;
      let args: string[];
      try {
        args = sshArgv(
          target,
          { controlPath: "/Users/demo/.ssh/qutty-%C" },
          host ?? {},
        );
      } catch (err) {
        return Promise.reject(err);
      }
      const label = targetLabel(target);
      if (!masters.has(label)) masters.set(label, []);
      recents = [
        { label, target, at: Date.now() },
        ...recents.filter((r) => r.label !== label),
      ];
      return Promise.resolve({
        program: "ssh",
        args,
        label,
        ...(host ? { host } : {}),
      });
    },
    sshUpload(args: SshUploadArgs): Promise<SshTransferStarted> {
      return Promise.resolve(
        start("upload", args.localPaths.map((p) => remoteBaseName(p))),
      );
    },
    sshDownload(args: SshDownloadArgs): Promise<SshTransferStarted> {
      const name = remoteBaseName(args.remotePath);
      return Promise.resolve({
        ...start("download", [name]),
        localPath: `${args.localDir ?? "/Users/demo/Downloads"}/${name}`,
      });
    },
    sshList(args: SshListArgs): Promise<SshListing> {
      const rel = remoteOperandPath(args.path ?? "~");
      const path =
        (rel === ""
          ? "/home/demo"
          : rel.startsWith("/")
          ? rel
          : `/home/demo/${rel}`)
          .replace(/\/+$/, "") || "/";
      const entries = DEMO_TREE[path];
      return entries
        ? Promise.resolve({ path, entries: [...entries] })
        : Promise.reject(new Error("No such file or directory"));
    },
    sshFileOp(args: {
      target: SshTarget;
      op: "mkdir" | "rename" | "remove" | "chmod";
      path: string;
      to?: string;
      isDir?: boolean;
      mode?: string;
    }): Promise<void> {
      const clean = args.path.replace(/\/+$/, "");
      const sep = clean.lastIndexOf("/");
      const parent = sep > 0 ? clean.slice(0, sep) : "/home/demo";
      const name = sep >= 0 ? clean.slice(sep + 1) : clean;
      const list = DEMO_TREE[parent];
      if (!list) return Promise.reject(new Error("No such file or directory"));
      if (args.op === "mkdir") {
        if (!list.some((e) => e.name === name)) {
          list.push({ name, kind: "dir", size: 4096 });
          DEMO_TREE[`${parent}/${name}`] = [];
        }
      } else if (args.op === "remove") {
        const idx = list.findIndex((e) => e.name === name);
        if (idx >= 0) list.splice(idx, 1);
      } else if (args.op === "rename" && args.to) {
        const newName = args.to.replace(/\/+$/, "").split("/").pop() ?? "";
        const item = list.find((e) => e.name === name);
        if (item && newName) item.name = newName;
      }
      return Promise.resolve();
    },
    sshCancel(transferId: string): Promise<void> {
      const r = stop(transferId);
      if (r) {
        emit({
          transferId,
          seq: ++r.seq,
          kind: r.kind,
          percent: 0,
          filesDone: 0,
          done: true,
          error: "cancelled",
        });
      }
      return Promise.resolve();
    },
    sshForwards(target: SshTarget): Promise<SshForwardStatus> {
      return Promise.resolve(status(targetLabel(target)));
    },
    sshProbe(target: SshTarget): Promise<RemoteMachineProbe> {
      const label = targetLabel(target);
      const up = masters.has(label);
      return Promise.resolve({
        target: label,
        reachable: up,
        sessions: up ? [{ name: "qutty", windows: 2, attached: true }] : [],
        agents: up
          ? [{ pid: 4210, harness: "claude", command: "claude --continue" }]
          : [],
        checkedAt: Date.now(),
        ...(up ? {} : { error: "not connected" }),
      });
    },
    sshKeys(): Promise<SshKeyEntry[]> {
      return Promise.resolve([
        {
          name: "id_ed25519",
          privatePath: "/home/demo/.ssh/id_ed25519",
          publicPath: "/home/demo/.ssh/id_ed25519.pub",
          keyType: "ED25519",
          bits: 256,
          fingerprint: "SHA256:demoFingerprint1234",
          comment: "demo@qutty",
          publicKey: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIDemoKey demo@qutty",
          loadedInAgent: true,
        },
      ]);
    },
    sshKeyGen(req: {
      name: string;
      type?: SshKeyType;
      comment?: string;
    }): Promise<SshKeyEntry> {
      const t = (req.type ?? "ed25519").toUpperCase();
      return Promise.resolve({
        name: req.name,
        privatePath: `/home/demo/.ssh/${req.name}`,
        publicPath: `/home/demo/.ssh/${req.name}.pub`,
        keyType: t,
        ...(req.comment ? { comment: req.comment } : {}),
        publicKey: `ssh-${req.type ?? "ed25519"} AAAAC3DemoGenerated ${
          req.comment ?? ""
        }`.trim(),
        loadedInAgent: false,
      });
    },
    sshKnownHosts(): Promise<KnownHostEntry[]> {
      return Promise.resolve([...demoKnownHosts]);
    },
    sshRemoveKnownHost(lineNumber: number): Promise<KnownHostEntry[]> {
      demoKnownHosts = demoKnownHosts
        .filter((k) => k.lineNumber !== lineNumber)
        .map((k, idx) => ({ ...k, lineNumber: idx + 1 }));
      return Promise.resolve([...demoKnownHosts]);
    },
    sshDiscoverHosts(): Promise<
      { hosts: DiscoveredHost[]; providersChecked: string[] }
    > {
      return Promise.resolve({
        providersChecked: ["tailscale", "aws"],
        hosts: [
          {
            provider: "tailscale",
            alias: "mac-studio",
            hostName: "mac-studio.tailnet.ts.net",
            tags: ["tailscale"],
            state: "online",
            detail: "macOS · 100.64.0.12",
          },
          {
            provider: "aws",
            alias: "api-prod-1",
            hostName: "54.198.12.34",
            user: "ec2-user",
            tags: ["aws"],
            state: "running",
            region: "us-east-1a",
            detail: "i-0demo1234",
          },
        ],
      });
    },
    sshSerialPorts(): Promise<string[]> {
      return Promise.resolve(["/dev/cu.usbserial-0001", "/dev/cu.usbmodem101"]);
    },
    sshLocalList(path?: string): Promise<SshListing> {
      const p = !path || path === "~" ? "/Users/demo" : path;
      return Promise.resolve({
        path: p,
        entries: [
          { name: "Documents", kind: "dir", size: 4096 },
          { name: "Downloads", kind: "dir", size: 4096 },
          { name: "deploy.sh", kind: "file", size: 2048 },
          { name: "notes.md", kind: "file", size: 1024 },
        ],
      });
    },
    sshWorkspaceConnect(host: string): Promise<RemoteHostPhase> {
      const capabilities: RemoteHostCapabilities = {
        rg: true,
        git: true,
        python3: true,
        node: true,
        deno: true,
        lspServers: ["deno", "rust-analyzer", "typescript-language-server"],
      };
      const phase: RemoteHostPhase = {
        kind: "connected",
        host,
        remoteHome: "/home/demo",
        capabilities,
        connectedAt: Date.now(),
      };
      workspacePhases.set(host, phase);
      if (!masters.has(host)) masters.set(host, []);
      return Promise.resolve(phase);
    },
    sshWorkspaceDisconnect(host: string): Promise<RemoteHostPhase> {
      workspacePhases.set(host, INITIAL_REMOTE_HOST_PHASE);
      return Promise.resolve(INITIAL_REMOTE_HOST_PHASE);
    },
    sshWorkspaceProbe(host: string): Promise<{
      phase: RemoteHostPhase;
      remoteHome: string;
      capabilities: RemoteHostCapabilities;
    }> {
      const capabilities: RemoteHostCapabilities = {
        rg: true,
        git: true,
        python3: true,
        node: true,
        deno: true,
        lspServers: ["deno", "rust-analyzer"],
      };
      const phase: RemoteHostPhase = {
        kind: "connected",
        host,
        remoteHome: "/home/demo",
        capabilities,
        connectedAt: Date.now(),
      };
      workspacePhases.set(host, phase);
      return Promise.resolve({
        phase,
        remoteHome: "/home/demo",
        capabilities,
      });
    },
    sshWorkspaceHosts(): Promise<Record<string, RemoteHostPhase>> {
      return Promise.resolve(Object.fromEntries(workspacePhases));
    },
    /** Like ssh: no master, no forward; a privileged port is refused the way bind(2) would be. */
    sshForwardAdd(args: SshForwardArgs): Promise<SshForwardStatus> {
      const label = targetLabel(args.target);
      const active = masters.get(label);
      if (!active) {
        return Promise.reject(
          new Error("Control socket connect: No such file or directory"),
        );
      }
      if (args.forward.port < 1024) {
        return Promise.reject(
          new Error(
            `Port forwarding failed: bind ${args.forward.port}: Permission denied`,
          ),
        );
      }
      masters.set(label, addForward(active, args.forward));
      return Promise.resolve(status(label));
    },
    sshForwardCancel(args: SshForwardArgs): Promise<SshForwardStatus> {
      const label = targetLabel(args.target);
      const active = masters.get(label);
      if (active) masters.set(label, removeForward(active, args.forward));
      return Promise.resolve(status(label));
    },
    sshSaveForwards(args: SshSaveForwardsArgs): Promise<SshHost> {
      const host = find(args.alias);
      if (!host?.editable) return Promise.reject(new Error("no such host"));
      const forwards = args.forwards.map(favoriteText);
      const saved: SshHost = { ...host, forwards };
      if (forwards.length === 0) delete saved.forwards;
      hosts = hosts.map((h) => (h === host ? saved : h));
      return Promise.resolve(saved);
    },
    /** Stop every timer (tests). */
    dispose(): void {
      for (const id of [...running.keys()]) stop(id);
    },
  };
}
