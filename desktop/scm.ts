// Source Control, the desktop side: a desktop extension (`scm`) beside `links` and `skins` that
// runs git for the Source Control tile (app/scm-tile.tsx).
//
// How git runs: like every program Qutty starts (desktop/links.ts, desktop/ollama.ts), in a hidden
// PTY of its own `PtyHost`, as an argv (no shell parses anything the page sent). A small
// `/bin/sh` wrapper (lib/scm/run.ts) keeps git's stdout byte-exact (to a file, then base64
// through the terminal) and its stderr on the terminal, where git reports progress. Nothing here
// needs a Deno permission the app does not already have: the PTY path has `run`, and the file
// watch reads.
//
// On Windows there is no `/bin/sh`, and ConPTY rewrites what passes through it, so git runs as a
// plain process with pipes instead (`PipeProgramRunner`, through desktop/run-command.ts): stdout
// byte-exact, stderr streamed for progress, the same no-prompt environment, and
// `GIT_SSH_COMMAND="ssh -o BatchMode=yes"` so an ssh remote fails instead of waiting on a console
// nobody sees. git is found on `PATH` or in Git for Windows' folder; roots are what git reports
// (`C:/src/repo`), untracked files go to the Recycle Bin.
//
// - Reads: status (porcelain v2), diffs, branches, the log, a commit's files and diffs, stashes,
//   worktrees. Writes: stage, unstage, discard (untracked files to the Trash where there is one),
//   apply a hunk's patch, commit, switch or create a branch, stash push / apply / pop / drop,
//   worktree add, fetch / pull / push / sync. Writes on one repository run one at a time.
// - Long operations (fetch, pull, push, sync) stream git's progress line as `progress` events and
//   stop on `cancel`. Credentials are git's: its credential helpers and ssh-agent work, and a
//   question nobody can answer (a passphrase, a password) ends the run with a clear message.
// - `watch`: `Deno.watchFs` on the worktree and its git folder (HEAD, the index, refs), debounced,
//   as `changed` events. A window's watches end when its page reloads.
//
// Every git failure comes back as `{ ok: false, error }` (git's own message), not as a thrown
// error, so the tile can show it.

import { defineDesktopExtension } from "denext/desktop";
import {
  type BlameLine,
  type ForgePr,
  parseGhPrList,
  parsePorcelainBlame,
} from "../lib/scm/blame.ts";
import {
  asValidation,
  type Issue,
  objectSchema,
  optBool,
  optInt,
  optStr,
  str,
  strList,
} from "./schema.ts";
import {
  inspectRepoTaskConfig,
  provisionTaskSpace,
  teardownTaskSpace,
} from "./task-space.ts";
import type {
  ProvisionTaskSpaceRequest,
  TeardownTaskSpaceRequest,
} from "../lib/workspace/task-space.ts";
import { type PtyDataEvent, type PtyExitEvent, PtyHost } from "./pty.ts";
import {
  AUTH_HINT,
  authFailure,
  authPrompt,
  batchSshCommand,
  errorMessage,
  GIT_ENV,
  GIT_FIXED_ARGS,
  parseWrapped,
  progressLine,
  terminalText,
  wrapperArgs,
} from "../lib/scm/run.ts";
import {
  findProgram,
  type ProcessHandle,
  startProcess,
} from "./run-command.ts";
import { moveToRecycleBin } from "./os/win32.ts";
import { hostOs } from "./os/env.ts";
import {
  isAbsolutePath,
  joinLike,
  parentDir,
  toSlashes,
} from "../lib/os-path.ts";
import {
  defaultHostTransports,
  type HostTransportRegistry,
} from "./host-transport.ts";
import {
  formatRemoteSshUri,
  isAbsoluteOrRemotePath,
  parseRemoteSshUri,
  remoteJoinUri,
  remoteParentUri,
} from "../lib/ssh/workspace-host.ts";
import { ensureDir, writeFileAtomic } from "./libc.ts";
import {
  matchWorktreeInclude,
  parseQuttyProjectConfig,
  parseWorktreeInclude,
  sanitizeRelativeRepoPath,
} from "../lib/scm/worktree-include.ts";
import { resolveConflictText } from "../lib/scm/conflicts.ts";
import {
  LOG_FORMAT,
  parseDiff,
  parseLog,
  parseNameStatus,
  parseRefs,
  parseStashes,
  parseStatus,
  parseWorktrees,
  REF_FORMAT,
  STASH_FORMAT,
} from "../lib/scm/parse.ts";
import type {
  CommitFile,
  CommitRequest,
  ConflictSide,
  DiffFile,
  DiffRequest,
  DiscardUntrackedResult,
  PatchRequest,
  PathsRequest,
  RemoteRequest,
  ScmChanged,
  ScmCommit,
  ScmProgress,
  ScmRef,
  ScmResult,
  ScmStash,
  ScmStatus,
  ScmTag,
  ScmWorktree,
  WorktreeAddResult,
  WorktreeRemoveResult,
} from "../lib/scm/types.ts";

const MAX_PATH = 4096;
const MAX_PATHS = 2000;
/** The biggest patch or message the wrapper passes as an argument (well under `ARG_MAX`). */
const MAX_TEXT = 256 * 1024;
const READ_TIMEOUT_MS = 60_000;
const WRITE_TIMEOUT_MS = 120_000;
const REMOTE_TIMEOUT_MS = 15 * 60_000;
const WATCH_DEBOUNCE_MS = 400;

/** One finished run: git's exit code, its output, and why it ended early. */
export interface GitRun {
  code: number;
  stdout: string;
  stderr: string;
  /** Killed by `cancel` (or a timeout). */
  cancelled: boolean;
  /** Ended because it asked for credentials. */
  auth: boolean;
}

/** Options for one run. */
export interface RunOptions {
  stdin?: string;
  timeoutMs?: number;
  /** An id `cancel` can stop it by. */
  opId?: string;
  /** The terminal's text so far, at each output (progress). */
  onOutput?: (text: string) => void;
}

/** Runs a program in a folder (the PTY wrapper; tests may use the same one). */
export interface ProgramRunner {
  run(
    cwd: string,
    program: string,
    args: readonly string[],
    opts?: RunOptions,
  ): Promise<GitRun>;
  cancel(opId: string): void;
}

interface LiveRun {
  text: string;
  /** It asked for credentials (and was ended). */
  asked?: boolean;
  onOutput?: (text: string) => void;
  exit?: PtyExitEvent;
  finish?: (exit: PtyExitEvent) => void;
}

/** Programs in hidden PTYs under the lib/scm/run.ts wrapper. */
export class PtyProgramRunner implements ProgramRunner {
  #host: PtyHost;
  #live = new Map<string, LiveRun>();
  #ops = new Map<string, string>();
  #cancelled = new Set<string>();

  constructor() {
    this.#host = new PtyHost((event, data) => {
      const id = (data as { id: string }).id;
      let live = this.#live.get(id);
      if (!live) this.#live.set(id, live = { text: "" });
      if (event === "data") {
        live.text += (data as PtyDataEvent).data;
        live.onOutput?.(live.text);
        // A question nobody can answer (a passphrase, a password): end the run now.
        if (!live.asked && authPrompt(live.text)) {
          live.asked = true;
          this.#host.kill(id);
        }
      } else {
        live.exit = data as PtyExitEvent;
        live.finish?.(live.exit);
      }
    });
  }

  async run(
    cwd: string,
    program: string,
    args: readonly string[],
    opts: RunOptions = {},
  ): Promise<GitRun> {
    const { id } = await this.#host.spawn(
      {
        cols: 200,
        rows: 24,
        program: "/bin/sh",
        args: wrapperArgs(program, args, opts.stdin),
        cwd,
      },
      { owner: "scm" },
    );
    if (opts.opId) this.#ops.set(opts.opId, id);
    let live = this.#live.get(id);
    if (!live) this.#live.set(id, live = { text: "" });
    live.onOutput = opts.onOutput;
    const current = live;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const exit = await new Promise<PtyExitEvent>((resolve) => {
      if (current.exit) return resolve(current.exit);
      current.finish = resolve;
      timer = setTimeout(() => {
        this.#cancelled.add(id);
        this.#host.kill(id);
      }, opts.timeoutMs ?? READ_TIMEOUT_MS);
    });
    clearTimeout(timer);
    this.#live.delete(id);
    if (opts.opId) this.#ops.delete(opts.opId);
    const cancelled = this.#cancelled.delete(id);
    const out = parseWrapped(current.text);
    const auth = current.asked === true;
    const code = exit.signal ? 128 + exit.signal : exit.exitCode;
    return {
      code: out.complete ? code : code || 1,
      stdout: out.stdout,
      stderr: out.stderr,
      cancelled: cancelled && !auth,
      auth,
    };
  }

  cancel(opId: string): void {
    const id = this.#ops.get(opId);
    if (!id) return;
    this.#cancelled.add(id);
    this.#host.kill(id);
  }
}

