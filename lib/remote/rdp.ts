// Windows Remote Desktop (RDP) `.rdp` file generator/parser & cross-platform FreeRDP argv builder.

import { clampPort, isSafeRemoteHost, type RdpConnection } from "./store.ts";

/**
 * Generate a standard Microsoft `.rdp` connection file (works with Windows `mstsc.exe`,
 * macOS Windows App / Microsoft Remote Desktop, and Linux Remmina).
 * Never embeds passwords in the `.rdp` file.
 */
export function generateRdpFile(conn: RdpConnection): string {
  const addr = conn.port !== 3389 ? `${conn.host}:${conn.port}` : conn.host;
  const lines = [
    `full address:s:${addr}`,
    `screen mode id:i:${conn.fullscreen ? 2 : 1}`,
    `desktopwidth:i:${conn.width}`,
    `desktopheight:i:${conn.height}`,
    `session bpp:i:32`,
    `redirectclipboard:i:${conn.clipboard ? 1 : 0}`,
    `prompt for credentials:i:1`,
    `authentication level:i:${conn.ignoreCert ? 0 : 2}`,
    `negotiate security layer:i:1`,
  ];
  if (conn.username) lines.push(`username:s:${conn.username}`);
  if (conn.domain) lines.push(`domain:s:${conn.domain}`);
  if (conn.driveRedirect) lines.push(`drivestoredirect:s:*`);
  if (conn.gateway) {
    lines.push(`gatewayhostname:s:${conn.gateway}`);
    lines.push(`gatewayusagemethod:i:1`);
  }
  return `${lines.join("\r\n")}\r\n`;
}

/**
 * Parse a standard Microsoft `.rdp` file into a partial `RdpConnection` ready for the Connection
 * Manager (ignores unknown keys and never reads encrypted password blobs).
 */
export function parseRdpFile(
  text: string,
  fallbackName = "Imported RDP",
): Omit<RdpConnection, "id"> | undefined {
  const fields = new Map<string, string>();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const m = /^([^:]+):[isb]:(.*)$/.exec(line);
    if (m) fields.set(m[1].trim().toLowerCase(), m[2].trim());
  }
  const fullAddr = fields.get("full address");
  if (!fullAddr) return undefined;

  let host = fullAddr;
  let port = 3389;
  const colon = fullAddr.lastIndexOf(":");
  if (colon > 0 && !fullAddr.endsWith("]")) {
    host = fullAddr.slice(0, colon);
    port = clampPort(fullAddr.slice(colon + 1), 3389);
  }
  if (!isSafeRemoteHost(host)) return undefined;

  const width = Math.max(
    640,
    Math.min(
      7680,
      Number.parseInt(fields.get("desktopwidth") ?? "1920", 10) || 1920,
    ),
  );
  const height = Math.max(
    480,
    Math.min(
      4320,
      Number.parseInt(fields.get("desktopheight") ?? "1080", 10) || 1080,
    ),
  );
  const username = fields.get("username") || undefined;
  const domain = fields.get("domain") || undefined;
  const gateway = fields.get("gatewayhostname") || undefined;

  return {
    name: fallbackName || host,
    host,
    port,
    ...(username ? { username } : {}),
    ...(domain ? { domain } : {}),
    width,
    height,
    fullscreen: fields.get("screen mode id") === "2",
    clipboard: fields.get("redirectclipboard") !== "0",
    driveRedirect: Boolean(fields.get("drivestoredirect")),
    ...(gateway && isSafeRemoteHost(gateway) ? { gateway } : {}),
    ignoreCert: fields.get("authentication level") === "0",
  };
}

/**
 * Build a safe FreeRDP (`xfreerdp3` / `xfreerdp` / `sdl-freerdp` / `wlfreerdp`) argv.
 * Never includes a password in argv (uses `/from-stdin` when a password is supplied via stdin).
 */
export function freerdpArgv(
  conn: RdpConnection,
  opts: { passwordOnStdin?: boolean } = {},
): string[] {
  if (!isSafeRemoteHost(conn.host)) {
    throw new Error("Invalid RDP hostname");
  }
  const args: string[] = [
    `/v:${conn.host}:${conn.port}`,
    `/t:${conn.name}`,
    conn.fullscreen ? "/f" : `/size:${conn.width}x${conn.height}`,
    conn.clipboard ? "+clipboard" : "-clipboard",
    conn.ignoreCert ? "/cert:ignore" : "/cert:tofu",
    "/dynamic-resolution",
  ];
  if (conn.username) args.push(`/u:${conn.username}`);
  if (conn.domain) args.push(`/d:${conn.domain}`);
  if (conn.gateway) args.push(`/g:${conn.gateway}`);
  if (conn.driveRedirect) args.push("+home-drive");
  if (opts.passwordOnStdin) args.push("/from-stdin");
  return args;
}
