// Built-in Containers & Local Listening Ports desktop extension (`containers`).
//
// Auto-detects Docker / OrbStack (`docker`) or Podman (`podman`) to list, start, stop,
// restart, remove, and inspect logs of containers, and lists local listening TCP ports via
// `lsof` (macOS/Linux) or `ss` (Linux) with guarded PID termination.

import { defineDesktopExtension } from "denext/desktop";
import { emptyInput, objectSchema, str } from "./schema.ts";
import { programPath, resolveProgram } from "./pty.ts";
import {
  type ContainerAction,
  type ContainerRuntime,
  type ContainersSnapshot,
  isSafeContainerId,
  parseContainersJson,
  parseLsofListeningPorts,
  parseSsListeningPorts,
} from "../lib/containers/parse.ts";

const dec = new TextDecoder();
const MAX_LOGS_CHARS = 64_000;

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

  async snapshot(): Promise<ContainersSnapshot> {
    const [detected, ports] = await Promise.all([
      this.#detectRuntime(),
      this.#listPorts(),
    ]);

    if (!detected) {
      return {
        runtimeError: "Neither docker nor podman found on PATH.",
        containers: [],
        ports,
        checkedAt: Date.now(),
      };
    }

    try {
      const args = detected.runtime === "docker"
        ? ["ps", "-a", "--no-trunc", "--format", "{{json .}}"]
        : ["ps", "-a", "--format", "json"];
      const out = await new Deno.Command(detected.bin, {
        args,
        env: { PATH: programPath(detected.bin) },
        stdin: "null",
        stdout: "piped",
        stderr: "piped",
        signal: AbortSignal.timeout(12_000),
      }).output();
      if (!out.success) {
        const errText = dec.decode(out.stderr).trim();
        const hint =
          /cannot connect|is the docker daemon running|connection refused/i
              .test(errText)
            ? `${errText} (If Docker Desktop is in Resource Saver mode or paused, open it to wake the engine.)`
            : errText || `${detected.runtime} daemon not running`;
        return {
          runtime: detected.runtime,
          runtimeError: hint,
          containers: [],
          ports,
          checkedAt: Date.now(),
        };
      }
      return {
        runtime: detected.runtime,
        containers: parseContainersJson(
          dec.decode(out.stdout),
          detected.runtime,
        ),
        ports,
        checkedAt: Date.now(),
      };
    } catch (e) {
      return {
        runtime: detected.runtime,
        runtimeError: e instanceof Error ? e.message : String(e),
        containers: [],
        ports,
        checkedAt: Date.now(),
      };
    }
  }

  async action(req: {
    runtime: ContainerRuntime;
    id: string;
    action: ContainerAction;
  }): Promise<{ ok: boolean; error?: string }> {
    if (!isSafeContainerId(req.id)) {
      return { ok: false, error: "Invalid container id" };
    }
    const bin = await resolveProgram(req.runtime);
    if (!bin) return { ok: false, error: `${req.runtime} not found on PATH` };
    const args = req.action === "remove"
      ? ["rm", "-f", req.id]
      : [req.action, req.id];
    try {
      const out = await new Deno.Command(bin, {
        args,
        env: { PATH: programPath(bin) },
        stdin: "null",
        stdout: "null",
        stderr: "piped",
        signal: AbortSignal.timeout(20_000),
      }).output();
      if (!out.success) {
        return {
          ok: false,
          error: dec.decode(out.stderr).trim() || `${req.action} failed`,
        };
      }
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  async logs(req: {
    runtime: ContainerRuntime;
    id: string;
    tail?: number;
  }): Promise<{ ok: boolean; logs: string; error?: string }> {
    if (!isSafeContainerId(req.id)) {
      return { ok: false, logs: "", error: "Invalid container id" };
    }
    const bin = await resolveProgram(req.runtime);
    if (!bin) {
      return { ok: false, logs: "", error: `${req.runtime} not found on PATH` };
    }
    const tail = Math.max(10, Math.min(500, req.tail ?? 150));
    try {
      const out = await new Deno.Command(bin, {
        args: ["logs", "--tail", String(tail), req.id],
        env: { PATH: programPath(bin) },
        stdin: "null",
        stdout: "piped",
        stderr: "piped",
        signal: AbortSignal.timeout(8_000),
      }).output();
      const combined = [dec.decode(out.stdout), dec.decode(out.stderr)]
        .filter((s) => s.length > 0)
        .join("\n");
      const bounded = combined.length > MAX_LOGS_CHARS
        ? combined.slice(-MAX_LOGS_CHARS)
        : combined;
      return {
        ok: out.success,
        logs: bounded,
        ...(out.success ? {} : { error: "Could not read container logs" }),
      };
    } catch (e) {
      return {
        ok: false,
        logs: "",
        error: e instanceof Error ? e.message : String(e),
      };
    }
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

const actionInput = objectSchema<{
  runtime: ContainerRuntime;
  id: string;
  action: ContainerAction;
}>((v, issues) => {
  const runtime: ContainerRuntime = v.runtime === "podman"
    ? "podman"
    : "docker";
  const id = str(v, "id", issues, 128);
  const action: ContainerAction =
    v.action === "start" || v.action === "stop" || v.action === "restart" ||
      v.action === "remove"
      ? v.action
      : (issues.push({ message: "invalid action", path: ["action"] }), "stop");
  return { runtime, id, action };
});

const logsInput = objectSchema<{
  runtime: ContainerRuntime;
  id: string;
  tail?: number;
}>((v, issues) => ({
  runtime: v.runtime === "podman" ? "podman" : "docker",
  id: str(v, "id", issues, 128),
  ...(typeof v.tail === "number" && Number.isInteger(v.tail)
    ? { tail: Math.max(10, Math.min(500, v.tail)) }
    : {}),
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
          args as { runtime: ContainerRuntime; id: string; tail?: number },
        ),
    },
    portsKill: {
      input: killInput,
      handler: (args: unknown) =>
        service.killPortPid((args as { pid: number }).pid),
    },
  },
});