/** `Deno.env.get`, undefined without permission. */
function readEnv(name: string): string | undefined {
  try {
    return Deno.env.get(name);
  } catch {
    return undefined;
  }
}

/**
 * Programs as plain processes with pipes (Windows; desktop/run-command.ts): git's stdout byte for
 * byte, its stderr streamed (the progress of `--progress`), stdin the text given, the wrapper's
 * environment (lib/scm/run.ts `GIT_ENV`). There is no terminal, so nothing can ask: ssh gets
 * `BatchMode=yes` (`batchSshCommand`) and fails with a message `authFailure` recognizes.
 */
export class PipeProgramRunner implements ProgramRunner {
  #ops = new Map<string, ProcessHandle>();
  #env: Record<string, string>;

  constructor(env: (name: string) => string | undefined = readEnv) {
    const ssh = batchSshCommand(env);
    this.#env = { ...GIT_ENV, ...(ssh ? { GIT_SSH_COMMAND: ssh } : {}) };
  }

  async run(
    cwd: string,
    program: string,
    args: readonly string[],
    opts: RunOptions = {},
  ): Promise<GitRun> {
    let handle: ProcessHandle;
    try {
      handle = startProcess(program, [...GIT_FIXED_ARGS, ...args], {
        cwd,
        env: this.#env,
        ...(opts.stdin ? { stdin: opts.stdin } : {}),
        timeoutMs: opts.timeoutMs ?? READ_TIMEOUT_MS,
        ...(opts.onOutput ? { onStderr: opts.onOutput } : {}),
      });
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      return {
        code: 127,
        stdout: "",
        stderr: `could not start ${program}: ${why}`,
        cancelled: false,
        auth: false,
      };
    }
    if (opts.opId) this.#ops.set(opts.opId, handle);
    try {
      const r = await handle.done;
      return {
        code: r.killed ? r.code || 1 : r.code,
        stdout: new TextDecoder().decode(r.stdout),
        stderr: terminalText(r.stderr).trim(),
        cancelled: r.killed,
        auth: false,
      };
    } finally {
      if (opts.opId) this.#ops.delete(opts.opId);
    }
  }

  cancel(opId: string): void {
    this.#ops.get(opId)?.kill();
  }
}

/** Where Git for Windows installs `git.exe`'s launcher when `PATH` lacks it. */
function gitWindowsDirs(): string[] {
  const machine = readEnv("ProgramFiles");
  const user = readEnv("LOCALAPPDATA");
  return [
    ...(machine ? [`${machine}\\Git\\cmd`] : []),
    ...(user ? [`${user}\\Programs\\Git\\cmd`] : []),
  ];
}

/** A program on `PATH` (Windows: and git in Git for Windows' folder). */
function findScmProgram(name: string): Promise<string | undefined> {
  return findProgram(
    name,
    name === "git" && hostOs === "windows" ? gitWindowsDirs() : [],
  );
}

/**
 * A path inside the repository: relative, no `..` step out, no option look-alike. On Windows also
 * no backslash and no drive (`C:x`, `C:\x`), which would leave the repository there.
 */
function safeRel(path: string, os: string): boolean {
  if (
    os === "windows" && (path.includes("\\") || /^[A-Za-z]:/.test(path))
  ) return false;
  return path !== "" && !path.startsWith("/") && !path.startsWith("-") &&
    !path.split("/").includes("..");
}

const OID = /^[0-9a-f]{4,64}$/;

/** A failed result from a run. */
function failure(r: GitRun): ScmResult {
  if (r.auth || authFailure(r.stderr)) {
    return { ok: false, auth: true, error: AUTH_HINT };
  }
  if (r.cancelled) return { ok: false, cancelled: true, error: "Cancelled." };
  return { ok: false, error: errorMessage(r.stderr, r.code) };
}

const result = (r: GitRun): ScmResult =>
  r.code === 0 ? { ok: true } : failure(r);

/** Options for {@linkcode ScmService}. */
export interface ScmServiceOptions {
  runner: ProgramRunner;
  /** Look a program up (default: desktop/pty.ts `resolveProgram`). */
  find?: (name: string) => Promise<string | undefined>;
  /** Where `progress` and `changed` events go. */
  emit?: (
    event: "progress" | "changed",
    data: ScmProgress | ScmChanged,
  ) => void;
  /** The OS (default: this one): which Trash command there is. */
  os?: string;
  /** Windows: move absolute paths to the Recycle Bin (default: desktop/os/win32.ts). */
  recycle?: (paths: string[]) => void;
  /** Optional host transport registry for `ssh://<host>/<path>` repositories. */
  transports?: HostTransportRegistry;
}

interface Watch {
  owner: string;
  close(): void;
}

/** The Source Control service (exported for tests, which run real git in temp repositories). */
export class ScmService {
  #runner: ProgramRunner;
  #find: (name: string) => Promise<string | undefined>;
  #emit: NonNullable<ScmServiceOptions["emit"]>;
  #os: string;
  #recycle: (paths: string[]) => void;
  #transports: HostTransportRegistry;
  #git: Promise<string | undefined> | undefined;
  #queues = new Map<string, Promise<unknown>>();
  #watches = new Map<string, Watch>();
  #nextWatch = 0;

  constructor(opts: ScmServiceOptions) {
    this.#runner = opts.runner;
    this.#find = opts.find ?? findScmProgram;
    this.#emit = opts.emit ?? (() => {});
    this.#os = opts.os ?? Deno.build.os;
    this.#recycle = opts.recycle ?? moveToRecycleBin;
    this.#transports = opts.transports ?? defaultHostTransports;
  }

  /** {@linkcode safeRel} by this OS's rules. */
  #safeRel = (path: string): boolean => safeRel(path, this.#os);

  setEmit(emit: NonNullable<ScmServiceOptions["emit"]>): void {
    this.#emit = emit;
  }

  async #gitPath(): Promise<string> {
    const found = await (this.#git ??= this.#find("git"));
    if (!found) {
      this.#git = undefined;
      throw new Error("git is not installed");
    }
    return found;
  }

