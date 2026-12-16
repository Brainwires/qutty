import { assertEquals, assertMatch } from "@std/assert";
import {
  containersTitle,
  isSafeContainerId,
  localhostUrlForPort,
  parseContainersJson,
  parseDockerPorts,
  parseLsofListeningPorts,
  parseSsListeningPorts,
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
