#!/usr/bin/env -S deno run -A
/**
 * Qutty CLI (`qutty` / `deno task cli`) — Rex-inspired workspace & agent control plane (#222, #223, #225).
 *
 * Commands:
 *   qutty tile list [--json]
 *   qutty tile inspect <id|kind> [--json]
 *   qutty tile call <id> <method> [json-params] [--json]
 *   qutty config check [path] [--json]
 *   qutty config migrate [--apply] [--json]
 *   qutty keymap [--platform mac|linux|win] [--json]
 *   qutty skill setup [--harness all|detected|claude|gemini|codex|opencode|cursor|goose|aider] [--json]
 */

import {
  buildKeymapReport,
  checkConfigText,
  formatKeymapTable,
  formatTileListTable,
  type LiveTileSnapshot,
  TILE_API_SCHEMAS,
  type TileApiIpcRequest,
  type TileApiIpcResponse,
  type TileApiKind,
  type TileInspectResult,
} from "../lib/workspace/tile-api.ts";
import { parseQuttyConfig } from "../lib/qutty-config.ts";
import type { KeyPlatform } from "../lib/workspace/keys.ts";
import {
  readConfigFile,
  resolveConfigFilePath,
} from "../desktop/config-file.ts";
import {
  getQuttySkillStatus,
  installQuttySkill,
  uninstallQuttySkill,
} from "../desktop/qutty-skill.ts";
import {
  applyTerminalConfigMigration,
  detectTerminalConfigMigration,
} from "../desktop/config-migrate.ts";
import { privateUserDir } from "../desktop/hub-socket.ts";
import {
  SKILL_HARNESSES,
  type SkillHarnessId,
} from "../lib/agent/qutty-skill.ts";

const enc = new TextEncoder();
const dec = new TextDecoder();

function hasFlag(args: string[], flag: string): boolean {
  return args.includes(flag);
}

function flagValue(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx >= 0 && idx + 1 < args.length) return args[idx + 1];
  const prefix = `${flag}=`;
  const eq = args.find((a) => a.startsWith(prefix));
  return eq ? eq.slice(prefix.length) : undefined;
}

function positionalArgs(args: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--platform" || a === "--harness" || a === "--socket") {
      i++;
      continue;
    }
    if (a.startsWith("--")) continue;
    out.push(a);
  }
  return out;
}

function defaultKeyPlatform(): KeyPlatform {
  if (Deno.build.os === "darwin") return "mac";
  if (Deno.build.os === "windows") return "win";
  return "other";
}

function parseKeyPlatform(raw?: string): KeyPlatform {
  if (!raw) return defaultKeyPlatform();
  const low = raw.toLowerCase();
  if (low === "mac" || low === "macos" || low === "darwin") return "mac";
  if (low === "win" || low === "windows") return "win";
  return "other";
}

async function sendIpc(
  req: TileApiIpcRequest,
  socketOverride?: string,
): Promise<TileApiIpcResponse> {
  if (Deno.build.os === "windows") {
    throw new Error("Live Unix socket Tile API is currently POSIX-only.");
  }
  const sockPath = socketOverride ||
    Deno.env.get("QUTTY_API_SOCK")?.trim() ||
    `${await privateUserDir()}/api-1.sock`;
  const conn = await Deno.connect({ transport: "unix", path: sockPath });
  try {
    await conn.write(enc.encode(JSON.stringify(req) + "\n"));
    const buf = new Uint8Array(64 * 1024);
    let out = "";
    while (true) {
      const n = await conn.read(buf);
      if (n === null) break;
      out += dec.decode(buf.subarray(0, n), { stream: true });
      const nl = out.indexOf("\n");
      if (nl >= 0) {
        return JSON.parse(out.slice(0, nl)) as TileApiIpcResponse;
      }
    }
    throw new Error("Qutty Tile API socket closed before responding.");
  } finally {
    try {
      conn.close();
    } catch { /* ignore */ }
  }
}

export function formatCliHelp(): string {
  return `Qutty CLI — Unified Tile API, Config Validator, Keymap & Agent Skill Setup

Usage:
  qutty tile list [--json]
  qutty tile inspect <tile-id|kind> [--json]
  qutty tile call <tile-id> <method> [json-params] [--json]
  qutty config check [path] [--json]
  qutty config migrate [--apply] [--json]
  qutty keymap [--platform mac|linux|win] [--json]
  qutty skill setup [--harness detected|all|claude|gemini|codex|opencode|cursor|goose|aider] [--uninstall] [--json]
`;
}