  /** Run git in `root` (local path or `ssh://<host>/<remoteRepo>`). */
  async git(
    root: string,
    args: readonly string[],
    opts: RunOptions = {},
  ): Promise<GitRun> {
    if (opts.stdin && opts.stdin.length > MAX_TEXT) {
      throw new Error("the change is too big to apply from here");
    }
    const remote = parseRemoteSshUri(root);
    if (remote) {
      return await this.#transports.ssh(remote.host).runGit(root, args, {
        ...(opts.stdin !== undefined ? { stdin: opts.stdin } : {}),
        timeoutMs: opts.timeoutMs ?? READ_TIMEOUT_MS,
      });
    }
    return await this.#runner.run(root, await this.#gitPath(), args, {
      timeoutMs: READ_TIMEOUT_MS,
      ...opts,
    });
  }

  /** git's stdout, or a thrown error with its message. */
  async #read(root: string, args: readonly string[]): Promise<string> {
    const r = await this.git(root, args);
    if (r.code !== 0) throw new Error(failure(r).error);
    return r.stdout;
  }

  /** Writes to one repository, one at a time. */
  #serial<T>(root: string, work: () => Promise<T>): Promise<T> {
    const prev = this.#queues.get(root) ?? Promise.resolve();
    const next = prev.then(work, work);
    const tail = next.catch(() => {});
    this.#queues.set(root, tail);
    void tail.then(() => {
      if (this.#queues.get(root) === tail) this.#queues.delete(root);
    });
    return next;
  }

  #write(
    root: string,
    args: readonly string[],
    opts: RunOptions = {},
  ): Promise<ScmResult> {
    return this.#serial(
      root,
      async () =>
        result(
          await this.git(root, args, { timeoutMs: WRITE_TIMEOUT_MS, ...opts }),
        ),
    );
  }

  async repoRoot(path: string): Promise<string | null> {
    const remote = parseRemoteSshUri(path);
    if (remote) {
      let dir = path;
      try {
        const st = await this.#transports.ssh(remote.host).stat(path);
        if (!st.exists) return null;
        if (!st.isDir) dir = remoteParentUri(path);
      } catch {
        return null;
      }
      const r = await this.git(dir, ["rev-parse", "--show-toplevel"]);
      const top = r.code === 0 ? r.stdout.trim() : "";
      return top ? formatRemoteSshUri(remote.host, top) : null;
    }
    let dir = path;
    try {
      const s = await Deno.stat(path);
      if (!s.isDirectory) dir = parentDir(path);
    } catch {
      return null;
    }
    const r = await this.git(dir, ["rev-parse", "--show-toplevel"]);
    return r.code === 0 && r.stdout.trim() ? r.stdout.trim() : null;
  }

  async status(root: string): Promise<ScmStatus> {
    const out = await this.#read(root, [
      "status",
      "--porcelain=v2",
      "-z",
      "--branch",
      "--untracked-files=all",
    ]);
    return parseStatus(root, out);
  }

  async diff(req: DiffRequest): Promise<DiffFile | null> {
    if (!this.#safeRel(req.path)) {
      throw new Error("not a path in the repository");
    }
    const base = ["diff", "--no-color", "--no-ext-diff"];
    const args = req.kind === "staged"
      ? [...base, "--cached", "-M", "--", req.path]
      : req.kind === "changes"
      ? [...base, "--", req.path]
      : [...base, "--no-index", "--", "/dev/null", req.path];
    const r = await this.git(req.root, args);
    // `--no-index` exits 1 when the files differ, which they always do.
    if (r.code !== 0 && !(req.kind === "untracked" && r.code === 1)) {
      throw new Error(failure(r).error);
    }
    return parseDiff(r.stdout)[0] ?? null;
  }

  stage(req: PathsRequest): Promise<ScmResult> {
    return this.#paths(req, ["add", "-A", "--"]);
  }

  unstage(req: PathsRequest): Promise<ScmResult> {
    // A path reset: the index entry goes back to HEAD's (works before the first commit too).
    return this.#paths(req, ["reset", "-q", "--"]);
  }

  discard(req: PathsRequest): Promise<ScmResult> {
    return this.#paths(req, ["restore", "--worktree", "--"]);
  }

  #paths(req: PathsRequest, args: string[]): Promise<ScmResult> {
    if (req.paths.length === 0) return Promise.resolve({ ok: true });
    if (!req.paths.every(this.#safeRel)) {
      return Promise.resolve({
        ok: false,
        error: "not a path in the repository",
      });
    }
    return this.#write(req.root, [...args, ...req.paths]);
  }

  /** The Trash command of this OS, if there is one: macOS 15's `trash`, else GLib's `gio trash`. */
  async #trash(): Promise<string[] | null> {
    const trash = await this.#find("trash");
    if (trash) return [trash];
    if (this.#os === "linux") {
      const gio = await this.#find("gio");
      if (gio) return [gio, "trash"];
    }
    return null;
  }

  async discardUntracked(
    req: PathsRequest & { confirmDelete?: boolean },
  ): Promise<DiscardUntrackedResult> {
    if (!req.paths.every(this.#safeRel)) {
      return { ok: false, error: "not a path in the repository" };
    }
    if (req.confirmDelete) {
      return await this.#write(req.root, [
        "clean",
        "-f",
        "-q",
        "--",
        ...req.paths,
      ]);
    }
    if (parseRemoteSshUri(req.root)) {
      return { ok: false, needsConfirm: true };
    }
    const abs = req.paths.map((p) => `${req.root}/${p}`);
    if (this.#os === "windows") {
      // The Recycle Bin, through the shell (SHFileOperationW): no program to run.
      return await this.#serial(req.root, (): Promise<ScmResult> => {
        try {
          this.#recycle(abs);
          return Promise.resolve({ ok: true });
        } catch (e) {
          return Promise.resolve({
            ok: false,
            error: e instanceof Error ? e.message : String(e),
          });
        }
      });
    }
    const trash = await this.#trash();
    if (!trash) return { ok: false, needsConfirm: true };
    const [program, ...pre] = trash;
    return await this.#serial(req.root, async () =>
      result(
        await this.#runner.run(req.root, program, [...pre, ...abs], {
          timeoutMs: WRITE_TIMEOUT_MS,
        }),
      ));
  }

  applyPatch(req: PatchRequest): Promise<ScmResult> {
    const how = req.action === "stage"
      ? ["--cached"]
      : req.action === "unstage"
      ? ["--cached", "--reverse"]
      : ["--reverse"];
    return this.#write(
      req.root,
      ["apply", ...how, "--whitespace=nowarn", "-"],
      { stdin: req.patch },
    );
  }

  commit(req: CommitRequest): Promise<ScmResult> {
    if (!req.message.trim()) {
      return Promise.resolve({
        ok: false,
        error: "The commit message is empty.",
      });
    }
    return this.#serial(req.root, async () => {
      if (req.stageAll) {
        const add = await this.git(req.root, ["add", "-A"], {
          timeoutMs: WRITE_TIMEOUT_MS,
        });
        if (add.code !== 0) return failure(add);
      }
      const args = ["commit", "-q", "-m", req.message];
      if (req.mode === "all") args.push("-a");
      if (req.amend) args.push("--amend");
      return result(
        await this.git(req.root, args, { timeoutMs: WRITE_TIMEOUT_MS }),
      );
    });
  }

  async lastMessage(root: string): Promise<string> {
    const r = await this.git(root, ["log", "-1", "--format=%B"]);
    return r.code === 0 ? r.stdout.replace(/\n+$/, "") : "";
  }

  async branches(root: string): Promise<ScmRef[]> {
    return parseRefs(
      await this.#read(root, [
        "for-each-ref",
        `--format=${REF_FORMAT}`,
        "refs/heads",
        "refs/remotes",
      ]),
    );
  }

  async checkout(
    req: { root: string; name: string; create?: boolean },
  ): Promise<ScmResult> {
    const check = await this.git(req.root, [
      "check-ref-format",
      "--branch",
      req.name,
    ]);
    if (check.code !== 0 || req.name.startsWith("-")) {
      return { ok: false, error: `"${req.name}" is not a valid branch name.` };
    }
    if (req.create) {
      return await this.#write(req.root, ["switch", "-c", req.name]);
    }
    const refs = await this.branches(req.root);
    const local = refs.some((r) => !r.remote && r.name === req.name);
    if (local) return await this.#write(req.root, ["switch", req.name]);
    if (refs.some((r) => r.remote && r.name === req.name)) {
      // A remote branch: its local twin, created to track it unless it is there already.
      const short = req.name.slice(req.name.indexOf("/") + 1);
      return refs.some((r) => !r.remote && r.name === short)
        ? await this.#write(req.root, ["switch", short])
        : await this.#write(req.root, ["switch", "--track", req.name]);
    }
    return { ok: false, error: `There is no branch "${req.name}".` };
  }

  /** The args of a push: plain with an upstream, else publishing to `origin` (or the only remote). */
  async #pushArgs(root: string): Promise<string[] | ScmResult> {
    const status = await this.status(root);
    if (status.branch.upstream) return ["push", "--progress"];
    if (!status.branch.head) {
      return {
        ok: false,
        error: "HEAD is detached: there is no branch to push.",
      };
    }
    const remotes = (await this.#read(root, ["remote"])).split("\n").filter(
      Boolean,
    );
    const remote = remotes.includes("origin") ? "origin" : remotes[0];
    if (!remote) return { ok: false, error: "This repository has no remote." };
    return ["push", "--progress", "-u", remote, "HEAD"];
  }

  remote(req: RemoteRequest): Promise<ScmResult> {
    const run = async (args: string[]): Promise<ScmResult> =>
      result(
        await this.git(req.root, args, {
          timeoutMs: REMOTE_TIMEOUT_MS,
          opId: req.opId,
          onOutput: (text) => {
            const line = progressLine(text);
            if (line) this.#emit("progress", { opId: req.opId, line });
          },
        }),
      );
    return this.#serial(req.root, async () => {
      if (req.op === "fetch") {
        return await run(["fetch", "--progress", "--prune"]);
      }
      if (req.op === "pull" || req.op === "sync") {
        const pulled = await run(["pull", "--progress"]);
        if (!pulled.ok || req.op === "pull") return pulled;
      }
      const push = await this.#pushArgs(req.root);
      return Array.isArray(push) ? await run(push) : push;
    });
  }

  cancel(opId: string): void {
    this.#runner.cancel(opId);
  }

  async log(root: string, limit: number): Promise<ScmCommit[]> {
    const r = await this.git(root, [
      "log",
      "-z",
      "--topo-order",
      `--format=${LOG_FORMAT}`,
      "-n",
      String(limit),
    ]);
    // A repository with no commit yet has no log.
    return r.code === 0 ? parseLog(r.stdout) : [];
  }

  async commitFiles(root: string, oid: string): Promise<CommitFile[]> {
    if (!OID.test(oid)) throw new Error("not a commit id");
    return parseNameStatus(
      await this.#read(root, [
        "diff-tree",
        "-r",
        "-z",
        "--no-commit-id",
        "--name-status",
        "-M",
        "--root",
        "-m",
        "--first-parent",
        oid,
      ]),
    );
  }

  async commitDiff(
    root: string,
    oid: string,
    path: string,
  ): Promise<DiffFile | null> {
    if (!OID.test(oid)) throw new Error("not a commit id");
    if (!this.#safeRel(path)) throw new Error("not a path in the repository");
    const out = await this.#read(root, [
      "show",
      "--no-color",
      "--no-ext-diff",
      "--format=",
      "-M",
      "-m",
      "--first-parent",
      oid,
      "--",
      path,
    ]);
    return parseDiff(out)[0] ?? null;
  }

  async stashes(root: string): Promise<ScmStash[]> {
    const r = await this.git(root, [
      "stash",
      "list",
      "-z",
      `--format=${STASH_FORMAT}`,
    ]);
    return r.code === 0 ? parseStashes(r.stdout) : [];
  }

  stashPush(
    req: { root: string; message: string; untracked?: boolean },
  ): Promise<ScmResult> {
    const message = req.message.trim() || "Stashed from Qutty";
    const args = ["stash", "push", "-m", message];
    if (req.untracked) args.push("--include-untracked");
    return this.#write(req.root, args);
  }

  stashAction(
    req: {
      root: string;
      ref: string;
      oid: string;
      action: "apply" | "pop" | "drop";
    },
  ): Promise<ScmResult> {
    return this.#serial(req.root, async () => {
      // The stash stack is shared with every other checkout of the repository: act only when
      // `ref` still names the entry the tile showed.
      const at = await this.git(req.root, [
        "rev-parse",
        "-q",
        "--verify",
        req.ref,
      ]);
      if (at.code !== 0 || at.stdout.trim() !== req.oid) {
        return {
          ok: false,
          error:
            "The stash list changed since it was shown. Refresh and try again.",
        };
      }
      return result(
        await this.git(req.root, ["stash", req.action, "-q", req.ref], {
          timeoutMs: WRITE_TIMEOUT_MS,
        }),
      );
    });
  }

  async worktrees(root: string): Promise<ScmWorktree[]> {
    const parsed = parseWorktrees(
      await this.#read(root, ["worktree", "list", "--porcelain"]),
    );
    const remote = parseRemoteSshUri(root);
    if (!remote) return parsed;
    return parsed.map((wt) => ({
      ...wt,
      path: wt.path.startsWith("/")
        ? formatRemoteSshUri(remote.host, wt.path)
        : wt.path,
    }));
  }

  async worktreeAdd(
    req: { root: string; path: string; branch: string; create?: boolean },
  ): Promise<WorktreeAddResult> {
    if (!isAbsoluteOrRemotePath(req.path)) {
      return {
        ok: false,
        error: "The folder must be an absolute path.",
      };
    }
    if (req.branch.startsWith("-")) {
      return { ok: false, error: "Not a branch name." };
    }
    const remoteRoot = parseRemoteSshUri(req.root);
    const remoteTarget = parseRemoteSshUri(req.path);
    const targetPath = remoteRoot
      ? (remoteTarget && remoteTarget.host === remoteRoot.host
        ? remoteTarget.remotePath
        : req.path)
      : req.path;
    const added = await this.#write(
      req.root,
      req.create
        ? ["worktree", "add", "-b", req.branch, targetPath]
        : ["worktree", "add", targetPath, req.branch],
    );
    if (!added.ok) return added;
    if (remoteRoot) return { ok: true };

    const copiedFiles: string[] = [];
    let setupCommands: string[] | undefined;

    // Copy any gitignored/untracked files matching `.worktreeinclude` (e.g. `.env.local`).
    try {
      const includeRaw = await Deno.readTextFile(
        joinLike(req.root, ".worktreeinclude"),
      );
      const rules = parseWorktreeInclude(includeRaw);
      if (rules.length > 0) {
        const listed = await this.git(req.root, [
          "status",
          "--ignored",
          "--porcelain",
          "-z",
          "-uall",
        ]);
        const candidates: string[] = [];
        if (listed.code === 0 && listed.stdout) {
          for (const rec of listed.stdout.split("\0")) {
            if (rec.length < 4) continue;
            const code = rec.slice(0, 2);
            if (code !== "!!" && code !== "??") continue;
            const rel = sanitizeRelativeRepoPath(rec.slice(3));
            if (rel && matchWorktreeInclude(rel, rules)) candidates.push(rel);
            if (candidates.length >= 200) break;
          }
        }
        const MAX_COPY_BYTES = 10 * 1024 * 1024;
        for (const rel of candidates) {
          try {
            const src = joinLike(req.root, rel);
            const st = await Deno.stat(src);
            if (!st.isFile || st.size > MAX_COPY_BYTES) continue;
            const dst = joinLike(req.path, rel);
            const dir = parentDir(dst);
            if (dir) ensureDir(dir, 0o755);
            const bytes = await Deno.readFile(src);
            writeFileAtomic(
              dst,
              bytes,
              st.mode ? (st.mode & 0o777) : 0o644,
            );
            copiedFiles.push(rel);
          } catch {
            // Skip unreadable or race-deleted files without failing worktree creation.
          }
        }
      }
    } catch {
      // No `.worktreeinclude` present: normal worktree creation.
    }

    // Surface `.qutty.json` `worktreeSetup` hooks if configured in the repo.
    try {
      const quttyRaw = await Deno.readTextFile(
        joinLike(req.path, ".qutty.json"),
      );
      const cfg = parseQuttyProjectConfig(quttyRaw);
      if (cfg.worktreeSetup.length > 0) setupCommands = cfg.worktreeSetup;
    } catch {
      // No `.qutty.json` present.
    }

    return {
      ok: true,
      ...(copiedFiles.length > 0 ? { copiedFiles } : {}),
      ...(setupCommands ? { setupCommands } : {}),
    };
  }

  /**
   * `git worktree remove` (the branch stays). A checkout with changes is refused (`dirty`) unless
   * `force`, which the tile asks about first.
   */
  async worktreeRemove(
    req: { root: string; path: string; force?: boolean },
  ): Promise<WorktreeRemoveResult> {
    if (!isAbsoluteOrRemotePath(req.path)) {
      return { ok: false, error: "The folder must be an absolute path." };
    }
    const remoteRoot = parseRemoteSshUri(req.root);
    const remoteTarget = parseRemoteSshUri(req.path);
    const statusTarget = remoteRoot && !remoteTarget && req.path.startsWith("/")
      ? formatRemoteSshUri(remoteRoot.host, req.path)
      : req.path;
    const removePath = remoteRoot
      ? (remoteTarget && remoteTarget.host === remoteRoot.host
        ? remoteTarget.remotePath
        : req.path)
      : req.path;
    if (!req.force) {
      const st = await this.git(statusTarget, ["status", "--porcelain"]);
      if (st.code === 0 && st.stdout.trim() !== "") {
        return {
          ok: false,
          dirty: true,
          error: "The worktree has uncommitted changes.",
        };
      }
    }
    return await this.#write(req.root, [
      "worktree",
      "remove",
      ...(req.force ? ["--force"] : []),
      removePath,
    ]);
  }

  async resolveConflict(
    req: { root: string; path: string; side: ConflictSide },
  ): Promise<ScmResult> {
    if (!this.#safeRel(req.path)) {
      return { ok: false, error: "Not a path in the repository." };
    }
    return await this.#serial(req.root, async () => {
      if (req.side === "ours" || req.side === "theirs") {
        const flag = req.side === "ours" ? "--ours" : "--theirs";
        const co = await this.git(
          req.root,
          ["checkout", flag, "--", req.path],
          {
            timeoutMs: WRITE_TIMEOUT_MS,
          },
        );
        if (co.code !== 0) return result(co);
      } else {
        const remote = parseRemoteSshUri(req.root);
        if (remote) {
          const fullUri = remoteJoinUri(req.root, req.path);
          const transport = this.#transports.ssh(remote.host);
          const data = await transport.readFile(fullUri);
          const { resolved } = resolveConflictText(data.text ?? "", "both");
          await transport.writeFileAtomic(
            fullUri,
            new TextEncoder().encode(resolved),
          );
        } else {
          const full = joinLike(req.root, req.path);
          const raw = await Deno.readTextFile(full);
          const { resolved } = resolveConflictText(raw, "both");
          writeFileAtomic(full, new TextEncoder().encode(resolved), 0o644);
        }
      }
      return result(
        await this.git(req.root, ["add", "--", req.path], {
          timeoutMs: WRITE_TIMEOUT_MS,
        }),
      );
    });
  }

  cherryPick(req: { root: string; oid: string }): Promise<ScmResult> {
    if (!OID.test(req.oid)) {
      return Promise.resolve({ ok: false, error: "Not a commit id." });
    }
    return this.#write(req.root, ["cherry-pick", req.oid]);
  }

  revertCommit(req: { root: string; oid: string }): Promise<ScmResult> {
    if (!OID.test(req.oid)) {
      return Promise.resolve({ ok: false, error: "Not a commit id." });
    }
    return this.#write(req.root, ["revert", "--no-edit", req.oid]);
  }

  reset(
    req: { root: string; oid: string; mode: "soft" | "mixed" },
  ): Promise<ScmResult> {
    if (!OID.test(req.oid)) {
      return Promise.resolve({ ok: false, error: "Not a commit id." });
    }
    return this.#write(req.root, ["reset", `--${req.mode}`, req.oid]);
  }

  mergeBranch(req: { root: string; branch: string }): Promise<ScmResult> {
    if (req.branch.startsWith("-")) {
      return Promise.resolve({ ok: false, error: "Not a branch name." });
    }
    return this.#write(req.root, ["merge", req.branch]);
  }

  rebaseBranch(req: { root: string; branch: string }): Promise<ScmResult> {
    if (req.branch.startsWith("-")) {
      return Promise.resolve({ ok: false, error: "Not a branch name." });
    }
    return this.#write(req.root, ["rebase", req.branch]);
  }

  async tags(root: string): Promise<ScmTag[]> {
    const r = await this.git(root, [
      "for-each-ref",
      "--sort=-creatordate",
      "--format=%(refname:short)%00%(objectname:short)%00%(subject)",
      "refs/tags",
    ]);
    if (r.code !== 0 || !r.stdout.trim()) return [];
    const out: ScmTag[] = [];
    for (const line of r.stdout.split("\n")) {
      if (!line) continue;
      const [name, oid, subject] = line.split("\0");
      if (!name) continue;
      out.push({
        name,
        oid: oid ?? "",
        ...(subject ? { subject } : {}),
      });
    }
    return out;
  }

  createTag(
    req: { root: string; name: string; oid?: string },
  ): Promise<ScmResult> {
    const name = req.name.trim();
    if (!name || name.startsWith("-") || /\s/.test(name)) {
      return Promise.resolve({ ok: false, error: "Invalid tag name." });
    }
    if (req.oid && !OID.test(req.oid)) {
      return Promise.resolve({ ok: false, error: "Not a commit id." });
    }
    return this.#write(
      req.root,
      req.oid ? ["tag", name, req.oid] : ["tag", name],
    );
  }

  deleteTag(req: { root: string; name: string }): Promise<ScmResult> {
    const name = req.name.trim();
    if (!name || name.startsWith("-") || /\s/.test(name)) {
      return Promise.resolve({ ok: false, error: "Invalid tag name." });
    }
    return this.#write(req.root, ["tag", "-d", name]);
  }

  /** Inline `git blame --line-porcelain` for `path` inside `root`. */
  async blame(req: { root: string; path: string }): Promise<BlameLine[]> {
    const rel = req.path.trim();
    if (!rel || rel.startsWith("-") || rel.includes("..")) return [];
    const r = await this.git(req.root, [
      "blame",
      "--line-porcelain",
      "--",
      rel,
    ]);
    if (r.code !== 0) return [];
    return parsePorcelainBlame(r.stdout);
  }

  /** List open pull requests via the official `gh` CLI (if installed and authenticated). */
  async forgePrs(
    root: string,
  ): Promise<{ ok: boolean; prs: ForgePr[]; error?: string }> {
    try {
      const cmd = new Deno.Command("gh", {
        args: [
          "pr",
          "list",
          "--limit",
          "25",
          "--json",
          "number,title,state,url,headRefName,baseRefName,author,isDraft,statusCheckRollup",
        ],
        cwd: root,
        stdout: "piped",
        stderr: "piped",
      });
      const out = await cmd.output();
      const dec = new TextDecoder();
      if (!out.success) {
        return {
          ok: false,
          prs: [],
          error: dec.decode(out.stderr).trim() || "gh pr list failed",
        };
      }
      return { ok: true, prs: parseGhPrList(dec.decode(out.stdout)) };
    } catch (e) {
      return {
        ok: false,
        prs: [],
        error: e instanceof Error
          ? e.message
          : "GitHub CLI (`gh`) not available",
      };
    }
  }

  /** Create a pull request via the official `gh` CLI. */
  async forgeCreatePr(req: {
    root: string;
    title: string;
    body: string;
    base?: string;
    draft?: boolean;
  }): Promise<ScmResult & { url?: string }> {
    const title = req.title.trim();
    if (!title) return { ok: false, error: "Pull request title is required." };
    const args = ["pr", "create", "--title", title, "--body", req.body ?? ""];
    if (req.base?.trim()) args.push("--base", req.base.trim());
    if (req.draft) args.push("--draft");
    try {
      const cmd = new Deno.Command("gh", {
        args,
        cwd: req.root,
        stdout: "piped",
        stderr: "piped",
      });
      const out = await cmd.output();
      const dec = new TextDecoder();
      const stdout = dec.decode(out.stdout).trim();
      const stderr = dec.decode(out.stderr).trim();
      if (!out.success) {
        return { ok: false, error: stderr || stdout || "gh pr create failed" };
      }
      const url = stdout.split(/\s+/).find((s) => /^https?:\/\//.test(s));
      return { ok: true, ...(url ? { url } : {}) };
    } catch (e) {
      return {
        ok: false,
        error: e instanceof Error
          ? e.message
          : "GitHub CLI (`gh`) not available",
      };
    }
  }

  /** Fetch the unified diff for a GitHub PR via the official `gh` CLI. */
  async forgePrDiff(req: {
    root: string;
    number: number;
  }): Promise<{ ok: boolean; diff: string; error?: string }> {
    try {
      const out = await new Deno.Command("gh", {
        args: ["pr", "diff", String(req.number)],
        cwd: req.root,
        stdout: "piped",
        stderr: "piped",
      }).output();
      const dec = new TextDecoder();
      if (!out.success) {
        return {
          ok: false,
          diff: "",
          error: dec.decode(out.stderr).trim() || "gh pr diff failed",
        };
      }
      const raw = dec.decode(out.stdout);
      const bounded = raw.length > 180_000
        ? `${raw.slice(0, 180_000)}\n… [truncated]`
        : raw;
      return { ok: true, diff: bounded };
    } catch (e) {
      return {
        ok: false,
        diff: "",
        error: e instanceof Error
          ? e.message
          : "GitHub CLI (`gh`) not available",
      };
    }
  }

  /** Publish a pull request review (`comment`, `approve`, or `request-changes`) via `gh`. */
  async forgePrReview(req: {
    root: string;
    number: number;
    event: "comment" | "approve" | "request-changes";
    body: string;
  }): Promise<ScmResult> {
    if (req.event !== "approve" && !req.body.trim()) {
      return { ok: false, error: "Review body is required." };
    }
    const flag = req.event === "approve"
      ? "--approve"
      : req.event === "request-changes"
      ? "--request-changes"
      : "--comment";
    const args = ["pr", "review", String(req.number), flag];
    if (req.body.trim()) args.push("--body", req.body.trim());
    try {
      const out = await new Deno.Command("gh", {
        args,
        cwd: req.root,
        stdout: "piped",
        stderr: "piped",
      }).output();
      const dec = new TextDecoder();
      if (!out.success) {
        return {
          ok: false,
          error: dec.decode(out.stderr).trim() || "gh pr review failed",
        };
      }
      return { ok: true };
    } catch (e) {
      return {
        ok: false,
        error: e instanceof Error
          ? e.message
          : "GitHub CLI (`gh`) not available",
      };
    }
  }

  /** Watch `root` and its git folder for `owner`; resolves to the watch's id. */
  async watch(root: string, owner: string): Promise<string> {
    if (parseRemoteSshUri(root)) {
      const id = `w${++this.#nextWatch}`;
      this.#watches.set(id, { owner, close: () => {} });
      return id;
    }
    const gitDir = (await this.git(root, ["rev-parse", "--absolute-git-dir"]))
      .stdout.trim();
    const commonDir = (await this.git(root, [
      "rev-parse",
      "--path-format=absolute",
      "--git-common-dir",
    ])).stdout.trim();
    const dirs = [
      ...new Set([root, gitDir, commonDir].filter(isAbsolutePath)),
    ];
    // Windows: git says `C:/src/repo/.git`, the watcher `C:\src\repo\a.txt`, and the drive's case
    // may differ; compared with slashes, without case.
    const key = this.#os === "windows"
      ? (p: string) => toSlashes(p).toLowerCase()
      : (p: string) => p;
    const [gitKey, commonKey] = [key(gitDir), key(commonDir)];
    const watchers: Deno.FsWatcher[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    const fire = () => {
      clearTimeout(timer);
      timer = setTimeout(
        () => this.#emit("changed", { root }),
        WATCH_DEBOUNCE_MS,
      );
    };
    for (const dir of dirs) {
      try {
        const w = Deno.watchFs(dir, { recursive: true });
        watchers.push(w);
        void (async () => {
          for await (const e of w) {
            if (e.paths.some((p) => watchedPath(key(p), gitKey, commonKey))) {
              fire();
            }
          }
        })().catch(() => {});
      } catch (err) {
        console.warn(`scm: cannot watch ${dir}`, err);
      }
    }
    const id = `w${++this.#nextWatch}`;
    this.#watches.set(id, {
      owner,
      close: () => {
        clearTimeout(timer);
        for (const w of watchers) {
          try {
            w.close();
          } catch { /* closed already */ }
        }
      },
    });
    return id;
  }

  unwatch(id: string): void {
    this.#watches.get(id)?.close();
    this.#watches.delete(id);
  }

  /** End every watch of `owner` (its page reloaded). */
  unwatchOwnedBy(owner: string): void {
    for (const [id, w] of this.#watches) {
      if (w.owner === owner) this.unwatch(id);
    }
  }
}

