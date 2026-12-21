import { assertEquals, assertMatch } from "@std/assert";
import {
  containersTitle,
  detectEngineFlavor,
  formatByteSize,
  isSafeContainerId,
  isSafeImageRef,
  isSafeResourceName,
  localhostUrlForPort,
  parseByteSize,
  parseComposeLsJson,
  parseContainerDiff,
  parseContainersJson,
  parseContainerStatsJson,
  parseContextsJson,
  parseDockerPorts,
  parseEngineInfoJson,
  parseHubSearchJson,
  parseImageHistoryJson,
  parseImagesJson,
  parseLsofListeningPorts,
  parseNetworksJson,
  parseSsListeningPorts,
  parseSystemDfJson,
  parseVolumesJson,
  sanitizeContainersTile,
} from "../lib/containers/parse.ts";
import { createDemoContainers } from "../lib/containers/demo.ts";

Deno.test("containers: sanitizeContainersTile, titles, and container ID safety", () => {
  assertEquals(sanitizeContainersTile({ tab: "ports", filter: " 3000 " }), {
    tab: "ports",
    filter: "3000",
  });
  assertEquals(containersTitle({ tab: "ports" }), "Dev Ports");
  assertEquals(containersTitle({}), "Containers & Ports");
  assertEquals(isSafeContainerId("a1b2c3d4e5f6"), true);
  assertEquals(isSafeContainerId("-rf /"), false);
  assertEquals(localhostUrlForPort(3000), "http://localhost:3000");
  assertEquals(localhostUrlForPort(8443), "https://localhost:8443");
});

Deno.test("containers: parses Docker NDJSON and Podman JSON array outputs with ports", () => {
  const dockerOut = [
    JSON.stringify({
      ID: "a1b2c3d4e5f67890",
      Names: "web-dev",
      Image: "denoland/deno:latest",
      State: "running",
      Status: "Up 3 hours",
      Ports: "0.0.0.0:3000->3000/tcp, 9229/tcp",
    }),
    JSON.stringify({
      ID: "ff00112233445566",
      Names: "db-old",
      Image: "postgres:16",
      State: "exited",
      Status: "Exited (0) 2 days ago",
      Ports: "",
    }),
  ].join("\n");

  const list = parseContainersJson(dockerOut, "docker");
  assertEquals(list.length, 2);
  assertEquals(list[0].name, "web-dev");
  assertEquals(list[0].state, "running");
  assertEquals(list[0].ports.length, 2);
  assertEquals(list[0].ports[0].hostPort, 3000);
  assertEquals(list[1].state, "exited");

  const podmanOut = JSON.stringify([
    {
      Id: "1234567890abcdef",
      Names: ["/cache"],
      Image: "redis:7",
      State: "running",
      Ports: [{ host_port: 6379, container_port: 6379, protocol: "tcp" }],
    },
  ]);
  const pod = parseContainersJson(podmanOut, "podman");
  assertEquals(pod.length, 1);
  assertEquals(pod[0].name, "cache");
  assertEquals(pod[0].ports[0].hostPort, 6379);

  assertEquals(parseDockerPorts("127.0.0.1:8080->80/tcp")[0].hostPort, 8080);
});

Deno.test("containers: parses lsof and ss listening port tables", () => {
  const lsof = [
    "COMMAND   PID USER   FD   TYPE DEVICE SIZE/OFF NODE NAME",
    "deno    12345 dev   21u  IPv4 0x123      0t0  TCP 127.0.0.1:3000 (LISTEN)",
    "node    22222 dev   18u  IPv6 0x456      0t0  TCP [::1]:5173 (LISTEN)",
  ].join("\n");
  const lsofPorts = parseLsofListeningPorts(lsof);
  assertEquals(lsofPorts.length, 2);
  assertEquals(lsofPorts[0].port, 3000);
  assertEquals(lsofPorts[0].process, "deno");
  assertEquals(lsofPorts[1].port, 5173);

  const ss = [
    "State  Recv-Q Send-Q Local Address:Port Peer Address:Port Process",
    'LISTEN 0      128    127.0.0.1:8000     0.0.0.0:*         users:(("python3",pid=9988,fd=3))',
  ].join("\n");
  const ssPorts = parseSsListeningPorts(ss);
  assertEquals(ssPorts.length, 1);
  assertEquals(ssPorts[0].port, 8000);
  assertEquals(ssPorts[0].pid, 9988);
  assertEquals(ssPorts[0].process, "python3");
});