function printHelp(): void {
  console.log(formatCliHelp());
}

async function runTileCmd(rest: string[], json: boolean, sock?: string) {
  const pos = positionalArgs(rest);
  const sub = pos[0];
  if (sub === "list") {
    const res = await sendIpc({ id: "1", op: "tile.list" }, sock);
    if (!res.ok) {
      console.error(res.error ?? "Failed to list tiles");
      Deno.exit(1);
    }
    const tiles = (res.data as LiveTileSnapshot[]) ?? [];
    if (json) console.log(JSON.stringify(tiles, null, 2));
    else console.log(formatTileListTable(tiles));
    return;
  }

  if (sub === "inspect") {
    const target = pos[1];
    if (!target) {
      console.error("Usage: qutty tile inspect <tile-id|kind>");
      Deno.exit(2);
    }
    // Allow offline schema inspection for tile kinds even when Qutty isn't running.
    if (target in TILE_API_SCHEMAS) {
      const schema = TILE_API_SCHEMAS[target as TileApiKind];
      if (json) {
        console.log(JSON.stringify({ schema }, null, 2));
      } else {
        console.log(`${schema.label} (${schema.kind}) — ${schema.description}`);
        console.log("\nMethods:");
        for (const m of schema.methods) {
          console.log(`  - ${m.name}: ${m.description}`);
        }
        console.log("\nEvents:");
        for (const e of schema.events) {
          console.log(`  - ${e.name}: ${e.description}`);
        }
      }
      return;
    }
    const res = await sendIpc(
      { id: "1", op: "tile.inspect", tileId: target },
      sock,
    );
    if (!res.ok) {
      console.error(res.error ?? `Tile "${target}" not found`);
      Deno.exit(1);
    }
    if (json) {
      console.log(JSON.stringify(res.data, null, 2));
    } else {
      const info = res.data as TileInspectResult;
      console.log(
        `Tile ${info.tile.id} (${info.schema.label}) — "${info.tile.title}"`,
      );
      console.log("\nMethods:");
      for (const m of info.schema.methods) {
        console.log(`  - ${m.name}: ${m.description}`);
      }
      console.log("\nEvents:");
      for (const e of info.schema.events) {
        console.log(`  - ${e.name}: ${e.description}`);
      }
    }
    return;
  }

  if (sub === "call") {
    const tileId = pos[1];
    const method = pos[2];
    if (!tileId || !method) {
      console.error("Usage: qutty tile call <tile-id> <method> [json-params]");
      Deno.exit(2);
    }
    let params: Record<string, unknown> | undefined;
    if (pos[3]) {
      params = JSON.parse(pos[3]) as Record<string, unknown>;
    }
    const res = await sendIpc(
      {
        id: "1",
        op: "tile.call",
        tileId,
        method,
        ...(params ? { params } : {}),
      },
      sock,
    );
    if (json) {
      console.log(JSON.stringify(res, null, 2));
    } else if (res.ok) {
      console.log(
        res.data !== undefined ? JSON.stringify(res.data, null, 2) : "ok",
      );
    } else {
      console.error(res.error ?? "Tile call failed");
      Deno.exit(1);
    }
    return;
  }

  printHelp();
  Deno.exit(2);
}

