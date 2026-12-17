/**
 * Client interface & demo implementation for Coding tile Verification Gates and
 * Project Slash Commands / Skills / Rules discovery (`desktop/agent-tools.ts`).
 *
 * @module
 */

import {
  detectVerifyGates,
  type VerifyGateResult,
  type VerifyGateSpec,
} from "./verify-gates.ts";
import {
  buildCatalogItem,
  type ProjectSkillsCatalog,
} from "./skills-catalog.ts";
import {
  createDemoSharedContextEntries,
  type ImportContextResult,
  parseContextBundle,
  readStoredSharedContext,
  type SharedContextEntry,
  SharedContextStore,
  type UpsertContextEntryInput,
  writeStoredSharedContext,
} from "./interoperable-context.ts";

export interface AgentProjectTools {
  cwd: string;
  gates: VerifyGateSpec[];
  catalog: ProjectSkillsCatalog;
}

export interface AgentToolsClient {
  discover(cwd: string): Promise<AgentProjectTools>;
  runGate(req: {
    cwd: string;
    id: string;
    label: string;
    program: string;
    args: string[];
  }): Promise<VerifyGateResult>;
}

/** Page-side client for the workspace Shared Context Bridge (`interoperable-context.org` + Hub MCP). */
export interface SharedContextClient {
  list(): Promise<SharedContextEntry[]>;
  upsert(input: UpsertContextEntryInput): Promise<SharedContextEntry>;
  remove(id: string): Promise<boolean>;
  importBundle(
    rawJson: string,
    mode?: "merge" | "replace",
  ): Promise<ImportContextResult>;
  onChange(cb: (entries: SharedContextEntry[]) => void): () => void;
}

/** Browser-demo Shared Context client backed by `SharedContextStore` + `localStorage`. */
export function createDemoSharedContext(): SharedContextClient {
  const storage = (() => {
    try {
      return (globalThis as { localStorage?: Storage }).localStorage ?? null;
    } catch {
      return null;
    }
  })();
  const initial = readStoredSharedContext(storage);
  const listeners = new Set<(entries: SharedContextEntry[]) => void>();
  const store = new SharedContextStore(
    initial.length > 0 ? initial : createDemoSharedContextEntries(),
    (entries) => {
      writeStoredSharedContext(storage, entries);
      for (const cb of [...listeners]) cb(entries);
    },
  );
  return {
    list: () => Promise.resolve(store.snapshot()),
    upsert: (input) => Promise.resolve(store.upsert(input)),
    remove: (id) => Promise.resolve(store.remove(id)),
    importBundle: (rawJson, mode = "merge") => {
      const bundle = parseContextBundle(rawJson);
      return Promise.resolve(store.importBundle(bundle, mode));
    },
    onChange(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };
}

export function createDemoAgentTools(): AgentToolsClient {
  return {
    discover(cwd) {
      const root = cwd || "/workspace";
      const gates = detectVerifyGates({
        denoJson: JSON.stringify({
          tasks: { check: "deno check .", test: "deno test -A" },
        }),
      });
      const catalog: ProjectSkillsCatalog = {
        commands: [
          buildCatalogItem({
            kind: "command",
            path: `${root}/.claude/commands/review.md`,
            relPath: ".claude/commands/review.md",
            fallbackName: "review",
            content:
              "---\ndescription: Review recent changes for regressions and missing tests\nargument-hint: [scope]\n---\nReview the current git diff ($ARGUMENTS) and highlight bugs, security issues, and test gaps.",
          }),
        ],
        skills: [
          buildCatalogItem({
            kind: "skill",
            path: `${root}/.claude/skills/release-check/SKILL.md`,
            relPath: ".claude/skills/release-check/SKILL.md",
            fallbackName: "release-check",
            content:
              "---\nname: release-check\ndescription: Verify formatting, lint, typecheck, and changelog before cutting a release\n---\nRun fmt, lint, check, and tests before tagging.",
          }),
        ],
        rules: [
          buildCatalogItem({
            kind: "rule",
            path: `${root}/AGENTS.md`,
            relPath: "AGENTS.md",
            fallbackName: "AGENTS.md",
            content:
              "# Project Rules\n\n- Keep pure logic under `lib/` with unit tests under `tests/`.\n- Run `deno fmt --check && deno lint && deno task check` before pushing.",
          }),
        ],
      };
      return Promise.resolve({ cwd: root, gates, catalog });
    },
    runGate(req) {
      const started = Date.now();
      return Promise.resolve({
        id: req.id,
        label: req.label,
        ok: true,
        code: 0,
        durationMs: Math.max(12, Date.now() - started),
        output: `[demo] ${req.program} ${req.args.join(" ")} passed.`,
        ranAt: Date.now(),
      });
    },
  };
}
