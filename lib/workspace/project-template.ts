/**
 * Declarative per-repository `.qutty.json` project workspace template schema, parser, sanitizer,
 * and serializer.
 *
 * Lets teams check a `.qutty.json` into any repository to launch an instant multi-tile dev
 * environment (terminals, coding agents, built-in editor, Source Control, web preview, Fleet CI,
 * or SSH targets) in one action.
 *
 * Client-safe and pure.
 *
 * @module
 */

import type { AgentKind } from "../agent/adapter.ts";
import type { EditorMode } from "../editor/types.ts";
import { isTestFramework, type TestFramework } from "../testing/discovery.ts";
import { type DbEngine, isDbEngine } from "../db/format.ts";
import type { ContainersTab } from "../containers/parse.ts";
import type { LayoutPattern } from "../layout/mod.ts";
import type { TerminalEntry } from "./store.ts";

export type QuttyTemplateTile =
  | { kind: "terminal"; title?: string; command?: string; cwd?: string }
  | {
    kind: "agent";
    agent?: AgentKind;
    title?: string;
    cwd?: string;
    model?: string;
  }
  | { kind: "editor"; path?: string; mode?: EditorMode }
  | { kind: "web"; url: string; title?: string }
  | { kind: "scm"; cwd?: string }
  | { kind: "fleet"; repo?: string }
  | { kind: "denext"; cwd?: string }
  | { kind: "tests"; cwd?: string; framework?: TestFramework }
  | { kind: "api"; url?: string }
  | { kind: "db"; engine?: DbEngine; label?: string }
  | { kind: "containers"; tab?: ContainersTab }
  | {
    kind: "jupyter";
    tab?: "notebook" | "servers" | "ssh";
    notebookPath?: string;
    cwd?: string;
  }
  | {
    kind: "playground";
    tab?: "editor" | "livecodes";
    templateId?: string;
  }
  | {
    kind: "debug";
    cwd?: string;
    configName?: string;
  };

export interface QuttyProjectTemplate {
  version: 1;
  name?: string;
  layout?: LayoutPattern;
  tiles: QuttyTemplateTile[];
}

const VALID_LAYOUTS = new Set<LayoutPattern>([
  "cascade",
  "spiral",
  "master-stack",
  "columns",
  "rows",
  "grid",
  "monocle",
]);

const VALID_EDITOR_MODES = new Set<EditorMode>([
  "code",
  "markdown-preview",
  "markdown-wysiwyg",
  "hex",
]);

const VALID_AGENTS = new Set<string>([
  "claude",
  "codex",
  "antigravity",
  "ollama",
  "anthropic",
]);

const MAX_TEMPLATE_TILES = 16;

function safeStr(v: unknown, max = 512): string | undefined {
  if (typeof v !== "string") return undefined;
  const s = v.replace(/\0/g, "").trim();
  return s ? s.slice(0, max) : undefined;
}