/**
 * Whether a change at `path` matters: anything in the worktree outside the git folder, and in the
 * git folder only HEAD, the index, refs and the merge / rebase state (not objects, logs, locks).
 */
export function watchedPath(
  path: string,
  gitDir: string,
  commonDir: string,
): boolean {
  for (const dir of [gitDir, commonDir]) {
    if (!dir || (path !== dir && !path.startsWith(`${dir}/`))) continue;
    const rel = path.slice(dir.length + 1);
    if (rel.endsWith(".lock")) return false;
    return /^(HEAD|index|packed-refs|FETCH_HEAD|ORIG_HEAD|MERGE_HEAD|CHERRY_PICK_HEAD|REVERT_HEAD)$/
      .test(rel) || rel.startsWith("refs/") || rel.startsWith("rebase-");
  }
  return !path.split("/").includes(".git");
}

// ---------------------------------------------------------------------------------------------
// The extension
// ---------------------------------------------------------------------------------------------

let service: ScmService | undefined;

type Emit = (event: string, data: unknown) => void;

function getService(ctx: { emit: Emit }): ScmService {
  const emit = (
    event: "progress" | "changed",
    data: ScmProgress | ScmChanged,
  ) => {
    try {
      ctx.emit(event, data);
    } catch (err) {
      console.error("scm: emit failed", err);
    }
  };
  if (!service) {
    service = new ScmService({
      runner: hostOs === "windows"
        ? new PipeProgramRunner()
        : new PtyProgramRunner(),
      emit,
    });
  } else service.setEmit(emit);
  return service;
}