Deno.test("demo containers backend: snapshot, action, logs, and portsKill work", async () => {
  const demo = createDemoContainers();
  const snap = await demo.containersSnapshot();
  assertEquals(snap.containers.length, 2);
  assertEquals(snap.ports.length, 2);

  const stop = await demo.containersAction({
    runtime: "docker",
    id: snap.containers[0].id,
    action: "stop",
  });
  assertEquals(stop.ok, true);

  const logs = await demo.containersLogs({
    runtime: "docker",
    id: snap.containers[0].id,
  });
  assertEquals(logs.ok, true);
  assertMatch(logs.logs, /Ready to accept connections/);

  const kill = await demo.portsKill({ pid: 42100 });
  assertEquals(kill.ok, true);
  const after = await demo.containersSnapshot();
  assertEquals(after.ports.length, 1);
});

Deno.test("docker workbench: parsers for images, volumes, networks, compose, stats, df, contexts, engine, hub & diff", () => {
  assertEquals(parseByteSize("6.16GB"), 6_160_000_000);
  assertEquals(parseByteSize("512 MiB"), 536_870_912);
  assertEquals(formatByteSize(6_160_000_000), "6.16 GB");
  assertEquals(isSafeImageRef("ghcr.io/brainwires/qutty:1.0.0"), true);
  assertEquals(isSafeImageRef("bad; rm -rf /"), false);
  assertEquals(isSafeResourceName("qutty-dev_default"), true);

  // Images
  const imgs = parseImagesJson(
    [
      JSON.stringify({
        ID: "be29b08a3dc4",
        Repository: "rtc-testenv",
        Tag: "06440064634d",
        CreatedSince: "9 days ago",
        Size: "6.16GB",
      }),
      JSON.stringify({
        ID: "4a4531231a32",
        Repository: "public.ecr.aws/supabase/studio",
        Tag: "v2.190.3",
        CreatedSince: "11 days ago",
        Size: "585MB",
      }),
    ].join("\n"),
    new Set(["rtc-testenv:06440064634d"]),
  );
  assertEquals(imgs.length, 2);
  assertEquals(imgs[0].inUse, true);
  assertEquals(imgs[1].inUse, false);

  // Volumes & Networks
  const vols = parseVolumesJson(
    JSON.stringify({
      Name: "pgdata",
      Driver: "local",
      Mountpoint: "/var/lib/docker/volumes/pgdata/_data",
    }),
    new Set(["pgdata"]),
  );
  assertEquals(vols[0].inUse, true);
  const nets = parseNetworksJson(
    [
      JSON.stringify({
        ID: "abc123456789",
        Name: "bridge",
        Driver: "bridge",
        Scope: "local",
      }),
      JSON.stringify({
        ID: "def987654321",
        Name: "app-net",
        Driver: "bridge",
        Scope: "local",
      }),
    ].join("\n"),
  );
  assertEquals(nets.find((n) => n.name === "bridge")?.builtIn, true);
  assertEquals(nets.find((n) => n.name === "app-net")?.builtIn, false);

  // Stats, System DF, Contexts, Engine Flavor
  const stats = parseContainerStatsJson(
    JSON.stringify({
      ID: "a1b2c3d4e5f6",
      Name: "web",
      CPUPerc: "1.25%",
      MemUsage: "128MiB / 8GiB",
      MemPerc: "1.56%",
      NetIO: "1MB / 2MB",
      BlockIO: "0B / 4MB",
      PIDs: "12",
    }),
  );
  assertEquals(stats[0].cpuPercent, 1.25);
  assertEquals(stats[0].pids, 12);

  const df = parseSystemDfJson(
    [
      JSON.stringify({
        Type: "Images",
        TotalCount: "31",
        Active: "2",
        Size: "33.34GB",
        Reclaimable: "30.1GB (90%)",
      }),
      JSON.stringify({
        Type: "Build Cache",
        TotalCount: "14",
        Active: "0",
        Size: "4.2GB",
        Reclaimable: "4.2GB (100%)",
      }),
    ].join("\n"),
  );
  assertEquals(df.length, 2);
  assertEquals(df[0].reclaimablePercent, 90);

  const ctxs = parseContextsJson(
    JSON.stringify({
      Name: "colima",
      Description: "colima",
      DockerEndpoint: "unix:///colima.sock",
      Current: true,
    }),
  );
  assertEquals(ctxs[0].current, true);
  assertEquals(
    detectEngineFlavor("docker", "Ubuntu 24.04", "default"),
    "Docker Engine",
  );
  assertEquals(
    detectEngineFlavor("docker", "OrbStack", "orbstack"),
    "OrbStack",
  );
  assertEquals(
    detectEngineFlavor("docker", "Docker Desktop", "desktop-linux"),
    "Docker Desktop",
  );
  assertEquals(detectEngineFlavor("podman", "Fedora"), "Podman");

  const info = parseEngineInfoJson(
    JSON.stringify({
      ServerVersion: "28.1.1",
      OperatingSystem: "Ubuntu 24.04 LTS",
      Architecture: "x86_64",
      NCPU: 16,
      MemTotal: 34_359_738_368,
    }),
    "docker",
    "default",
  );
  assertEquals(info?.flavor, "Docker Engine");
  assertEquals(info?.version, "28.1.1");

  // Compose, Hub search, Image history, Diff
  const ctrs = parseContainersJson(
    JSON.stringify({
      ID: "112233445566",
      Names: "api-1",
      Image: "node:22",
      State: "running",
      Status: "Up 1h",
      Labels: "com.docker.compose.project=myapp,com.docker.compose.service=api",
    }),
    "docker",
  );
  const stacks = parseComposeLsJson("", ctrs);
  assertEquals(stacks.length, 1);
  assertEquals(stacks[0].name, "myapp");
  assertEquals(stacks[0].running, 1);

  const hub = parseHubSearchJson(
    JSON.stringify({
      Name: "postgres",
      Description: "PostgreSQL",
      StarCount: "10500",
      IsOfficial: "[OK]",
    }),
  );
  assertEquals(hub[0].official, true);
  assertEquals(hub[0].stars, 10500);

  const hist = parseImageHistoryJson(
    JSON.stringify({
      ID: "sha256:abcdef123456",
      CreatedSince: "2 days ago",
      CreatedBy: 'CMD ["sh"]',
      Size: "0B",
    }),
  );
  assertEquals(hist[0].id, "abcdef123456");

  const diff = parseContainerDiff("A /tmp/foo\nC /etc/hosts\nD /tmp/old\n");
  assertEquals(diff.length, 3);
  assertEquals(diff[0], { kind: "A", path: "/tmp/foo" });
});