async function runConfigCmd(rest: string[], json: boolean) {
  const pos = positionalArgs(rest);
  const sub = pos[0];
  if (sub === "check") {
    const explicitPath = pos[1];
    const path = explicitPath || resolveConfigFilePath();
    let content = "";
    let exists = false;
    try {
      content = await Deno.readTextFile(path);
      exists = true;
    } catch {
      exists = false;
    }
    if (!exists) {
      const payload = {
        ok: true,
        path,
        exists: false,
        entries: 0,
        keybinds: 0,
        warnings: [],
        summary: ["No config file present yet (using defaults)."],
      };
      console.log(
        json
          ? JSON.stringify(payload, null, 2)
          : `OK (${path} does not exist yet — defaults active)`,
      );
      return;
    }
    const result = checkConfigText(content, path);
    if (json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(
        `${
          result.ok ? "OK" : "WARNINGS"
        }: ${path} (${result.entries} entries, ${result.keybinds} keybinds)`,
      );
      for (const s of result.summary) console.log(`  • ${s}`);
      for (const w of result.warnings) console.log(`  ! ${w}`);
    }
    if (!result.ok) Deno.exit(1);
    return;
  }

  if (sub === "migrate") {
    const apply = hasFlag(rest, "--apply");
    if (apply) {
      const res = await applyTerminalConfigMigration();
      if (json) {
        console.log(JSON.stringify(res, null, 2));
      } else if (res.ok) {
        console.log(
          `Migrated ${res.plan.migrated.length} setting(s) into ${res.configPath}` +
            (res.backupPath ? ` (backup: ${res.backupPath})` : ""),
        );
        if (res.plan.unmapped.length > 0) {
          console.log(`Unmapped (${res.plan.unmapped.length}):`);
          for (const u of res.plan.unmapped.slice(0, 10)) {
            console.log(`  - [${u.source}] ${u.raw} (${u.reason})`);
          }
        }
      } else {
        console.error(res.error ?? "Migration failed");
        Deno.exit(1);
      }
      return;
    }

    const plan = await detectTerminalConfigMigration();
    if (json) {
      console.log(JSON.stringify(plan, null, 2));
    } else if (plan.sources.length === 0) {
      console.log(
        "No existing tmux, Ghostty, iTerm2, Kitty, Alacritty, or WezTerm config files found.",
      );
    } else {
      console.log("Detected terminal configs:");
      for (const s of plan.sources) {
        console.log(
          `  • ${s.label} (${s.path}): ${s.migratedCount} migrated, ${s.unmappedCount} unmapped`,
        );
      }
      console.log("\nPreview (~/.config/qutty/config):");
      console.log(plan.quttyConfigBlock || "(empty)");
      console.log(
        "\nRun `qutty config migrate --apply` to write these changes.",
      );
    }
    return;
  }

  printHelp();
  Deno.exit(2);
}

async function runKeymapCmd(rest: string[], json: boolean) {
  const platform = parseKeyPlatform(flagValue(rest, "--platform"));
  const snap = await readConfigFile();
  const userKeybinds = snap.exists
    ? parseQuttyConfig(snap.content).config.keybinds ?? []
    : [];
  const entries = buildKeymapReport(platform, userKeybinds);
  if (json) console.log(JSON.stringify(entries, null, 2));
  else console.log(formatKeymapTable(entries));
}

async function runSkillCmd(rest: string[], json: boolean) {
  const pos = positionalArgs(rest);
  const sub = pos[0] || "setup";
  const harnessArg = flagValue(rest, "--harness") ?? "detected";
  const uninstall = hasFlag(rest, "--uninstall");
  const validIds = new Set<string>(SKILL_HARNESSES.map((h) => h.id));

  if (sub === "status") {
    const report = await getQuttySkillStatus();
    if (json) console.log(JSON.stringify(report, null, 2));
    else {
      for (const t of report.targets) {
        console.log(
          `${t.installed ? "✓" : "·"} ${t.label.padEnd(26)} ${t.path}`,
        );
      }
    }
    return;
  }

  if (sub === "setup") {
    if (uninstall && validIds.has(harnessArg)) {
      const report = await uninstallQuttySkill(harnessArg as SkillHarnessId);
      console.log(
        json
          ? JSON.stringify(report, null, 2)
          : `Removed Qutty skill for ${harnessArg}.`,
      );
      return;
    }
    const sel = harnessArg === "all" || harnessArg === "detected"
      ? harnessArg
      : harnessArg.split(",").filter((h): h is SkillHarnessId =>
        validIds.has(h)
      );
    const report = await installQuttySkill(sel);
    if (json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(
        `Qutty Agent Skill v${report.version} installed (${report.installedCount} harness(es)):`,
      );
      for (const t of report.targets) {
        if (t.installed) console.log(`  ✓ ${t.label} -> ${t.path}`);
      }
    }
    return;
  }

  printHelp();
  Deno.exit(2);
}

if (import.meta.main) {
  const args = Deno.args;
  const json = hasFlag(args, "--json");
  const sock = flagValue(args, "--socket");
  const cmd = args[0];

  if (!cmd || cmd === "help" || cmd === "--help" || cmd === "-h") {
    printHelp();
    Deno.exit(0);
  }

  try {
    switch (cmd) {
      case "tile":
        await runTileCmd(args.slice(1), json, sock);
        break;
      case "config":
        await runConfigCmd(args.slice(1), json);
        break;
      case "keymap":
        await runKeymapCmd(args.slice(1), json);
        break;
      case "skill":
        await runSkillCmd(args.slice(1), json);
        break;
      default:
        console.error(`Unknown command: ${cmd}`);
        printHelp();
        Deno.exit(2);
    }
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    Deno.exit(1);
  }
}