const rootOf = (v: Record<string, unknown>, issues: Issue[]) => {
  const root = str(v, "root", issues, MAX_PATH);
  if (root && !isAbsoluteOrRemotePath(root)) {
    issues.push({
      message: "root must be an absolute path or ssh://<host>/<path> URI",
      path: ["root"],
    });
  }
  return root;
};

const rootInput = objectSchema<{ root: string }>((v, issues) => ({
  root: rootOf(v, issues),
}));

const pathInput = objectSchema<{ path: string }>((v, issues) => ({
  path: str(v, "path", issues, MAX_PATH),
}));

const pathsInput = objectSchema<PathsRequest & { confirmDelete?: boolean }>(
  (v, issues) => {
    const confirmDelete = optBool(v, "confirmDelete", issues);
    return {
      root: rootOf(v, issues),
      paths: strList(v, "paths", issues, MAX_PATHS, MAX_PATH),
      ...(confirmDelete ? { confirmDelete } : {}),
    };
  },
);

function oneOf<T extends string>(
  v: Record<string, unknown>,
  key: string,
  values: readonly T[],
  issues: Issue[],
): T {
  const s = v[key];
  if (typeof s === "string" && (values as readonly string[]).includes(s)) {
    return s as T;
  }
  issues.push({
    message: `${key} must be one of ${values.join(", ")}`,
    path: [key],
  });
  return values[0];
}