Deno.test("demo docker workbench: full lifecycle for run, pull, volumes, networks, compose, prune, hub, and context", async () => {
  const demo = createDemoContainers();
  const snap = await demo.containersSnapshot();
  assertEquals(snap.images?.length, 3);
  assertEquals(snap.volumes?.length, 2);
  assertEquals(snap.networks?.length, 2);
  assertEquals(snap.composeStacks?.length, 1);
  assertEquals(snap.diskUsage?.length, 4);

  assertEquals(
    (await demo.imagesPull!({ runtime: "docker", ref: "nginx:alpine" })).ok,
    true,
  );
  assertEquals(
    (await demo.containersRun!({
      runtime: "docker",
      image: "nginx:alpine",
      name: "demo-web",
    })).ok,
    true,
  );
  assertEquals(
    (await demo.volumesCreate!({ runtime: "docker", name: "extra-vol" })).ok,
    true,
  );
  assertEquals(
    (await demo.networksCreate!({ runtime: "docker", name: "extra-net" })).ok,
    true,
  );
  assertEquals(
    (await demo.composeAction!({
      runtime: "docker",
      project: "qutty-dev",
      action: "stop",
    })).ok,
    true,
  );
  assertEquals(
    (await demo.hubSearch!({ runtime: "docker", query: "redis" })).results
      .length,
    2,
  );
  assertEquals((await demo.contextUse!({ name: "default" })).ok, true);
  assertEquals(
    (await demo.systemPrune!({ runtime: "docker", scope: "images" })).ok,
    true,
  );

  const after = await demo.containersSnapshot();
  assertEquals(after.engine?.flavor, "Docker Engine");
  assertEquals(after.volumes?.some((v) => v.name === "extra-vol"), true);
  assertEquals(after.networks?.some((n) => n.name === "extra-net"), true);
});
