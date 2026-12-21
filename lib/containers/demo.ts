// Demo Containers & Local Listening Ports backend for browser dev & E2E tests.

import type {
  ComposeActionKind,
  ContainerAction,
  ContainerEntry,
  ContainerFileChange,
  ContainerRuntime,
  ContainersSnapshot,
  HubSearchResult,
  ImageHistoryRow,
  InspectTargetKind,
  PruneScope,
  RunContainerSpec,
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
    timestamps?: boolean;
  }): Promise<{ ok: boolean; logs: string; error?: string }>;
  containersInspect?(req: {
    runtime: ContainerRuntime;
    kind: InspectTargetKind;
    id: string;
  }): Promise<{ ok: boolean; json: string; error?: string }>;
  containersDiff?(req: {
    runtime: ContainerRuntime;
    id: string;
  }): Promise<{ ok: boolean; changes: ContainerFileChange[]; error?: string }>;
  containersRun?(
    req: RunContainerSpec,
  ): Promise<{ ok: boolean; id?: string; error?: string }>;
  imagesPull?(req: {
    runtime: ContainerRuntime;
    ref: string;
  }): Promise<{ ok: boolean; output?: string; error?: string }>;
  imagesRemove?(req: {
    runtime: ContainerRuntime;
    id: string;
    force?: boolean;
  }): Promise<{ ok: boolean; error?: string }>;
  imagesHistory?(req: {
    runtime: ContainerRuntime;
    id: string;
  }): Promise<{ ok: boolean; layers: ImageHistoryRow[]; error?: string }>;
  volumesCreate?(req: {
    runtime: ContainerRuntime;
    name: string;
    driver?: string;
  }): Promise<{ ok: boolean; error?: string }>;
  volumesRemove?(req: {
    runtime: ContainerRuntime;
    name: string;
    force?: boolean;
  }): Promise<{ ok: boolean; error?: string }>;
  networksCreate?(req: {
    runtime: ContainerRuntime;
    name: string;
    driver?: string;
    subnet?: string;
  }): Promise<{ ok: boolean; error?: string }>;
  networksRemove?(req: {
    runtime: ContainerRuntime;
    id: string;
  }): Promise<{ ok: boolean; error?: string }>;
  composeAction?(req: {
    runtime: ContainerRuntime;
    project: string;
    action: ComposeActionKind;
  }): Promise<{ ok: boolean; error?: string }>;
  systemPrune?(req: {
    runtime: ContainerRuntime;
    scope: PruneScope;
  }): Promise<{ ok: boolean; output?: string; error?: string }>;
  hubSearch?(req: {
    runtime: ContainerRuntime;
    query: string;
  }): Promise<{ ok: boolean; results: HubSearchResult[]; error?: string }>;
  contextUse?(req: {
    name: string;
  }): Promise<{ ok: boolean; error?: string }>;
  engineWake?(): Promise<{ ok: boolean; message?: string; error?: string }>;
  portsKill(req: { pid: number }): Promise<{ ok: boolean; error?: string }>;
}