const diffInput = objectSchema<DiffRequest>((v, issues) => ({
  root: rootOf(v, issues),
  path: str(v, "path", issues, MAX_PATH),
  kind: oneOf(v, "kind", ["staged", "changes", "untracked"] as const, issues),
}));

const patchInput = objectSchema<PatchRequest>((v, issues) => ({
  root: rootOf(v, issues),
  patch: str(v, "patch", issues, MAX_TEXT),
  action: oneOf(v, "action", ["stage", "unstage", "discard"] as const, issues),
}));

const commitInput = objectSchema<CommitRequest>((v, issues) => {
  const amend = optBool(v, "amend", issues);
  const stageAll = optBool(v, "stageAll", issues);
  return {
    root: rootOf(v, issues),
    message: str(v, "message", issues, MAX_TEXT),
    mode: oneOf(v, "mode", ["staged", "all"] as const, issues),
    ...(amend ? { amend } : {}),
    ...(stageAll ? { stageAll } : {}),
  };
});

const checkoutInput = objectSchema<
  { root: string; name: string; create?: boolean }
>(
  (v, issues) => {
    const create = optBool(v, "create", issues);
    return {
      root: rootOf(v, issues),
      name: str(v, "name", issues, 255),
      ...(create ? { create } : {}),
    };
  },
);

const remoteInput = objectSchema<RemoteRequest>((v, issues) => ({
  root: rootOf(v, issues),
  op: oneOf(v, "op", ["fetch", "pull", "push", "sync"] as const, issues),
  opId: str(v, "opId", issues, 64),
}));

const opInput = objectSchema<{ opId: string }>((v, issues) => ({
  opId: str(v, "opId", issues, 64),
}));

const logInput = objectSchema<{ root: string; limit: number }>((v, issues) => ({
  root: rootOf(v, issues),
  limit: optInt(v, "limit", issues, 1, 2000) ?? 200,
}));

const commitIdInput = objectSchema<
  { root: string; oid: string; path?: string }
>(
  (v, issues) => {
    const path = v.path === undefined
      ? undefined
      : str(v, "path", issues, MAX_PATH);
    return {
      root: rootOf(v, issues),
      oid: str(v, "oid", issues, 64),
      ...(path !== undefined ? { path } : {}),
    };
  },
);

const stashPushInput = objectSchema<
  { root: string; message: string; untracked?: boolean }
>(
  (v, issues) => {
    const untracked = optBool(v, "untracked", issues);
    const message = v.message === "" ? "" : str(v, "message", issues, 1000);
    return {
      root: rootOf(v, issues),
      message,
      ...(untracked ? { untracked } : {}),
    };
  },
);

const stashActionInput = objectSchema<
  { root: string; ref: string; oid: string; action: "apply" | "pop" | "drop" }
>((v, issues) => {
  const ref = str(v, "ref", issues, 32);
  if (ref && !/^stash@\{\d+\}$/.test(ref)) {
    issues.push({ message: "ref must be stash@{n}", path: ["ref"] });
  }
  return {
    root: rootOf(v, issues),
    ref,
    oid: str(v, "oid", issues, 64),
    action: oneOf(v, "action", ["apply", "pop", "drop"] as const, issues),
  };
});

