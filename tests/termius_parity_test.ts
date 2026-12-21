import { assert, assertEquals, assertThrows } from "@std/assert";
import {
  buildSessionLogFilename,
  BUILTIN_SNIPPETS,
  chmodBitsToOctal,
  chmodBitsToSymbolic,
  extractSnippetVars,
  filterSnippets,
  folderAncestors,
  isSafeSerialDevice,
  moshArgv,
  normalizeFolderPath,
  octalToChmodBits,
  parseAwsEc2Json,
  parseAzureVmsJson,
  parseDoctlDropletsJson,
  parseGcloudInstancesJson,
  parseKnownHosts,
  parseMultipassJson,
  parseTailscaleStatusJson,
  removeKnownHostLine,
  renderSnippetCommand,
  resolveInheritedHost,
  serialCommand,
  telnetArgv,
} from "../lib/ssh/termius.ts";
import { parsePublicKeyLine } from "../lib/ssh/keys.ts";
import {
  hostsOf,
  parseSshConfig,
  type SshHost,
  upsertHost,
} from "../lib/ssh-config.ts";
import { formFromHost, hostInputFromForm } from "../lib/connections.ts";
import { createDemoSsh } from "../lib/ssh-demo.ts";

Deno.test("#198 snippets: extract {{vars}}, render, and filter", () => {
  assert(BUILTIN_SNIPPETS.length >= 5);
  assertEquals(
    extractSnippetVars(
      "sudo systemctl restart {{service}} && journalctl -u {{service}} -n {{lines}}",
    ),
    ["service", "lines"],
  );
  // Go-template syntax like {{.Names}} is NOT captured as a snippet variable
  assertEquals(
    extractSnippetVars('docker ps --format "{{.Names}} {{.Status}}"'),
    [],
  );
  assertEquals(
    renderSnippetCommand("tail -n {{lines}} -f {{log_path}}", {
      lines: "100",
      log_path: "/var/log/syslog",
    }),
    "tail -n 100 -f /var/log/syslog",
  );
  const filtered = filterSnippets(BUILTIN_SNIPPETS, "systemd");
  assertEquals(filtered.length, 1);
  assertEquals(filtered[0].id, "sys-service-restart");
});

Deno.test("#199/#200/#206 protocols: Mosh, Serial, Telnet argv & validation", () => {
  assertEquals(moshArgv({ alias: "prod-api" }), ["--", "prod-api"]);
  assertEquals(
    moshArgv({ user: "ops", host: "10.0.0.2", port: 2222 }),
    ["--ssh=ssh -p 2222", "--", "ops@10.0.0.2"],
  );

  assertEquals(telnetArgv("192.168.1.1", 23), ["192.168.1.1", "23"]);
  assertThrows(() => telnetArgv("-badhost"));

  assert(isSafeSerialDevice("/dev/cu.usbserial-0001"));
  assert(isSafeSerialDevice("/dev/ttyUSB0"));
  assert(isSafeSerialDevice("COM3"));
  assertEquals(isSafeSerialDevice("/dev/tty; rm -rf /"), false);

  assertEquals(
    serialCommand(
      { device: "/dev/cu.usbserial-0001", baudRate: 115200 },
      "darwin",
    ),
    { program: "screen", args: ["/dev/cu.usbserial-0001", "115200"] },
  );
  assertEquals(
    serialCommand(
      {
        device: "COM4",
        baudRate: 9600,
        parity: "even",
        flowControl: "hardware",
      },
      "windows",
    ),
    { program: "plink", args: ["-serial", "COM4", "-sercfg", "9600,8,e,1,R"] },
  );
});

Deno.test("#202/#203 nested folders inheritance + reusable identities + FIDO2 keys", () => {
  assertEquals(
    normalizeFolderPath("  Client A /  Prod / US-East  "),
    "Client A / Prod / US-East",
  );
  assertEquals(folderAncestors("Client A / Prod / US-East"), [
    "Client A",
    "Client A / Prod",
    "Client A / Prod / US-East",
  ]);

  const baseHost: SshHost = {
    alias: "app-1",
    aliases: ["app-1"],
    hostName: "10.1.2.3",
    folder: "Client A / Prod / US-East",
    directives: [],
    source: "qutty.conf",
    editable: true,
  };
  const resolved = resolveInheritedHost(
    baseHost,
    [
      {
        path: "Client A",
        user: "ubuntu",
        proxyJump: "bastion-root",
        tint: "blue",
      },
      {
        path: "Client A / Prod",
        identityId: "id-prod",
        tint: "red",
        protocol: "mosh",
      },
    ],
    [
      {
        id: "id-prod",
        name: "Prod FIDO2",
        user: "deploy",
        identityFile: "~/.ssh/id_ed25519_sk",
      },
    ],
  );
  assertEquals(resolved.user, "deploy"); // Identity overrides parent folder user
  assertEquals(resolved.identityFile, "~/.ssh/id_ed25519_sk");
  assertEquals(resolved.proxyJump, "bastion-root"); // Inherited from Client A
  assertEquals(resolved.tint, "red"); // Child folder overrides parent tint
  assertEquals(resolved.protocol, "mosh");
  assertEquals(resolved.inheritedFrom, "Client A / Prod");

  // FIDO2 hardware public key parsing
  const fido = parsePublicKeyLine(
    "sk-ssh-ed25519@openssh.com AAAAGnNrLXNzaC1lZDI1NTE5QG9wZW5zc2guY29t yubikey@mac",
  );
  assertEquals(fido?.keyType, "ED25519-SK (FIDO2)");
  assertEquals(fido?.comment, "yubikey@mac");

  // Roundtrip through ssh-config `# qutty: {...}` + HostForm
  const conf = upsertHost("", {
    alias: "mosh-box",
    hostName: "mosh.example.com",
    protocol: "mosh",
    folder: "Client A / Prod",
    identityId: "id-prod",
    logSession: true,
  });
  const parsed = hostsOf(parseSshConfig(conf), "qutty.conf", true)[0];
  assertEquals(parsed.protocol, "mosh");
  assertEquals(parsed.folder, "Client A / Prod");
  assertEquals(parsed.identityId, "id-prod");
  assertEquals(parsed.logSession, true);

  const form = formFromHost(parsed);
  const back = hostInputFromForm(form);
  assert(back.input !== undefined);
  assertEquals(back.input.protocol, "mosh");
  assertEquals(back.input.folder, "Client A / Prod");
  assertEquals(back.input.logSession, true);
});

