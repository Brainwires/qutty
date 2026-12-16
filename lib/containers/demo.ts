// Demo Containers & Local Listening Ports backend for browser dev & E2E tests.

import type {
  ContainerAction,
  ContainerRuntime,
  ContainersSnapshot,
} from "./parse.ts";

export interface ContainersBackend {
  containersSnapshot(): Promise<ContainersSnapshot>;
  containersAction(req: {
    runtime: ContainerRuntime;
    id: string;
    action: ContainerAction;
  }): Promise<{ ok: boolean; error?: string }>;
  containersLogs(req: {
    runtime: ContainerRuntime;
    id: string;
    tail?: number;
  }): Promise<{ ok: boolean; logs: string; error?: string }>;
  portsKill(req: { pid: number }): Promise<{ ok: boolean; error?: string }>;
}

export function createDemoContainers(): ContainersBackend {
  const containers = [
    {
      id: "a1b2c3d4e5f6",
      name: "qutty-postgres",
      image: "postgres:16-alpine",
      state: "running" as const,
      status: "Up 2 hours",
      ports: [
        {
          hostPort: 5432,
          containerPort: 5432,
          protocol: "tcp",
          raw: "5432->5432/tcp",
        },
      ],
      runtime: "docker" as const,
    },
    {
      id: "b2c3d4e5f6a1",
      name: "qutty-redis",
      image: "redis:7-alpine",
      state: "exited" as const,
      status: "Exited (0) 14 minutes ago",
      ports: [],
      runtime: "docker" as const,
    },
  ];
  let ports = [
    {
      port: 3000,
      address: "127.0.0.1",
      pid: 42100,
      process: "deno",
      protocol: "tcp" as const,
      url: "http://localhost:3000",
    },
    {
      port: 5432,
      address: "*",
      pid: 42188,
      process: "postgres",
      protocol: "tcp" as const,
      url: "http://localhost:5432",
    },
  ];

  return {
    containersSnapshot() {
      return Promise.resolve({
        runtime: "docker",
        containers: containers.map((c) => ({ ...c })),
        ports: ports.map((p) => ({ ...p })),
        checkedAt: Date.now(),
      });
    },
    containersAction(req) {
      const target = containers.find((c) => c.id === req.id);
      if (!target) return Promise.resolve({ ok: false, error: "Not found" });
      if (req.action === "start" || req.action === "restart") {
        (target as { state: string; status: string }).state = "running";
        target.status = "Up just now";
      } else if (req.action === "stop") {
        (target as { state: string; status: string }).state = "exited";
        target.status = "Exited (0) just now";
      }
      return Promise.resolve({ ok: true });
    },
    containersLogs(req) {
      return Promise.resolve({
        ok: true,
        logs:
          `[demo ${req.runtime}] logs for ${req.id}\nReady to accept connections\n`,
      });
    },
    portsKill(req) {
      ports = ports.filter((p) => p.pid !== req.pid);
      return Promise.resolve({ ok: true });
    },
  };
}