const worktreeInput = objectSchema<
  { root: string; path: string; branch: string; create?: boolean }
>((v, issues) => {
  const create = optBool(v, "create", issues);
  return {
    root: rootOf(v, issues),
    path: str(v, "path", issues, MAX_PATH),
    branch: str(v, "branch", issues, 255),
    ...(create ? { create } : {}),
  };
});

const worktreeRemoveInput = objectSchema<
  { root: string; path: string; force?: boolean }
>((v, issues) => {
  const force = optBool(v, "force", issues);
  return {
    root: rootOf(v, issues),
    path: str(v, "path", issues, MAX_PATH),
    ...(force ? { force } : {}),
  };
});

const watchIdInput = objectSchema<{ id: string }>((v, issues) => ({
  id: str(v, "id", issues, 32),
}));

const taskSpaceInspectInput = objectSchema<{
  repoRoot: string;
  trustedHashes?: Record<string, string>;
}>((v, issues) => {
  const repoRoot = str(v, "repoRoot", issues, MAX_PATH);
  if (repoRoot && !isAbsolutePath(repoRoot)) {
    issues.push({ message: "repoRoot must be absolute", path: ["repoRoot"] });
  }
  let trustedHashes: Record<string, string> | undefined;
  if (v.trustedHashes !== undefined) {
    if (
      typeof v.trustedHashes !== "object" || v.trustedHashes === null ||
      Array.isArray(v.trustedHashes)
    ) {
      issues.push({
        message: "trustedHashes must be a map of repoRoot -> sha256",
        path: ["trustedHashes"],
      });
    } else {
      trustedHashes = {};
      for (
        const [k, val] of Object.entries(
          v.trustedHashes as Record<string, unknown>,
        ).slice(0, 200)
      ) {
        if (typeof val === "string" && /^[0-9a-f]{64}$/.test(val)) {
          trustedHashes[k.slice(0, MAX_PATH)] = val;
        }
      }
    }
  }
  return {
    repoRoot,
    ...(trustedHashes ? { trustedHashes } : {}),
  };
});

const taskSpaceProvisionInput = objectSchema<ProvisionTaskSpaceRequest>(
  (v, issues) => {
    const repoRoot = str(v, "repoRoot", issues, MAX_PATH);
    if (repoRoot && !isAbsolutePath(repoRoot)) {
      issues.push({ message: "repoRoot must be absolute", path: ["repoRoot"] });
    }
    const branch = str(v, "branch", issues, 255);
    const createBranch = optBool(v, "createBranch", issues);
    const worktreePath = optStr(v, "worktreePath", issues, MAX_PATH);
    if (worktreePath && !isAbsolutePath(worktreePath)) {
      issues.push({
        message: "worktreePath must be absolute",
        path: ["worktreePath"],
      });
    }
    const worktreeFolder = v.worktreeFolder === ""
      ? ""
      : optStr(v, "worktreeFolder", issues, MAX_PATH);
    const portOffset = optInt(v, "portOffset", issues, 0, 65535) ?? 0;
    const worktreeId = str(v, "worktreeId", issues, 64);
    const approveCommands = optBool(v, "approveCommands", issues);
    const expectedTrustHash = optStr(v, "expectedTrustHash", issues, 64);
    return {
      repoRoot,
      branch,
      ...(createBranch !== undefined ? { createBranch } : {}),
      ...(worktreePath ? { worktreePath } : {}),
      ...(worktreeFolder !== undefined ? { worktreeFolder } : {}),
      portOffset,
      worktreeId,
      ...(approveCommands ? { approveCommands } : {}),
      ...(expectedTrustHash ? { expectedTrustHash } : {}),
    };
  },
);

const taskSpaceTeardownInput = objectSchema<TeardownTaskSpaceRequest>(
  (v, issues) => {
    const repoRoot = str(v, "repoRoot", issues, MAX_PATH);
    if (repoRoot && !isAbsolutePath(repoRoot)) {
      issues.push({ message: "repoRoot must be absolute", path: ["repoRoot"] });
    }
    const worktreePath = str(v, "worktreePath", issues, MAX_PATH);
    if (worktreePath && !isAbsolutePath(worktreePath)) {
      issues.push({
        message: "worktreePath must be absolute",
        path: ["worktreePath"],
      });
    }
    const branch = optStr(v, "branch", issues, 255);
    const force = optBool(v, "force", issues);
    const deleteBranch = optBool(v, "deleteBranch", issues);
    return {
      repoRoot,
      worktreePath,
      ...(branch ? { branch } : {}),
      ...(force ? { force } : {}),
      ...(deleteBranch ? { deleteBranch } : {}),
    };
  },
);

const resolveConflictInput = objectSchema<
  { root: string; path: string; side: ConflictSide }
>((v, issues) => ({
  root: rootOf(v, issues),
  path: str(v, "path", issues, MAX_PATH),
  side: oneOf(v, "side", ["ours", "theirs", "both"] as const, issues),
}));

const resetInput = objectSchema<
  { root: string; oid: string; mode: "soft" | "mixed" }
>((v, issues) => ({
  root: rootOf(v, issues),
  oid: str(v, "oid", issues, 64),
  mode: oneOf(v, "mode", ["soft", "mixed"] as const, issues),
}));

const branchOpInput = objectSchema<{ root: string; branch: string }>(
  (v, issues) => ({
    root: rootOf(v, issues),
    branch: str(v, "branch", issues, 256),
  }),
);

const tagInput = objectSchema<{ root: string; name: string; oid?: string }>(
  (v, issues) => {
    const oid = v.oid === undefined ? undefined : str(v, "oid", issues, 64);
    return {
      root: rootOf(v, issues),
      name: str(v, "name", issues, 256),
      ...(oid ? { oid } : {}),
    };
  },
);

const blameInput = objectSchema<{ root: string; path: string }>(
  (v, issues) => ({
    root: rootOf(v, issues),
    path: str(v, "path", issues, MAX_PATH),
  }),
);

const forgeCreatePrInput = objectSchema<{
  root: string;
  title: string;
  body: string;
  base?: string;
  draft?: boolean;
}>((v, issues) => {
  const draft = optBool(v, "draft", issues);
  return {
    root: rootOf(v, issues),
    title: str(v, "title", issues, 512),
    body: typeof v.body === "string" ? v.body.slice(0, MAX_TEXT) : "",
    ...(typeof v.base === "string" && v.base.trim()
      ? { base: v.base.trim().slice(0, 256) }
      : {}),
    ...(draft ? { draft } : {}),
  };
});

const forgePrDiffInput = objectSchema<{ root: string; number: number }>(
  (v, issues) => {
    const numVal = typeof v.number === "number" && Number.isInteger(v.number) &&
        v.number >= 1 && v.number <= 10_000_000
      ? v.number
      : (issues.push({
        message: "number must be a positive integer",
        path: ["number"],
      }),
        1);
    return {
      root: rootOf(v, issues),
      number: numVal,
    };
  },
);

const forgePrReviewInput = objectSchema<{
  root: string;
  number: number;
  event: "comment" | "approve" | "request-changes";
  body: string;
}>((v, issues) => {
  const numVal = typeof v.number === "number" && Number.isInteger(v.number) &&
      v.number >= 1 && v.number <= 10_000_000
    ? v.number
    : (issues.push({
      message: "number must be a positive integer",
      path: ["number"],
    }),
      1);
  const ev = v.event === "approve" || v.event === "request-changes" ||
      v.event === "comment"
    ? v.event
    : (issues.push({
      message: "event must be comment, approve, or request-changes",
      path: ["event"],
    }),
      "comment");
  return {
    root: rootOf(v, issues),
    number: numVal,
    event: ev,
    body: typeof v.body === "string" ? v.body.slice(0, MAX_TEXT) : "",
  };
});

type Ctx = { emit: Emit; windowId?: string };

/** A method: a thrown error (a failed read) reaches the page with git's message. */
const call =
  <A, R>(fn: (s: ScmService, a: A, ctx: Ctx) => Promise<R>) =>
  (args: unknown, ctx: Ctx): Promise<R> =>
    asValidation(() => fn(getService(ctx), args as A, ctx));