export function createDemoContainers(): ContainersBackend {
  let containers: ContainerEntry[] = [
    {
      id: "a1b2c3d4e5f6",
      name: "qutty-postgres",
      image: "postgres:16-alpine",
      state: "running" as const,
      status: "Up 2 hours",
      created: "2 hours ago",
      composeProject: "qutty-dev",
      composeService: "postgres",
      networks: ["qutty-dev_default"],
      cpuPercent: 0.42,
      memUsage: "48.2 MiB / 7.67 GiB",
      memUsageBytes: 50_541_363,
      memLimitBytes: 8_235_600_000,
      memPercent: 0.61,
      netIO: "12.4 MB / 8.1 MB",
      blockIO: "4.2 MB / 18.6 MB",
      pids: 9,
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
      created: "1 day ago",
      composeProject: "qutty-dev",
      composeService: "redis",
      networks: ["qutty-dev_default"],
      ports: [],
      runtime: "docker" as const,
    },
  ];
  let images = [
    {
      id: "be29b08a3dc4",
      repository: "postgres",
      tag: "16-alpine",
      created: "9 days ago",
      size: "248 MB",
      sizeBytes: 248_000_000,
      inUse: true,
      containers: 1,
    },
    {
      id: "5ff373e6630d",
      repository: "redis",
      tag: "7-alpine",
      created: "11 days ago",
      size: "41.2 MB",
      sizeBytes: 41_200_000,
      inUse: true,
      containers: 1,
    },
    {
      id: "4a4531231a32",
      repository: "denoland/deno",
      tag: "2.3.1",
      created: "14 days ago",
      size: "194 MB",
      sizeBytes: 194_000_000,
      inUse: false,
      containers: 0,
    },
  ];
  let volumes = [
    {
      name: "qutty-dev_pgdata",
      driver: "local",
      mountpoint: "/var/lib/docker/volumes/qutty-dev_pgdata/_data",
      scope: "local",
      size: "142 MB",
      sizeBytes: 142_000_000,
      inUse: true,
    },
    {
      name: "unused-cache-vol",
      driver: "local",
      mountpoint: "/var/lib/docker/volumes/unused-cache-vol/_data",
      scope: "local",
      size: "18.4 MB",
      sizeBytes: 18_400_000,
      inUse: false,
    },
  ];
  let networks = [
    {
      id: "net001",
      name: "bridge",
      driver: "bridge",
      scope: "local",
      subnet: "172.17.0.0/16",
      gateway: "172.17.0.1",
      builtIn: true,
    },
    {
      id: "net002",
      name: "qutty-dev_default",
      driver: "bridge",
      scope: "local",
      subnet: "172.22.0.0/16",
      gateway: "172.22.0.1",
      builtIn: false,
    },
  ];
  let activeContext = "desktop-linux";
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
      const running = containers.filter((c) => c.state === "running").length;
      const paused = containers.filter((c) => c.state === "paused").length;
      const stopped = containers.length - running - paused;
      return Promise.resolve({
        runtime: "docker",
        engine: {
          flavor: activeContext === "desktop-linux"
            ? "Docker Desktop"
            : "Docker Engine",
          version: "28.1.1",
          os: "Docker Desktop (demo)",
          arch: "aarch64",
          cpus: 8,
          memTotalBytes: 8_589_934_592,
          memUsedBytes: 50_541_363,
          cpuTotalPercent: running > 0 ? 0.42 : 0,
          diskUsedBytes: 643_600_000,
          running,
          paused,
          stopped,
          images: images.length,
          engineState: "running",
          hasDockerDesktop: true,
        },
        contexts: [
          {
            name: "default",
            description: "Current DOCKER_HOST based configuration",
            endpoint: "unix:///var/run/docker.sock",
            current: activeContext === "default",
          },
          {
            name: "desktop-linux",
            description: "Docker Desktop",
            endpoint: "unix:///Users/demo/.docker/run/docker.sock",
            current: activeContext === "desktop-linux",
          },
        ],
        containers: containers.map((c) => ({ ...c })),
        images: images.map((i) => ({ ...i })),
        volumes: volumes.map((v) => ({ ...v })),
        networks: networks.map((n) => ({ ...n })),
        composeStacks: [
          {
            name: "qutty-dev",
            status: `running(${running})`,
            configFiles: "~/project/docker-compose.yml",
            running,
            total: containers.length,
          },
        ],
        diskUsage: [
          {
            type: "Images",
            totalCount: images.length,
            active: images.filter((i) => i.inUse).length,
            size: "483.2 MB",
            sizeBytes: 483_200_000,
            reclaimable: "194 MB",
            reclaimableBytes: 194_000_000,
            reclaimablePercent: 40,
          },
          {
            type: "Containers",
            totalCount: containers.length,
            active: running,
            size: "12.4 MB",
            sizeBytes: 12_400_000,
            reclaimable: "4.1 MB",
            reclaimableBytes: 4_100_000,
            reclaimablePercent: 33,
          },
          {
            type: "Local Volumes",
            totalCount: volumes.length,
            active: volumes.filter((v) => v.inUse).length,
            size: "160.4 MB",
            sizeBytes: 160_400_000,
            reclaimable: "18.4 MB",
            reclaimableBytes: 18_400_000,
            reclaimablePercent: 11,
          },
          {
            type: "Build Cache",
            totalCount: 6,
            active: 0,
            size: "128 MB",
            sizeBytes: 128_000_000,
            reclaimable: "128 MB",
            reclaimableBytes: 128_000_000,
            reclaimablePercent: 100,
          },
        ],
        ports: ports.map((p) => ({ ...p })),
        checkedAt: Date.now(),
      });
    },
    containersAction(req) {
      if (req.action === "remove") {
        containers = containers.filter((c) => c.id !== req.id);
        return Promise.resolve({ ok: true });
      }
      const target = containers.find((c) => c.id === req.id);
      if (!target) return Promise.resolve({ ok: false, error: "Not found" });
      if (req.action === "start" || req.action === "restart") {
        (target as { state: string; status: string }).state = "running";
        target.status = "Up just now";
      } else if (req.action === "stop") {
        (target as { state: string; status: string }).state = "exited";
        target.status = "Exited (0) just now";
      } else if (req.action === "pause") {
        (target as { state: string; status: string }).state = "paused";
        target.status = "Up 2 hours (Paused)";
      } else if (req.action === "unpause") {
        (target as { state: string; status: string }).state = "running";
        target.status = "Up 2 hours";
      }
      return Promise.resolve({ ok: true });
    },
    containersLogs(req) {
      const ts = req.timestamps ? `${new Date().toISOString()} ` : "";
      return Promise.resolve({
        ok: true,
        logs:
          `${ts}[demo ${req.runtime}] logs for ${req.id}\n${ts}Ready to accept connections\n`,
      });
    },
    containersInspect(req) {
      return Promise.resolve({
        ok: true,
        json: JSON.stringify(
          [{ Id: req.id, Kind: req.kind, Runtime: req.runtime, Demo: true }],
          null,
          2,
        ),
      });
    },
    containersDiff() {
      return Promise.resolve({
        ok: true,
        changes: [
          { kind: "C", path: "/var/lib/postgresql/data" },
          { kind: "A", path: "/tmp/qutty-health.ok" },
        ],
      });
    },
    containersRun(req) {
      const id = Math.random().toString(16).slice(2, 14);
      containers.unshift({
        id,
        name: req.name || `run-${id.slice(0, 6)}`,
        image: req.image,
        state: "running",
        status: "Up just now",
        created: "Just now",
        composeProject: "",
        composeService: "",
        networks: ["bridge"],
        cpuPercent: 0.1,
        memUsage: "16 MiB / 7.67 GiB",
        memUsageBytes: 16_777_216,
        memLimitBytes: 8_235_600_000,
        memPercent: 0.2,
        netIO: "0 B / 0 B",
        blockIO: "0 B / 0 B",
        pids: 1,
        ports: [],
        runtime: req.runtime,
      });
      return Promise.resolve({ ok: true, id });
    },
    imagesPull(req) {
      const [repository, tag = "latest"] = req.ref.split(":");
      images.unshift({
        id: Math.random().toString(16).slice(2, 14),
        repository,
        tag,
        created: "Just now",
        size: "64 MB",
        sizeBytes: 64_000_000,
        inUse: false,
        containers: 0,
      });
      return Promise.resolve({ ok: true, output: `Pulled ${req.ref}` });
    },
    imagesRemove(req) {
      images = images.filter((i) => i.id !== req.id);
      return Promise.resolve({ ok: true });
    },
    imagesHistory(req) {
      return Promise.resolve({
        ok: true,
        layers: [
          {
            id: req.id,
            createdSince: "9 days ago",
            createdBy: 'CMD ["postgres"]',
            size: "0B",
            comment: "",
          },
          {
            id: "a1b2c3d4e5f6",
            createdSince: "9 days ago",
            createdBy: "RUN apk add --no-cache tzdata",
            size: "14.2MB",
            comment: "",
          },
        ],
      });
    },
    volumesCreate(req) {
      volumes.push({
        name: req.name,
        driver: req.driver || "local",
        mountpoint: `/var/lib/docker/volumes/${req.name}/_data`,
        scope: "local",
        size: "0 B",
        sizeBytes: 0,
        inUse: false,
      });
      return Promise.resolve({ ok: true });
    },
    volumesRemove(req) {
      volumes = volumes.filter((v) => v.name !== req.name);
      return Promise.resolve({ ok: true });
    },
    networksCreate(req) {
      networks.push({
        id: Math.random().toString(16).slice(2, 14),
        name: req.name,
        driver: req.driver || "bridge",
        scope: "local",
        subnet: req.subnet || "172.24.0.0/16",
        gateway: "",
        builtIn: false,
      });
      return Promise.resolve({ ok: true });
    },
    networksRemove(req) {
      networks = networks.filter((n) => n.id !== req.id && n.name !== req.id);
      return Promise.resolve({ ok: true });
    },
    composeAction(req) {
      for (const c of containers) {
        if (c.composeProject !== req.project) continue;
        if (req.action === "up" || req.action === "restart") {
          (c as { state: string; status: string }).state = "running";
          c.status = "Up just now";
        } else if (req.action === "stop" || req.action === "down") {
          (c as { state: string; status: string }).state = "exited";
          c.status = "Exited (0) just now";
        }
      }
      return Promise.resolve({ ok: true });
    },
    systemPrune(req) {
      if (req.scope === "images" || req.scope === "all") {
        images = images.filter((i) => i.inUse);
      }
      if (req.scope === "volumes" || req.scope === "all") {
        volumes = volumes.filter((v) => v.inUse);
      }
      return Promise.resolve({
        ok: true,
        output: `Pruned ${req.scope} (demo)`,
      });
    },
    hubSearch(req) {
      const q = req.query.trim().toLowerCase() || "nginx";
      return Promise.resolve({
        ok: true,
        results: [
          {
            name: q,
            description: `Official ${q} image on Docker Hub`,
            stars: 18420,
            official: true,
            automated: false,
          },
          {
            name: `bitnami/${q}`,
            description: `Bitnami hardened container image for ${q}`,
            stars: 2140,
            official: false,
            automated: true,
          },
        ],
      });
    },
    contextUse(req) {
      activeContext = req.name;
      return Promise.resolve({ ok: true });
    },
    engineWake() {
      return Promise.resolve({ ok: true, message: "Engine already running." });
    },
    portsKill(req) {
      ports = ports.filter((p) => p.pid !== req.pid);
      return Promise.resolve({ ok: true });
    },
  };
}
