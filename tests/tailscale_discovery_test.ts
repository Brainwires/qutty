import { assertEquals } from "@std/assert";
import { parseTailscaleStatusJson } from "../lib/ssh/termius.ts";
import { mergeTakeoverHosts } from "../lib/ptyd/remote-takeover.ts";

Deno.test("parseTailscaleStatusJson sorts online peers first, then alphabetically, and strips MagicDNS trailing dots", () => {
  const sample = JSON.stringify({
    Peer: {
      p1: {
        HostName: "zeta-box",
        DNSName: "zeta-box.tailnet.ts.net.",
        TailscaleIPs: ["100.64.0.9"],
        OS: "linux",
        Online: true,
        Tags: ["tag:homelab"],
      },
      p2: {
        HostName: "alpha-offline",
        DNSName: "alpha-offline.tailnet.ts.net.",
        TailscaleIPs: ["100.64.0.2"],
        OS: "windows",
        Online: false,
      },
      p3: {
        HostName: "beta-mini",
        DNSName: "beta-mini.tailnet.ts.net.",
        TailscaleIPs: ["100.64.0.3"],
        OS: "macOS",
        Online: true,
      },
    },
  });

  const hosts = parseTailscaleStatusJson(sample);
  assertEquals(hosts.map((h) => [h.alias, h.state, h.hostName]), [
    ["beta-mini", "online", "beta-mini.tailnet.ts.net"],
    ["zeta-box", "online", "zeta-box.tailnet.ts.net"],
    ["alpha-offline", "offline", "alpha-offline.tailnet.ts.net"],
  ]);
  assertEquals(hosts[1].tags, ["tailscale", "homelab"]);
  assertEquals(hosts[0].detail, "macOS · 100.64.0.3");
});

Deno.test("mergeTakeoverHosts enriches matching SSH aliases with Tailscale online status and appends unique Tailscale peers online-first", () => {
  const merged = mergeTakeoverHosts(
    [
      { alias: "mini", hostName: "mini.tailnet.ts.net", user: "alex" },
      { alias: "prod", hostName: "10.0.0.5" },
    ],
    [
      {
        name: "Mac Studio",
        transport: "tailscale",
        online: true,
        sshAlias: "studio.tailnet.ts.net",
      },
    ],
    [
      {
        provider: "tailscale",
        alias: "mini",
        hostName: "mini.tailnet.ts.net",
        state: "online",
        detail: "macOS · 100.64.0.11",
      },
      {
        provider: "tailscale",
        alias: "sleepy-pi",
        hostName: "sleepy-pi.tailnet.ts.net",
        state: "offline",
        detail: "linux · 100.64.0.44",
      },
      {
        provider: "tailscale",
        alias: "linux-dev",
        hostName: "linux-dev.tailnet.ts.net",
        state: "online",
        detail: "linux · 100.64.0.22",
      },
    ],
  );

  // Saved SSH host `mini` was enriched in place rather than duplicated.
  assertEquals(merged.length, 5);
  assertEquals(merged[0].label, "mini");
  assertEquals(merged[0].online, true);
  assertEquals(merged[0].provider, "Tailscale");
  assertEquals(merged[0].subtitle, "mini.tailnet.ts.net · macOS · 100.64.0.11");

  // Unmatched SSH host stays clean.
  assertEquals(merged[1].label, "prod");
  assertEquals(merged[1].online, undefined);

  // Qutty Remote peer preserved.
  assertEquals(merged[2].label, "Mac Studio");
  assertEquals(merged[2].provider, "Tailscale");

  // Discovered Tailscale peers appear online-first.
  assertEquals(merged[3].label, "linux-dev");
  assertEquals(merged[3].online, true);
  assertEquals(merged[3].target, { host: "linux-dev.tailnet.ts.net" });
  assertEquals(merged[4].label, "sleepy-pi");
  assertEquals(merged[4].online, false);
});