export default defineDesktopExtension({
  name: "scm",
  events: ["progress", "changed"],
  perWindow: true,
  onPageLoad: (windowId?: string) => {
    service?.unwatchOwnedBy(windowId ?? "main");
  },
  methods: {
    repoRoot: {
      input: pathInput,
      handler: call((s, a: { path: string }) => s.repoRoot(a.path)),
    },
    status: {
      input: rootInput,
      handler: call((s, a: { root: string }) => s.status(a.root)),
    },
    diff: { input: diffInput, handler: call((s, a: DiffRequest) => s.diff(a)) },
    stage: {
      input: pathsInput,
      timeoutMs: WRITE_TIMEOUT_MS,
      handler: call((s, a: PathsRequest) => s.stage(a)),
    },
    unstage: {
      input: pathsInput,
      timeoutMs: WRITE_TIMEOUT_MS,
      handler: call((s, a: PathsRequest) => s.unstage(a)),
    },
    discard: {
      input: pathsInput,
      timeoutMs: WRITE_TIMEOUT_MS,
      handler: call((s, a: PathsRequest) => s.discard(a)),
    },
    discardUntracked: {
      input: pathsInput,
      timeoutMs: WRITE_TIMEOUT_MS,
      handler: call((s, a: PathsRequest & { confirmDelete?: boolean }) =>
        s.discardUntracked(a)
      ),
    },
    applyPatch: {
      input: patchInput,
      timeoutMs: WRITE_TIMEOUT_MS,
      handler: call((s, a: PatchRequest) => s.applyPatch(a)),
    },
    commit: {
      input: commitInput,
      timeoutMs: WRITE_TIMEOUT_MS * 2,
      handler: call((s, a: CommitRequest) => s.commit(a)),
    },
    lastMessage: {
      input: rootInput,
      handler: call((s, a: { root: string }) => s.lastMessage(a.root)),
    },
    branches: {
      input: rootInput,
      handler: call((s, a: { root: string }) => s.branches(a.root)),
    },
    checkout: {
      input: checkoutInput,
      timeoutMs: WRITE_TIMEOUT_MS,
      handler: call((s, a: { root: string; name: string; create?: boolean }) =>
        s.checkout(a)
      ),
    },
    remote: {
      input: remoteInput,
      timeoutMs: REMOTE_TIMEOUT_MS * 2 + 5_000,
      handler: call((s, a: RemoteRequest) => s.remote(a)),
    },
    cancel: {
      input: opInput,
      handler: (args: unknown, ctx: Ctx): void =>
        getService(ctx).cancel((args as { opId: string }).opId),
    },
    log: {
      input: logInput,
      handler: call((s, a: { root: string; limit: number }) =>
        s.log(a.root, a.limit)
      ),
    },
    commitFiles: {
      input: commitIdInput,
      handler: call((s, a: { root: string; oid: string }) =>
        s.commitFiles(a.root, a.oid)
      ),
    },
    commitDiff: {
      input: commitIdInput,
      handler: call((s, a: { root: string; oid: string; path?: string }) =>
        s.commitDiff(a.root, a.oid, a.path ?? "")
      ),
    },
    stashes: {
      input: rootInput,
      handler: call((s, a: { root: string }) => s.stashes(a.root)),
    },
    stashPush: {
      input: stashPushInput,
      timeoutMs: WRITE_TIMEOUT_MS,
      handler: call((
        s,
        a: { root: string; message: string; untracked?: boolean },
      ) => s.stashPush(a)),
    },
    stashAction: {
      input: stashActionInput,
      timeoutMs: WRITE_TIMEOUT_MS,
      handler: call((
        s,
        a: {
          root: string;
          ref: string;
          oid: string;
          action: "apply" | "pop" | "drop";
        },
      ) => s.stashAction(a)),
    },
    worktrees: {
      input: rootInput,
      handler: call((s, a: { root: string }) => s.worktrees(a.root)),
    },
    worktreeAdd: {
      input: worktreeInput,
      timeoutMs: WRITE_TIMEOUT_MS,
      handler: call((
        s,
        a: { root: string; path: string; branch: string; create?: boolean },
      ) => s.worktreeAdd(a)),
    },
    worktreeRemove: {
      input: worktreeRemoveInput,
      timeoutMs: WRITE_TIMEOUT_MS,
      handler: call((
        s,
        a: { root: string; path: string; force?: boolean },
      ) => s.worktreeRemove(a)),
    },
    taskSpaceInspect: {
      input: taskSpaceInspectInput,
      handler: call((
        _s,
        a: { repoRoot: string; trustedHashes?: Record<string, string> },
      ) => inspectRepoTaskConfig(a.repoRoot, a.trustedHashes)),
    },
    taskSpaceProvision: {
      input: taskSpaceProvisionInput,
      timeoutMs: WRITE_TIMEOUT_MS,
      handler: call((s, a: ProvisionTaskSpaceRequest) =>
        provisionTaskSpace(s, a)
      ),
    },
    taskSpaceTeardown: {
      input: taskSpaceTeardownInput,
      timeoutMs: WRITE_TIMEOUT_MS,
      handler: call((s, a: TeardownTaskSpaceRequest) =>
        teardownTaskSpace(s, a)
      ),
    },
    resolveConflict: {
      input: resolveConflictInput,
      timeoutMs: WRITE_TIMEOUT_MS,
      handler: call((
        s,
        a: { root: string; path: string; side: ConflictSide },
      ) => s.resolveConflict(a)),
    },
    cherryPick: {
      input: commitIdInput,
      timeoutMs: WRITE_TIMEOUT_MS,
      handler: call((s, a: { root: string; oid: string }) => s.cherryPick(a)),
    },
    revertCommit: {
      input: commitIdInput,
      timeoutMs: WRITE_TIMEOUT_MS,
      handler: call((s, a: { root: string; oid: string }) => s.revertCommit(a)),
    },
    reset: {
      input: resetInput,
      timeoutMs: WRITE_TIMEOUT_MS,
      handler: call((
        s,
        a: { root: string; oid: string; mode: "soft" | "mixed" },
      ) => s.reset(a)),
    },
    mergeBranch: {
      input: branchOpInput,
      timeoutMs: WRITE_TIMEOUT_MS,
      handler: call((s, a: { root: string; branch: string }) =>
        s.mergeBranch(a)
      ),
    },
    rebaseBranch: {
      input: branchOpInput,
      timeoutMs: WRITE_TIMEOUT_MS,
      handler: call((s, a: { root: string; branch: string }) =>
        s.rebaseBranch(a)
      ),
    },
    tags: {
      input: rootInput,
      handler: call((s, a: { root: string }) => s.tags(a.root)),
    },
    createTag: {
      input: tagInput,
      timeoutMs: WRITE_TIMEOUT_MS,
      handler: call((s, a: { root: string; name: string; oid?: string }) =>
        s.createTag(a)
      ),
    },
    deleteTag: {
      input: tagInput,
      timeoutMs: WRITE_TIMEOUT_MS,
      handler: call((s, a: { root: string; name: string }) => s.deleteTag(a)),
    },
    blame: {
      input: blameInput,
      handler: call((s, a: { root: string; path: string }) => s.blame(a)),
    },
    forgePrs: {
      input: rootInput,
      timeoutMs: WRITE_TIMEOUT_MS,
      handler: call((s, a: { root: string }) => s.forgePrs(a.root)),
    },
    forgeCreatePr: {
      input: forgeCreatePrInput,
      timeoutMs: WRITE_TIMEOUT_MS,
      handler: call((
        s,
        a: {
          root: string;
          title: string;
          body: string;
          base?: string;
          draft?: boolean;
        },
      ) => s.forgeCreatePr(a)),
    },
    forgePrDiff: {
      input: forgePrDiffInput,
      timeoutMs: WRITE_TIMEOUT_MS,
      handler: call((s, a: { root: string; number: number }) =>
        s.forgePrDiff(a)
      ),
    },
    forgePrReview: {
      input: forgePrReviewInput,
      timeoutMs: WRITE_TIMEOUT_MS,
      handler: call((
        s,
        a: {
          root: string;
          number: number;
          event: "comment" | "approve" | "request-changes";
          body: string;
        },
      ) => s.forgePrReview(a)),
    },
    watch: {
      input: rootInput,
      handler: call((s, a: { root: string }, ctx) =>
        s.watch(a.root, ctx.windowId ?? "main")
      ),
    },
    unwatch: {
      input: watchIdInput,
      handler: (args: unknown, ctx: Ctx): void =>
        getService(ctx).unwatch((args as { id: string }).id),
    },
  },
});