/** Parse and strictly sanitize a `.qutty.json` project template string. */
export function parseProjectTemplate(
  raw: string,
): { ok: true; template: QuttyProjectTemplate } | { ok: false; error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    return {
      ok: false,
      error: `Invalid JSON in .qutty.json: ${
        e instanceof Error ? e.message : String(e)
      }`,
    };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { ok: false, error: ".qutty.json must be a JSON object." };
  }
  const obj = parsed as Record<string, unknown>;
  if (!Array.isArray(obj.tiles) || obj.tiles.length === 0) {
    return {
      ok: false,
      error: ".qutty.json must include a non-empty `tiles` array.",
    };
  }

  const name = safeStr(obj.name, 120);
  const layout = typeof obj.layout === "string" &&
      VALID_LAYOUTS.has(obj.layout as LayoutPattern)
    ? obj.layout as LayoutPattern
    : undefined;

  const tiles: QuttyTemplateTile[] = [];
  for (const rawTile of obj.tiles.slice(0, MAX_TEMPLATE_TILES)) {
    if (typeof rawTile !== "object" || rawTile === null) continue;
    const t = rawTile as Record<string, unknown>;
    switch (t.kind) {
      case "terminal": {
        const title = safeStr(t.title, 80);
        const command = safeStr(t.command, 512);
        const cwd = safeStr(t.cwd, 512);
        tiles.push({
          kind: "terminal",
          ...(title ? { title } : {}),
          ...(command ? { command } : {}),
          ...(cwd ? { cwd } : {}),
        });
        break;
      }
      case "agent": {
        const agent = typeof t.agent === "string" && VALID_AGENTS.has(t.agent)
          ? t.agent as AgentKind
          : undefined;
        const title = safeStr(t.title, 80);
        const cwd = safeStr(t.cwd, 512);
        const model = safeStr(t.model, 120);
        tiles.push({
          kind: "agent",
          ...(agent ? { agent } : {}),
          ...(title ? { title } : {}),
          ...(cwd ? { cwd } : {}),
          ...(model ? { model } : {}),
        });
        break;
      }
      case "editor": {
        const path = safeStr(t.path, 512);
        const mode = typeof t.mode === "string" &&
            VALID_EDITOR_MODES.has(t.mode as EditorMode)
          ? t.mode as EditorMode
          : undefined;
        tiles.push({
          kind: "editor",
          ...(path ? { path } : {}),
          ...(mode ? { mode } : {}),
        });
        break;
      }
      case "web": {
        const url = safeStr(t.url, 2048);
        if (url && /^(https?:\/\/|qutty:)/i.test(url)) {
          const title = safeStr(t.title, 80);
          tiles.push({ kind: "web", url, ...(title ? { title } : {}) });
        }
        break;
      }
      case "scm": {
        const cwd = safeStr(t.cwd, 512);
        tiles.push({ kind: "scm", ...(cwd ? { cwd } : {}) });
        break;
      }
      case "fleet": {
        const repo = safeStr(t.repo, 200);
        tiles.push({ kind: "fleet", ...(repo ? { repo } : {}) });
        break;
      }
      case "denext": {
        const cwd = safeStr(t.cwd, 512);
        tiles.push({ kind: "denext", ...(cwd ? { cwd } : {}) });
        break;
      }
      case "tests": {
        const cwd = safeStr(t.cwd, 512);
        const framework = isTestFramework(t.framework)
          ? t.framework
          : undefined;
        tiles.push({
          kind: "tests",
          ...(cwd ? { cwd } : {}),
          ...(framework ? { framework } : {}),
        });
        break;
      }
      case "api": {
        const url = safeStr(t.url, 1024);
        tiles.push({ kind: "api", ...(url ? { url } : {}) });
        break;
      }
      case "db": {
        const engine = isDbEngine(t.engine) ? t.engine : undefined;
        const label = safeStr(t.label, 128);
        tiles.push({
          kind: "db",
          ...(engine ? { engine } : {}),
          ...(label ? { label } : {}),
        });
        break;
      }
      case "containers": {
        const tab = t.tab === "ports" || t.tab === "containers"
          ? t.tab
          : undefined;
        tiles.push({ kind: "containers", ...(tab ? { tab } : {}) });
        break;
      }
      case "jupyter": {
        const tab = t.tab === "notebook" || t.tab === "servers" ||
            t.tab === "ssh"
          ? t.tab
          : undefined;
        const notebookPath = safeStr(t.notebookPath, 512);
        const cwd = safeStr(t.cwd, 512);
        tiles.push({
          kind: "jupyter",
          ...(tab ? { tab } : {}),
          ...(notebookPath ? { notebookPath } : {}),
          ...(cwd ? { cwd } : {}),
        });
        break;
      }
      case "playground": {
        const tab = t.tab === "editor" || t.tab === "livecodes"
          ? t.tab
          : undefined;
        const templateId = safeStr(t.templateId, 64);
        tiles.push({
          kind: "playground",
          ...(tab ? { tab } : {}),
          ...(templateId ? { templateId } : {}),
        });
        break;
      }
      case "debug": {
        const cwd = safeStr(t.cwd, 512);
        const configName = safeStr(t.configName, 128);
        tiles.push({
          kind: "debug",
          ...(cwd ? { cwd } : {}),
          ...(configName ? { configName } : {}),
        });
        break;
      }
    }
  }

  if (tiles.length === 0) {
    return {
      ok: false,
      error: ".qutty.json contained no valid tile entries.",
    };
  }
  return {
    ok: true,
    template: {
      version: 1,
      ...(name ? { name } : {}),
      ...(layout ? { layout } : {}),
      tiles,
    },
  };
}

