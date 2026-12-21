// Built-in Docker / Podman Desktop Workbench & Local Listening Ports extension (`containers`).
//
// Works across Docker Desktop, standalone Docker Engine (Linux/systemd, Colima, OrbStack,
// Lima, Rancher Desktop), and Podman: containers, live stats, logs, inspect, diff, run,
// images (list/pull/history/remove), volumes, networks, compose stacks, disk usage/prune,
// Docker Hub search, context switching, and local listening TCP ports (`lsof` / `ss`).

import { defineDesktopExtension } from "denext/desktop";
import { emptyInput, objectSchema, str } from "./schema.ts";
import { programPath, resolveProgram } from "./pty.ts";
import {
  type ComposeActionKind,
  type ContainerAction,
  type ContainerFileChange,
  type ContainerRuntime,
  type ContainersSnapshot,
  type EngineInfo,
  type HubSearchResult,
  type ImageHistoryRow,
  type InspectTargetKind,
  isSafeContainerId,
  isSafeImageRef,
  isSafeResourceName,
  parseComposeLsJson,
  parseContainerDiff,
  parseContainersJson,
  parseContainerStatsJson,
  parseContextsJson,
  parseEngineInfoJson,
  parseHubSearchJson,
  parseImageHistoryJson,
  parseImagesJson,
  parseLsofListeningPorts,
  parseNetworksJson,
  parseSsListeningPorts,
  parseSystemDfJson,
  parseVolumesJson,
  type PruneScope,
  type RunContainerSpec,
} from "../lib/containers/parse.ts";

const dec = new TextDecoder();
const MAX_LOGS_CHARS = 96_000;
const MAX_INSPECT_CHARS = 128_000;

interface CmdResult {
  ok: boolean;
  stdout: string;
  stderr: string;
}

async function execCli(
  bin: string,
  args: string[],
  timeoutMs = 12_000,
): Promise<CmdResult> {
  try {
    const out = await new Deno.Command(bin, {
      args,
      env: { PATH: programPath(bin) },
      stdin: "null",
      stdout: "piped",
      stderr: "piped",
      signal: AbortSignal.timeout(timeoutMs),
    }).output();
    return {
      ok: out.success,
      stdout: dec.decode(out.stdout),
      stderr: dec.decode(out.stderr),
    };
  } catch (e) {
    return {
      ok: false,
      stdout: "",
      stderr: e instanceof Error ? e.message : String(e),
    };
  }
}