Deno.test("#204 local-CLI cloud & Tailscale discovery parsers", () => {
  const ts = parseTailscaleStatusJson(JSON.stringify({
    Peer: {
      k1: {
        HostName: "build-mac",
        DNSName: "build-mac.tail.ts.net.",
        TailscaleIPs: ["100.64.0.5"],
        OS: "macOS",
        Online: true,
        Tags: ["tag:ci"],
      },
    },
  }));
  assertEquals(ts.length, 1);
  assertEquals(ts[0].alias, "build-mac");
  assertEquals(ts[0].hostName, "build-mac.tail.ts.net");
  assert(ts[0].tags.includes("ci"));

  const aws = parseAwsEc2Json(JSON.stringify({
    Reservations: [{
      Instances: [{
        InstanceId: "i-1234",
        PublicIpAddress: "54.1.2.3",
        State: { Name: "running" },
        Placement: { AvailabilityZone: "us-east-1a" },
        Tags: [{ Key: "Name", Value: "Prod Web 1" }],
      }],
    }],
  }));
  assertEquals(aws[0].alias, "prod-web-1");
  assertEquals(aws[0].user, "ec2-user");

  const gcp = parseGcloudInstancesJson(JSON.stringify([{
    name: "gke-node-1",
    status: "RUNNING",
    zone: "projects/p/zones/us-central1-a",
    networkInterfaces: [{ accessConfigs: [{ natIP: "34.1.2.3" }] }],
  }]));
  assertEquals(gcp[0].hostName, "34.1.2.3");
  assertEquals(gcp[0].region, "us-central1-a");

  const az = parseAzureVmsJson(JSON.stringify([{
    name: "az-box",
    publicIps: "20.1.2.3",
    location: "eastus",
    osProfile: { adminUsername: "azureuser" },
  }]));
  assertEquals(az[0].user, "azureuser");

  const doc = parseDoctlDropletsJson(JSON.stringify([{
    name: "do-api",
    status: "active",
    region: { slug: "nyc3" },
    networks: { v4: [{ ip_address: "167.1.2.3", type: "public" }] },
  }]));
  assertEquals(doc[0].hostName, "167.1.2.3");

  const mp = parseMultipassJson(JSON.stringify({
    list: [{ name: "dev-vm", state: "Running", ipv4: ["192.168.64.5"] }],
  }));
  assertEquals(mp[0].user, "ubuntu");
});

Deno.test("#201/#205 known_hosts editor, session log filename, chmod grid, and demo RPCs", async () => {
  const raw = [
    "# comment",
    "web-1.example.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAITestKey1234567890",
    "|1|salt==|hash== ecdsa-sha2-nistp256 AAAAE2VjZHNhLXNoYTItbmlzdHAyNTY=",
  ].join("\n");
  const parsed = parseKnownHosts(raw);
  assertEquals(parsed.length, 2);
  assertEquals(parsed[0].lineNumber, 2);
  assertEquals(parsed[0].hashed, false);
  assertEquals(parsed[1].hashed, true);

  const removed = removeKnownHostLine(raw, 2);
  assertEquals(parseKnownHosts(removed).length, 1);

  const fname = buildSessionLogFilename(
    "prod/api 1",
    new Date("2026-12-21T10:30:05Z"),
  );
  assertEquals(fname, "prod_api_1-20261221-103005.log");

  // Chmod visual rwx <-> octal conversion
  const bits = octalToChmodBits("755");
  assertEquals(chmodBitsToSymbolic(bits), "rwxr-xr-x");
  bits.other.x = false;
  assertEquals(chmodBitsToOctal(bits), "754");

  // Demo backend Termius RPCs
  const demo = createDemoSsh(() => {});
  const kh = await demo.sshKnownHosts();
  assertEquals(kh.length, 2);
  assertEquals((await demo.sshRemoveKnownHost(1)).length, 1);
  const disc = await demo.sshDiscoverHosts();
  assert(disc.hosts.length >= 2);
  assert((await demo.sshSerialPorts()).length >= 1);
  assert((await demo.sshLocalList()).entries.length >= 2);
});