/** Export the current workspace's open tiles as a shareable `.qutty.json` template. */
export function buildProjectTemplate(
  terminals: readonly TerminalEntry[],
  layout: LayoutPattern,
  name?: string,
): QuttyProjectTemplate {
  const tiles: QuttyTemplateTile[] = [];
  for (const t of terminals.slice(0, MAX_TEMPLATE_TILES)) {
    if (t.web) {
      tiles.push({ kind: "web", url: t.web.url, title: t.title });
    } else if (t.chat) {
      tiles.push({
        kind: "agent",
        ...(t.chat.agent ? { agent: t.chat.agent } : {}),
        ...(t.chat.model ? { model: t.chat.model } : {}),
        title: t.title,
      });
    } else if (t.editor) {
      tiles.push({
        kind: "editor",
        ...(t.editor.path ? { path: t.editor.path } : {}),
        ...(t.editor.mode ? { mode: t.editor.mode } : {}),
      });
    } else if (t.scm) {
      tiles.push({ kind: "scm" });
    } else if (t.fleet) {
      tiles.push({ kind: "fleet" });
    } else if (t.denext) {
      tiles.push({
        kind: "denext",
        ...(t.denext.cwd ? { cwd: t.denext.cwd } : {}),
      });
    } else if (t.tests) {
      tiles.push({
        kind: "tests",
        ...(t.tests.cwd ? { cwd: t.tests.cwd } : {}),
        ...(t.tests.framework ? { framework: t.tests.framework } : {}),
      });
    } else if (t.api) {
      tiles.push({
        kind: "api",
        ...(t.api.url ? { url: t.api.url } : {}),
      });
    } else if (t.db) {
      tiles.push({
        kind: "db",
        ...(t.db.engine ? { engine: t.db.engine } : {}),
        ...(t.db.label ? { label: t.db.label } : {}),
      });
    } else if (t.containers) {
      tiles.push({
        kind: "containers",
        ...(t.containers.tab ? { tab: t.containers.tab } : {}),
      });
    } else if (t.jupyter) {
      tiles.push({
        kind: "jupyter",
        ...(t.jupyter.tab ? { tab: t.jupyter.tab } : {}),
        ...(t.jupyter.notebookPath
          ? { notebookPath: t.jupyter.notebookPath }
          : {}),
        ...(t.jupyter.cwd ? { cwd: t.jupyter.cwd } : {}),
      });
    } else if (t.playground) {
      tiles.push({
        kind: "playground",
        ...(t.playground.tab ? { tab: t.playground.tab } : {}),
        ...(t.playground.templateId
          ? { templateId: t.playground.templateId }
          : {}),
      });
    } else if (t.debug) {
      tiles.push({
        kind: "debug",
        ...(t.debug.cwd ? { cwd: t.debug.cwd } : {}),
        ...(t.debug.configName ? { configName: t.debug.configName } : {}),
      });
    } else if (!t.rmd && !t.vnc && !t.ssh) {
      tiles.push({ kind: "terminal", title: t.title });
    }
  }
  return {
    version: 1,
    ...(name ? { name } : {}),
    layout,
    tiles,
  };
}

/** Format a `QuttyProjectTemplate` as pretty JSON. */
export function serializeProjectTemplate(
  template: QuttyProjectTemplate,
): string {
  return `${JSON.stringify(template, null, 2)}\n`;
}