async function hasDockerDesktopInstalled(): Promise<boolean> {
  if (Deno.build.os === "darwin") {
    try {
      await Deno.stat("/Applications/Docker.app");
      return true;
    } catch {
      return false;
    }
  }
  if (Deno.build.os === "windows") {
    const pf = Deno.env.get("ProgramFiles") ?? "C:\\Program Files";
    try {
      await Deno.stat(`${pf}\\Docker\\Docker\\Docker Desktop.exe`);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

export class ContainersService {
  async #detectRuntime(): Promise<
    { runtime: ContainerRuntime; bin: string } | null
  > {
    for (const runtime of ["docker", "podman"] as const) {
      const bin = await resolveProgram(runtime);
      if (bin) return { runtime, bin };
    }
    return null;
  }

  async #binFor(runtime: ContainerRuntime): Promise<string | null> {
    return (await resolveProgram(runtime)) ?? null;
  }

  async snapshot(): Promise<ContainersSnapshot> {
    const [detected, ports, hasDesktop] = await Promise.all([
      this.#detectRuntime(),
      this.#listPorts(),
      hasDockerDesktopInstalled(),
    ]);

    if (!detected) {
      return {
        runtimeError: "Neither docker nor podman found on PATH.",
        engine: {
          flavor: "Docker Engine",
          version: "",
          os: "",
          arch: "",
          cpus: 0,
          memTotalBytes: 0,
          memUsedBytes: 0,
          cpuTotalPercent: 0,
          diskUsedBytes: 0,
          running: 0,
          paused: 0,
          stopped: 0,
          images: 0,
          engineState: "missing",
          hasDockerDesktop: hasDesktop,
        },
        containers: [],
        ports,
        checkedAt: Date.now(),
      };
    }

    const { runtime, bin } = detected;
    const isDocker = runtime === "docker";

    const [psRes, contextsRes] = await Promise.all([
      execCli(
        bin,
        isDocker
          ? ["ps", "-a", "--no-trunc", "--format", "{{json .}}"]
          : ["ps", "-a", "--format", "json"],
        12_000,
      ),
      isDocker
        ? execCli(bin, ["context", "ls", "--format", "{{json .}}"], 6_000)
        : Promise.resolve<CmdResult>({ ok: false, stdout: "", stderr: "" }),
    ]);

    const contexts = contextsRes.ok
      ? parseContextsJson(contextsRes.stdout)
      : [];
    const activeContext = contexts.find((c) => c.current)?.name;

    if (!psRes.ok) {
      const errText = psRes.stderr.trim();
      const resourceSaver = /resource saver|paused/i.test(errText);
      const daemonDown =
        /cannot connect|is the docker daemon running|connection refused|permission denied|podman machine/i
          .test(errText);
      const hint = daemonDown
        ? hasDesktop
          ? `${errText} — Engine appears stopped or in Resource Saver mode. Click "Start Engine" below or open Docker Desktop.`
          : `${errText} — Start your container engine (e.g. systemd dockerd, colima start, orbstack, or podman machine start).`
        : errText || `${runtime} daemon not running`;
      return {
        runtime,
        runtimeError: hint,
        contexts,
        engine: {
          flavor: hasDesktop
            ? "Docker Desktop"
            : (isDocker ? "Docker Engine" : "Podman"),
          version: "",
          os: "",
          arch: "",
          cpus: 0,
          memTotalBytes: 0,
          memUsedBytes: 0,
          cpuTotalPercent: 0,
          diskUsedBytes: 0,
          running: 0,
          paused: 0,
          stopped: 0,
          images: 0,
          engineState: resourceSaver ? "resource-saver" : "stopped",
          hasDockerDesktop: hasDesktop,
        },
        containers: [],
        ports,
        checkedAt: Date.now(),
      };
    }

    const containers = parseContainersJson(psRes.stdout, runtime);
    const hasRunning = containers.some((c) => c.state === "running");

    // Fetch images, volumes, networks, compose stacks, disk usage, info, and live stats in parallel.
    const [
      imagesRes,
      volumesRes,
      networksRes,
      composeRes,
      dfRes,
      infoRes,
      statsRes,
    ] = await Promise.all([
      execCli(
        bin,
        isDocker
          ? ["images", "--format", "{{json .}}"]
          : ["images", "--format", "json"],
        10_000,
      ),
      execCli(
        bin,
        isDocker
          ? ["volume", "ls", "--format", "{{json .}}"]
          : ["volume", "ls", "--format", "json"],
        8_000,
      ),
      execCli(
        bin,
        isDocker
          ? ["network", "ls", "--format", "{{json .}}"]
          : ["network", "ls", "--format", "json"],
        8_000,
      ),
      isDocker
        ? execCli(bin, ["compose", "ls", "--all", "--format", "json"], 8_000)
        : Promise.resolve<CmdResult>({ ok: false, stdout: "", stderr: "" }),
      isDocker
        ? execCli(bin, ["system", "df", "--format", "{{json .}}"], 10_000)
        : Promise.resolve<CmdResult>({ ok: false, stdout: "", stderr: "" }),
      execCli(
        bin,
        isDocker
          ? ["info", "--format", "{{json .}}"]
          : ["info", "--format", "json"],
        8_000,
      ),
      hasRunning
        ? execCli(
          bin,
          isDocker
            ? ["stats", "--no-stream", "--format", "{{json .}}"]
            : ["stats", "--no-stream", "--format", "json"],
          8_000,
        )
        : Promise.resolve<CmdResult>({ ok: false, stdout: "", stderr: "" }),
    ]);

    const statsRows = statsRes.ok
      ? parseContainerStatsJson(statsRes.stdout)
      : [];
    const statsById = new Map(statsRows.map((r) => [r.id, r]));
    let memUsedBytes = 0;
    let cpuTotalPercent = 0;
    for (const c of containers) {
      const s = statsById.get(c.id);
      if (!s) continue;
      c.cpuPercent = s.cpuPercent;
      c.memUsage = s.memUsage;
      c.memUsageBytes = s.memUsageBytes;
      c.memLimitBytes = s.memLimitBytes;
      c.memPercent = s.memPercent;
      c.netIO = s.netIO;
      c.blockIO = s.blockIO;
      c.pids = s.pids;
      memUsedBytes += s.memUsageBytes;
      cpuTotalPercent += s.cpuPercent;
    }

    const usedImages = new Set(containers.map((c) => c.image));
    const images = imagesRes.ok
      ? parseImagesJson(imagesRes.stdout, usedImages)
      : [];
    const volumes = volumesRes.ok ? parseVolumesJson(volumesRes.stdout) : [];
    const networks = networksRes.ok
      ? parseNetworksJson(networksRes.stdout)
      : [];
    const composeStacks = parseComposeLsJson(
      composeRes.ok ? composeRes.stdout : "",
      containers,
    );
    const diskUsage = dfRes.ok ? parseSystemDfJson(dfRes.stdout) : [];
    const diskUsedBytes = diskUsage.reduce((acc, r) => acc + r.sizeBytes, 0);

    const parsedInfo = infoRes.ok
      ? parseEngineInfoJson(infoRes.stdout, runtime, activeContext, hasDesktop)
      : undefined;
    const running = containers.filter((c) => c.state === "running").length;
    const paused = containers.filter((c) => c.state === "paused").length;
    const stopped = containers.length - running - paused;
    const engine: EngineInfo = parsedInfo
      ? {
        ...parsedInfo,
        memUsedBytes,
        cpuTotalPercent: Math.round(cpuTotalPercent * 100) / 100,
        diskUsedBytes,
        running,
        paused,
        stopped,
        images: images.length || parsedInfo.images,
      }
      : {
        flavor: hasDesktop
          ? "Docker Desktop"
          : (isDocker ? "Docker Engine" : "Podman"),
        version: "",
        os: "",
        arch: "",
        cpus: 0,
        memTotalBytes: 0,
        memUsedBytes,
        cpuTotalPercent: Math.round(cpuTotalPercent * 100) / 100,
        diskUsedBytes,
        running,
        paused,
        stopped,
        images: images.length,
        engineState: "running",
        hasDockerDesktop: hasDesktop,
      };

    return {
      runtime,
      engine,
      contexts,
      containers,
      images,
      volumes,
      networks,
      composeStacks,
      diskUsage,
      ports,
      checkedAt: Date.now(),
    };
  }

  async action(req: {
    runtime: ContainerRuntime;
    id: string;
    action: ContainerAction;
  }): Promise<{ ok: boolean; error?: string }> {
    if (!isSafeContainerId(req.id)) {
      return { ok: false, error: "Invalid container id" };
    }
    const bin = await this.#binFor(req.runtime);
    if (!bin) return { ok: false, error: `${req.runtime} not found on PATH` };
    const args = req.action === "remove"
      ? ["rm", "-f", req.id]
      : [req.action, req.id];
    const res = await execCli(bin, args, 20_000);
    return res.ok
      ? { ok: true }
      : { ok: false, error: res.stderr.trim() || `${req.action} failed` };
  }

  async logs(req: {
    runtime: ContainerRuntime;
    id: string;
    tail?: number;
    timestamps?: boolean;
  }): Promise<{ ok: boolean; logs: string; error?: string }> {
    if (!isSafeContainerId(req.id)) {
      return { ok: false, logs: "", error: "Invalid container id" };
    }
    const bin = await this.#binFor(req.runtime);
    if (!bin) {
      return { ok: false, logs: "", error: `${req.runtime} not found on PATH` };
    }
    const tail = Math.max(10, Math.min(2000, req.tail ?? 250));
    const args = [
      "logs",
      "--tail",
      String(tail),
      ...(req.timestamps ? ["--timestamps"] : []),
      req.id,
    ];
    const res = await execCli(bin, args, 10_000);
    const combined = [res.stdout, res.stderr].filter((s) => s.length > 0).join(
      "\n",
    );
    const bounded = combined.length > MAX_LOGS_CHARS
      ? combined.slice(-MAX_LOGS_CHARS)
      : combined;
    return {
      ok: res.ok,
      logs: bounded,
      ...(res.ok ? {} : { error: "Could not read container logs" }),
    };
  }

  async inspect(req: {
    runtime: ContainerRuntime;
    kind: InspectTargetKind;
    id: string;
  }): Promise<{ ok: boolean; json: string; error?: string }> {
    const valid = req.kind === "image"
      ? isSafeImageRef(req.id)
      : isSafeResourceName(req.id);
    if (!valid) return { ok: false, json: "", error: "Invalid target id" };
    const bin = await this.#binFor(req.runtime);
    if (!bin) {
      return { ok: false, json: "", error: `${req.runtime} not found on PATH` };
    }
    const args = req.kind === "container"
      ? ["inspect", req.id]
      : [req.kind, "inspect", req.id];
    const res = await execCli(bin, args, 10_000);
    if (!res.ok) {
      return {
        ok: false,
        json: "",
        error: res.stderr.trim() || "Inspect failed",
      };
    }
    const bounded = res.stdout.length > MAX_INSPECT_CHARS
      ? `${res.stdout.slice(0, MAX_INSPECT_CHARS)}\n… (truncated)`
      : res.stdout;
    return { ok: true, json: bounded };
  }

  async diff(req: {
    runtime: ContainerRuntime;
    id: string;
  }): Promise<{ ok: boolean; changes: ContainerFileChange[]; error?: string }> {
    if (!isSafeContainerId(req.id)) {
      return { ok: false, changes: [], error: "Invalid container id" };
    }
    const bin = await this.#binFor(req.runtime);
    if (!bin) {
      return {
        ok: false,
        changes: [],
        error: `${req.runtime} not found on PATH`,
      };
    }
    const res = await execCli(bin, ["diff", req.id], 10_000);
    if (!res.ok) {
      return {
        ok: false,
        changes: [],
        error: res.stderr.trim() || "Could not read filesystem diff",
      };
    }
    return { ok: true, changes: parseContainerDiff(res.stdout) };
  }

  async runContainer(
    req: RunContainerSpec,
  ): Promise<{ ok: boolean; id?: string; error?: string }> {
    if (!isSafeImageRef(req.image)) {
      return { ok: false, error: "Invalid image reference" };
    }
    if (req.name && !isSafeResourceName(req.name)) {
      return { ok: false, error: "Invalid container name" };
    }
    const bin = await this.#binFor(req.runtime);
    if (!bin) return { ok: false, error: `${req.runtime} not found on PATH` };
    const args = ["run", "-d"];
    if (req.name) args.push("--name", req.name.trim());
    if (req.restart && req.restart !== "no") {
      args.push("--restart", req.restart);
    }
    for (const p of req.ports ?? []) {
      const cleaned = p.trim();
      if (/^[\d.:]+(:\d+)?(\/(tcp|udp))?$/.test(cleaned)) {
        args.push("-p", cleaned);
      }
    }
    for (const v of req.volumes ?? []) {
      const cleaned = v.trim();
      if (cleaned && cleaned.includes(":") && !cleaned.includes("\0")) {
        args.push("-v", cleaned);
      }
    }
    for (const e of req.env ?? []) {
      const cleaned = e.trim();
      if (cleaned && /^[A-Za-z_][A-Za-z0-9_]*=/.test(cleaned)) {
        args.push("-e", cleaned);
      }
    }
    args.push(req.image.trim());
    if (req.command?.trim()) {
      const parts = req.command.trim().split(/\s+/).filter(Boolean);
      args.push(...parts);
    }
    const res = await execCli(bin, args, 30_000);
    if (!res.ok) {
      return { ok: false, error: res.stderr.trim() || "docker run failed" };
    }
    return { ok: true, id: res.stdout.trim().slice(0, 12) };
  }

  async imagesPull(req: {
    runtime: ContainerRuntime;
    ref: string;
  }): Promise<{ ok: boolean; output?: string; error?: string }> {
    if (!isSafeImageRef(req.ref)) {
      return { ok: false, error: "Invalid image reference" };
    }
    const bin = await this.#binFor(req.runtime);
    if (!bin) return { ok: false, error: `${req.runtime} not found on PATH` };
    const res = await execCli(bin, ["pull", req.ref.trim()], 120_000);
    if (!res.ok) {
      return { ok: false, error: res.stderr.trim() || "Image pull failed" };
    }
    return { ok: true, output: res.stdout.trim().slice(-4000) };
  }

  async imagesRemove(req: {
    runtime: ContainerRuntime;
    id: string;
    force?: boolean;
  }): Promise<{ ok: boolean; error?: string }> {
    if (!isSafeImageRef(req.id)) {
      return { ok: false, error: "Invalid image id" };
    }
    const bin = await this.#binFor(req.runtime);
    if (!bin) return { ok: false, error: `${req.runtime} not found on PATH` };
    const args = ["rmi", ...(req.force ? ["-f"] : []), req.id.trim()];
    const res = await execCli(bin, args, 20_000);
    return res.ok
      ? { ok: true }
      : { ok: false, error: res.stderr.trim() || "Could not remove image" };
  }

  async imagesHistory(req: {
    runtime: ContainerRuntime;
    id: string;
  }): Promise<{ ok: boolean; layers: ImageHistoryRow[]; error?: string }> {
    if (!isSafeImageRef(req.id)) {
      return { ok: false, layers: [], error: "Invalid image id" };
    }
    const bin = await this.#binFor(req.runtime);
    if (!bin) {
      return {
        ok: false,
        layers: [],
        error: `${req.runtime} not found on PATH`,
      };
    }
    const args = req.runtime === "docker"
      ? ["history", "--no-trunc", "--format", "{{json .}}", req.id.trim()]
      : ["history", "--format", "json", req.id.trim()];
    const res = await execCli(bin, args, 10_000);
    if (!res.ok) {
      return {
        ok: false,
        layers: [],
        error: res.stderr.trim() || "Could not load image history",
      };
    }
    return { ok: true, layers: parseImageHistoryJson(res.stdout) };
  }

  async volumesCreate(req: {
    runtime: ContainerRuntime;
    name: string;
    driver?: string;
  }): Promise<{ ok: boolean; error?: string }> {
    if (!isSafeResourceName(req.name)) {
      return { ok: false, error: "Invalid volume name" };
    }
    const bin = await this.#binFor(req.runtime);
    if (!bin) return { ok: false, error: `${req.runtime} not found on PATH` };
    const args = ["volume", "create"];
    if (req.driver && isSafeResourceName(req.driver)) {
      args.push("--driver", req.driver.trim());
    }
    args.push(req.name.trim());
    const res = await execCli(bin, args, 10_000);
    return res.ok
      ? { ok: true }
      : { ok: false, error: res.stderr.trim() || "Could not create volume" };
  }

  async volumesRemove(req: {
    runtime: ContainerRuntime;
    name: string;
    force?: boolean;
  }): Promise<{ ok: boolean; error?: string }> {
    if (!isSafeResourceName(req.name)) {
      return { ok: false, error: "Invalid volume name" };
    }
    const bin = await this.#binFor(req.runtime);
    if (!bin) return { ok: false, error: `${req.runtime} not found on PATH` };
    const args = [
      "volume",
      "rm",
      ...(req.force ? ["-f"] : []),
      req.name.trim(),
    ];
    const res = await execCli(bin, args, 15_000);
    return res.ok
      ? { ok: true }
      : { ok: false, error: res.stderr.trim() || "Could not remove volume" };
  }

  async networksCreate(req: {
    runtime: ContainerRuntime;
    name: string;
    driver?: string;
    subnet?: string;
  }): Promise<{ ok: boolean; error?: string }> {
    if (!isSafeResourceName(req.name)) {
      return { ok: false, error: "Invalid network name" };
    }
    const bin = await this.#binFor(req.runtime);
    if (!bin) return { ok: false, error: `${req.runtime} not found on PATH` };
    const args = ["network", "create"];
    if (req.driver && isSafeResourceName(req.driver)) {
      args.push("--driver", req.driver.trim());
    }
    if (req.subnet && /^[\da-fA-F.:]+\/\d{1,3}$/.test(req.subnet.trim())) {
      args.push("--subnet", req.subnet.trim());
    }
    args.push(req.name.trim());
    const res = await execCli(bin, args, 10_000);
    return res.ok
      ? { ok: true }
      : { ok: false, error: res.stderr.trim() || "Could not create network" };
  }

  async networksRemove(req: {
    runtime: ContainerRuntime;
    id: string;
  }): Promise<{ ok: boolean; error?: string }> {
    if (!isSafeResourceName(req.id)) {
      return { ok: false, error: "Invalid network id" };
    }
    const bin = await this.#binFor(req.runtime);
    if (!bin) return { ok: false, error: `${req.runtime} not found on PATH` };
    const res = await execCli(bin, ["network", "rm", req.id.trim()], 15_000);
    return res.ok
      ? { ok: true }
      : { ok: false, error: res.stderr.trim() || "Could not remove network" };
  }

  async composeAction(req: {
    runtime: ContainerRuntime;
    project: string;
    action: ComposeActionKind;
  }): Promise<{ ok: boolean; error?: string }> {
    if (!isSafeResourceName(req.project)) {
      return { ok: false, error: "Invalid compose project name" };
    }
    const bin = await this.#binFor(req.runtime);
    if (!bin) return { ok: false, error: `${req.runtime} not found on PATH` };
    const sub = req.action === "up"
      ? ["compose", "-p", req.project, "start"]
      : ["compose", "-p", req.project, req.action];
    const res = await execCli(bin, sub, 30_000);
    return res.ok ? { ok: true } : {
      ok: false,
      error: res.stderr.trim() || `compose ${req.action} failed`,
    };
  }

  async systemPrune(req: {
    runtime: ContainerRuntime;
    scope: PruneScope;
  }): Promise<{ ok: boolean; output?: string; error?: string }> {
    const bin = await this.#binFor(req.runtime);
    if (!bin) return { ok: false, error: `${req.runtime} not found on PATH` };
    const argsByScope: Record<PruneScope, string[]> = {
      "build-cache": ["builder", "prune", "-f"],
      images: ["image", "prune", "-f"],
      containers: ["container", "prune", "-f"],
      volumes: ["volume", "prune", "-f"],
      networks: ["network", "prune", "-f"],
      all: ["system", "prune", "-f"],
    };
    const res = await execCli(bin, argsByScope[req.scope], 45_000);
    return res.ok
      ? { ok: true, output: res.stdout.trim().slice(-2000) }
      : { ok: false, error: res.stderr.trim() || `prune ${req.scope} failed` };
  }

  async hubSearch(req: {
    runtime: ContainerRuntime;
    query: string;
  }): Promise<{ ok: boolean; results: HubSearchResult[]; error?: string }> {
    const q = req.query.trim();
    if (!q || q.length > 100 || !/^[A-Za-z0-9._:/ -]+$/.test(q)) {
      return { ok: false, results: [], error: "Invalid search query" };
    }
    const bin = await this.#binFor(req.runtime);
    if (!bin) {
      return {
        ok: false,
        results: [],
        error: `${req.runtime} not found on PATH`,
      };
    }
    const args = req.runtime === "docker"
      ? ["search", "--limit", "25", "--format", "{{json .}}", q]
      : ["search", "--limit", "25", "--format", "json", q];
    const res = await execCli(bin, args, 15_000);
    if (!res.ok) {
      return {
        ok: false,
        results: [],
        error: res.stderr.trim() || "Registry search failed",
      };
    }
    return { ok: true, results: parseHubSearchJson(res.stdout) };
  }

  async contextUse(
    req: { name: string },
  ): Promise<{ ok: boolean; error?: string }> {
    if (!isSafeResourceName(req.name)) {
      return { ok: false, error: "Invalid context name" };
    }
    const bin = await resolveProgram("docker");
    if (!bin) return { ok: false, error: "docker not found on PATH" };
    const res = await execCli(bin, ["context", "use", req.name.trim()], 8_000);
    return res.ok
      ? { ok: true }
      : { ok: false, error: res.stderr.trim() || "Could not switch context" };
  }

  async engineWake(): Promise<
    { ok: boolean; message?: string; error?: string }
  > {
    if (Deno.build.os === "darwin" && await hasDockerDesktopInstalled()) {
      const res = await execCli("open", ["-a", "Docker"], 8_000);
      if (res.ok) return { ok: true, message: "Launching Docker Desktop…" };
    }
    const colima = await resolveProgram("colima");
    if (colima) {
      const res = await execCli(colima, ["start"], 45_000);
      if (res.ok) return { ok: true, message: "Started Colima engine." };
    }
    const podman = await resolveProgram("podman");
    if (podman) {
      const res = await execCli(podman, ["machine", "start"], 45_000);
      if (res.ok) return { ok: true, message: "Started Podman machine." };
    }
    return {
      ok: false,
      error:
        "Could not auto-start engine. Start Docker Desktop, dockerd, Colima, OrbStack, or Podman manually.",
    };
  }

  killPortPid(pid: number): Promise<{ ok: boolean; error?: string }> {
    if (!Number.isInteger(pid) || pid <= 1 || pid === Deno.pid) {
      return Promise.resolve({
        ok: false,
        error: "Refusing to terminate invalid or self PID",
      });
    }
    try {
      Deno.kill(pid, "SIGTERM");
      return Promise.resolve({ ok: true });
    } catch (e) {
      return Promise.resolve({
        ok: false,
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }

  async #listPorts() {
    const lsof = await resolveProgram("lsof");
    if (lsof) {
      try {
        const out = await new Deno.Command(lsof, {
          args: ["-iTCP", "-sTCP:LISTEN", "-P", "-n"],
          stdin: "null",
          stdout: "piped",
          stderr: "null",
          signal: AbortSignal.timeout(5_000),
        }).output();
        if (out.success || out.stdout.byteLength > 0) {
          return parseLsofListeningPorts(dec.decode(out.stdout));
        }
      } catch { /* fall back to ss */ }
    }
    const ss = await resolveProgram("ss");
    if (ss) {
      try {
        const out = await new Deno.Command(ss, {
          args: ["-tlnp"],
          stdin: "null",
          stdout: "piped",
          stderr: "null",
          signal: AbortSignal.timeout(5_000),
        }).output();
        if (out.success) return parseSsListeningPorts(dec.decode(out.stdout));
      } catch { /* ignore */ }
    }
    return [];
  }
}

const service = new ContainersService();

const runtimeOf = (v: Record<string, unknown>): ContainerRuntime =>
  v.runtime === "podman" ? "podman" : "docker";

const actionInput = objectSchema<{
  runtime: ContainerRuntime;
  id: string;
  action: ContainerAction;
}>((v, issues) => {
  const id = str(v, "id", issues, 128);
  const validActions: ContainerAction[] = [
    "start",
    "stop",
    "restart",
    "pause",
    "unpause",
    "remove",
  ];
  const action = validActions.includes(v.action as ContainerAction)
    ? (v.action as ContainerAction)
    : (issues.push({ message: "invalid action", path: ["action"] }), "stop");
  return { runtime: runtimeOf(v), id, action };
});

const logsInput = objectSchema<{
  runtime: ContainerRuntime;
  id: string;
  tail?: number;
  timestamps?: boolean;
}>((v, issues) => ({
  runtime: runtimeOf(v),
  id: str(v, "id", issues, 128),
  ...(typeof v.tail === "number" && Number.isInteger(v.tail)
    ? { tail: Math.max(10, Math.min(2000, v.tail)) }
    : {}),
  ...(v.timestamps === true ? { timestamps: true } : {}),
}));

const inspectInput = objectSchema<{
  runtime: ContainerRuntime;
  kind: InspectTargetKind;
  id: string;
}>((v, issues) => {
  const validKinds: InspectTargetKind[] = [
    "container",
    "image",
    "volume",
    "network",
  ];
  const kind = validKinds.includes(v.kind as InspectTargetKind)
    ? (v.kind as InspectTargetKind)
    : "container";
  return { runtime: runtimeOf(v), kind, id: str(v, "id", issues, 256) };
});

const diffInput = objectSchema<{ runtime: ContainerRuntime; id: string }>(
  (v, issues) => ({
    runtime: runtimeOf(v),
    id: str(v, "id", issues, 128),
  }),
);

const runInput = objectSchema<RunContainerSpec>((v, issues) => {
  const strArr = (k: string): string[] | undefined =>
    Array.isArray(v[k])
      ? (v[k] as unknown[]).filter((x): x is string => typeof x === "string")
        .slice(0, 32)
      : undefined;
  const restart = v.restart === "always" || v.restart === "unless-stopped" ||
      v.restart === "on-failure" || v.restart === "no"
    ? v.restart
    : undefined;
  return {
    runtime: runtimeOf(v),
    image: str(v, "image", issues, 256),
    ...(typeof v.name === "string" && v.name.trim()
      ? { name: v.name.trim().slice(0, 128) }
      : {}),
    ...(strArr("ports") ? { ports: strArr("ports") } : {}),
    ...(strArr("env") ? { env: strArr("env") } : {}),
    ...(strArr("volumes") ? { volumes: strArr("volumes") } : {}),
    ...(restart ? { restart } : {}),
    ...(typeof v.command === "string" && v.command.trim()
      ? { command: v.command.trim().slice(0, 256) }
      : {}),
  };
});

const imageRefInput = objectSchema<{
  runtime: ContainerRuntime;
  ref: string;
}>((v, issues) => ({
  runtime: runtimeOf(v),
  ref: str(v, "ref", issues, 256),
}));

const imageRemoveInput = objectSchema<{
  runtime: ContainerRuntime;
  id: string;
  force?: boolean;
}>((v, issues) => ({
  runtime: runtimeOf(v),
  id: str(v, "id", issues, 256),
  ...(v.force === true ? { force: true } : {}),
}));

const imageHistoryInput = objectSchema<{
  runtime: ContainerRuntime;
  id: string;
}>((v, issues) => ({
  runtime: runtimeOf(v),
  id: str(v, "id", issues, 256),
}));

const volumeCreateInput = objectSchema<{
  runtime: ContainerRuntime;
  name: string;
  driver?: string;
}>((v, issues) => ({
  runtime: runtimeOf(v),
  name: str(v, "name", issues, 128),
  ...(typeof v.driver === "string" && v.driver.trim()
    ? { driver: v.driver.trim().slice(0, 64) }
    : {}),
}));

const volumeRemoveInput = objectSchema<{
  runtime: ContainerRuntime;
  name: string;
  force?: boolean;
}>((v, issues) => ({
  runtime: runtimeOf(v),
  name: str(v, "name", issues, 128),
  ...(v.force === true ? { force: true } : {}),
}));

const networkCreateInput = objectSchema<{
  runtime: ContainerRuntime;
  name: string;
  driver?: string;
  subnet?: string;
}>((v, issues) => ({
  runtime: runtimeOf(v),
  name: str(v, "name", issues, 128),
  ...(typeof v.driver === "string" && v.driver.trim()
    ? { driver: v.driver.trim().slice(0, 64) }
    : {}),
  ...(typeof v.subnet === "string" && v.subnet.trim()
    ? { subnet: v.subnet.trim().slice(0, 64) }
    : {}),
}));

const networkRemoveInput = objectSchema<{
  runtime: ContainerRuntime;
  id: string;
}>((v, issues) => ({
  runtime: runtimeOf(v),
  id: str(v, "id", issues, 128),
}));

const composeActionInput = objectSchema<{
  runtime: ContainerRuntime;
  project: string;
  action: ComposeActionKind;
}>((v, issues) => {
  const valid: ComposeActionKind[] = ["up", "stop", "restart", "down"];
  const action = valid.includes(v.action as ComposeActionKind)
    ? (v.action as ComposeActionKind)
    : "stop";
  return {
    runtime: runtimeOf(v),
    project: str(v, "project", issues, 128),
    action,
  };
});

const pruneInput = objectSchema<{
  runtime: ContainerRuntime;
  scope: PruneScope;
}>((v) => {
  const valid: PruneScope[] = [
    "build-cache",
    "images",
    "containers",
    "volumes",
    "networks",
    "all",
  ];
  const scope = valid.includes(v.scope as PruneScope)
    ? (v.scope as PruneScope)
    : "build-cache";
  return { runtime: runtimeOf(v), scope };
});

const hubSearchInput = objectSchema<{
  runtime: ContainerRuntime;
  query: string;
}>((v, issues) => ({
  runtime: runtimeOf(v),
  query: str(v, "query", issues, 100),
}));

const contextInput = objectSchema<{ name: string }>((v, issues) => ({
  name: str(v, "name", issues, 128),
}));

const killInput = objectSchema<{ pid: number }>((v, issues) => {
  const pid = typeof v.pid === "number" && Number.isInteger(v.pid) && v.pid > 1
    ? v.pid
    : (issues.push({ message: "pid must be an integer > 1", path: ["pid"] }),
      0);
  return { pid };
});

export default defineDesktopExtension({
  name: "containers",
  methods: {
    containersSnapshot: {
      input: emptyInput,
      timeoutMs: 25_000,
      handler: (): Promise<ContainersSnapshot> => service.snapshot(),
    },
    containersAction: {
      input: actionInput,
      timeoutMs: 25_000,
      handler: (args: unknown) =>
        service.action(
          args as {
            runtime: ContainerRuntime;
            id: string;
            action: ContainerAction;
          },
        ),
    },
    containersLogs: {
      input: logsInput,
      handler: (args: unknown) =>
        service.logs(
          args as {
            runtime: ContainerRuntime;
            id: string;
            tail?: number;
            timestamps?: boolean;
          },
        ),
    },
    containersInspect: {
      input: inspectInput,
      handler: (args: unknown) =>
        service.inspect(
          args as {
            runtime: ContainerRuntime;
            kind: InspectTargetKind;
            id: string;
          },
        ),
    },
    containersDiff: {
      input: diffInput,
      handler: (args: unknown) =>
        service.diff(args as { runtime: ContainerRuntime; id: string }),
    },
    containersRun: {
      input: runInput,
      timeoutMs: 35_000,
      handler: (args: unknown) =>
        service.runContainer(args as RunContainerSpec),
    },
    imagesPull: {
      input: imageRefInput,
      timeoutMs: 125_000,
      handler: (args: unknown) =>
        service.imagesPull(args as { runtime: ContainerRuntime; ref: string }),
    },
    imagesRemove: {
      input: imageRemoveInput,
      timeoutMs: 25_000,
      handler: (args: unknown) =>
        service.imagesRemove(
          args as { runtime: ContainerRuntime; id: string; force?: boolean },
        ),
    },
    imagesHistory: {
      input: imageHistoryInput,
      handler: (args: unknown) =>
        service.imagesHistory(
          args as { runtime: ContainerRuntime; id: string },
        ),
    },
    volumesCreate: {
      input: volumeCreateInput,
      handler: (args: unknown) =>
        service.volumesCreate(
          args as { runtime: ContainerRuntime; name: string; driver?: string },
        ),
    },
    volumesRemove: {
      input: volumeRemoveInput,
      handler: (args: unknown) =>
        service.volumesRemove(
          args as { runtime: ContainerRuntime; name: string; force?: boolean },
        ),
    },
    networksCreate: {
      input: networkCreateInput,
      handler: (args: unknown) =>
        service.networksCreate(
          args as {
            runtime: ContainerRuntime;
            name: string;
            driver?: string;
            subnet?: string;
          },
        ),
    },
    networksRemove: {
      input: networkRemoveInput,
      handler: (args: unknown) =>
        service.networksRemove(
          args as { runtime: ContainerRuntime; id: string },
        ),
    },
    composeAction: {
      input: composeActionInput,
      timeoutMs: 35_000,
      handler: (args: unknown) =>
        service.composeAction(
          args as {
            runtime: ContainerRuntime;
            project: string;
            action: ComposeActionKind;
          },
        ),
    },
    systemPrune: {
      input: pruneInput,
      timeoutMs: 50_000,
      handler: (args: unknown) =>
        service.systemPrune(
          args as { runtime: ContainerRuntime; scope: PruneScope },
        ),
    },
    hubSearch: {
      input: hubSearchInput,
      timeoutMs: 20_000,
      handler: (args: unknown) =>
        service.hubSearch(args as { runtime: ContainerRuntime; query: string }),
    },
    contextUse: {
      input: contextInput,
      handler: (args: unknown) => service.contextUse(args as { name: string }),
    },
    engineWake: {
      input: emptyInput,
      timeoutMs: 50_000,
      handler: () => service.engineWake(),
    },
    portsKill: {
      input: killInput,
      handler: (args: unknown) =>
        service.killPortPid((args as { pid: number }).pid),
    },
  },
});
