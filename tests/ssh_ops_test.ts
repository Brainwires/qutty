import { assertEquals, assertMatch } from "@std/assert";
import {
  buildCopyIdCommand,
  parsePublicKeyLine,
  parseSshAddList,
  validateKeyGenName,
} from "../lib/ssh/keys.ts";
import {
  buildPortForwardMap,
  clusterGroupsFromHosts,
  formatJumpChain,
  parseJumpChain,
  resolveHostJumpPath,
} from "../lib/ssh/jump-chain.ts";
import type { SshHost } from "../lib/ssh-config.ts";
import { createDemoSsh } from "../lib/ssh-demo.ts";

function host(partial: Partial<SshHost> & { alias: string }): SshHost {
  return {
    aliases: [partial.alias],
    directives: [],
    source: "~/.ssh/qutty.conf",
    editable: true,
    ...partial,
  };
}

Deno.test("ssh-ops: key name validation, .pub parser, ssh-add -l parser, and ssh-copy-id builder", () => {
  assertEquals(validateKeyGenName("id_ed25519_prod"), null);
  assertMatch(validateKeyGenName("../evil") ?? "", /no slashes|letters/i);
  assertMatch(validateKeyGenName("config") ?? "", /reserved/i);

  const pub = parsePublicKeyLine(
    "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAITestKey alice@workstation\n",
  );
  assertEquals(pub?.keyType, "ED25519");
  assertEquals(pub?.comment, "alice@workstation");

  const loaded = parseSshAddList([
    "256 SHA256:abc123 alice@workstation (ED25519)",
    "4096 SHA256:def456 /Users/alice/.ssh/id_rsa (RSA)",
  ].join("\n"));
  assertEquals(loaded.length, 2);
  assertEquals(loaded[0].bits, 256);
  assertEquals(loaded[0].keyType, "ED25519");
  assertEquals(loaded[1].fingerprint, "SHA256:def456");

  assertEquals(
    buildCopyIdCommand("/home/a/.ssh/id_ed25519.pub", { alias: "prod-1" }),
    "ssh-copy-id -i /home/a/.ssh/id_ed25519.pub prod-1",
  );
});

Deno.test("ssh-ops: Bastion/ProxyJump chain parser, formatter, and cycle-safe recursive resolver", () => {
  const hops = parseJumpChain("ops@bastion1:2222, bastion2");
  assertEquals(hops, [
    { raw: "ops@bastion1:2222", user: "ops", host: "bastion1", port: 2222 },
    { raw: "bastion2", host: "bastion2" },
  ]);
  assertEquals(formatJumpChain(["bastion1", "bastion2"]), "bastion1,bastion2");

  const hosts = [
    host({ alias: "bastion-eu" }),
    host({ alias: "jump-internal", proxyJump: "bastion-eu" }),
    host({ alias: "prod-db", proxyJump: "jump-internal" }),
  ];
  assertEquals(resolveHostJumpPath(hosts[2], hosts), [
    "bastion-eu",
    "jump-internal",
    "prod-db",
  ]);
});

Deno.test("ssh-ops: Port-Forward topology map and tag-based cluster grouping", () => {
  const h1 = host({
    alias: "web-1",
    tags: ["prod", "eu"],
    forwards: ["L 8080:localhost:80", "R 9000:localhost:3000", "D 1080"],
    directives: [{ key: "LocalForward", value: "5432 db.internal:5432" }],
  });
  const edges = buildPortForwardMap(h1);
  assertEquals(edges.length, 4);
  assertEquals(edges[0].kind, "L");
  assertEquals(edges[0].leftEnd, "localhost:8080");
  assertEquals(edges[0].rightEnd, "localhost:80");
  assertEquals(edges[1].kind, "R");
  assertEquals(edges[2].kind, "D");
  assertEquals(edges[3].rightEnd, "db.internal:5432");

  const clusters = clusterGroupsFromHosts([
    h1,
    host({ alias: "web-2", tags: ["prod", "us"] }),
    host({ alias: "web-3", tags: ["prod"] }),
    host({ alias: "solo", tags: ["staging"] }),
  ]);
  assertEquals(clusters.length, 1);
  assertEquals(clusters[0].tag, "prod");
  assertEquals(clusters[0].hosts.map((x) => x.alias), [
    "web-1",
    "web-2",
    "web-3",
  ]);
});

Deno.test("demo ssh: sshKeys and sshKeyGen return expected entries", async () => {
  const demo = createDemoSsh(() => {});
  const keys = await demo.sshKeys();
  assertEquals(keys.length, 1);
  assertEquals(keys[0].loadedInAgent, true);
  const created = await demo.sshKeyGen({
    name: "id_ed25519_ci",
    type: "ed25519",
    comment: "ci@qutty",
  });
  assertEquals(created.name, "id_ed25519_ci");
  assertEquals(created.keyType, "ED25519");
});
