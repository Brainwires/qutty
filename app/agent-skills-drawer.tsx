// Coding Tile panels for:
// 1. Automated Post-Turn Verification Gates (Card #8): enable/disable detected gates,
//    toggle auto-run after each agent turn, inspect pass/fail output, and one-click
//    "Send Failures Back to Agent".
// 2. Project Skills, Custom Slash Commands & Rules Browser (Card #9): browse/search
//    .claude/commands, .qutty/commands, skills/*/SKILL.md, CLAUDE.md, AGENTS.md,
//    preview content, open in Editor, or run/insert directly into the prompt box.

import { useState } from "denext";
import {
  formatVerifyFailurePrompt,
  type VerifyGateResult,
  type VerifyGateSpec,
} from "../lib/agent/verify-gates.ts";
import {
  expandCommandTemplate,
  type ProjectCatalogItem,
  type ProjectSkillsCatalog,
} from "../lib/agent/skills-catalog.ts";

export function VerifyGatesPanel(props: {
  gates: readonly VerifyGateSpec[];
  enabled: Readonly<Record<string, boolean>>;
  results: Readonly<Record<string, VerifyGateResult>>;
  runningId: string | null;
  autoVerify: boolean;
  onToggleGate(id: string): void;
  onToggleAutoVerify(): void;
  onRunAll(): void;
  onRunOne(gate: VerifyGateSpec): void;
  onRefresh(): void;
  onSendToAgent(prompt: string): void;
}) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const resultList = Object.values(props.results);
  const failedCount = resultList.filter((r) => !r.ok).length;
  const passedCount = resultList.filter((r) => r.ok).length;

  return (
    <div class="agent-verify-panel" data-testid="agent-verify-panel">
      <div class="agent-verify-head">
        <div class="agent-verify-summary">
          <strong>Verification Gates</strong>
          {resultList.length > 0 && (
            <span class="agent-verify-badges">
              {passedCount > 0 && (
                <span class="agent-verify-pill is-ok">
                  {passedCount} passed
                </span>
              )}
              {failedCount > 0 && (
                <span class="agent-verify-pill is-fail">
                  {failedCount} failed
                </span>
              )}
            </span>
          )}
        </div>
        <div class="agent-verify-actions">
          <label
            class="agent-verify-auto"
            title="Automatically run enabled gates whenever the agent finishes a turn with file changes"
          >
            <input
              type="checkbox"
              checked={props.autoVerify}
              onChange={props.onToggleAutoVerify}
              data-testid="agent-verify-auto-toggle"
            />
            <span>Auto after turn</span>
          </label>
          <button
            type="button"
            class="btn-quiet agent-btn"
            disabled={props.runningId !== null}
            onClick={props.onRefresh}
            title="Re-scan project manifests (.qutty.json, deno.json, package.json, Cargo.toml)"
          >
            Refresh
          </button>
          <button
            type="button"
            class="btn-primary agent-btn"
            disabled={props.runningId !== null || props.gates.length === 0}
            onClick={props.onRunAll}
            data-testid="agent-verify-run-all"
          >
            {props.runningId ? "Running…" : "Run Gates"}
          </button>
          {failedCount > 0 && (
            <button
              type="button"
              class="btn-primary agent-btn is-danger"
              onClick={() => {
                const msg = formatVerifyFailurePrompt(resultList);
                if (msg) props.onSendToAgent(msg);
              }}
              data-testid="agent-verify-send-failures"
            >
              Send Failures to Agent
            </button>
          )}
        </div>
      </div>

      {props.gates.length === 0
        ? (
          <div class="agent-tools-empty">
            No verification gates detected in this folder. Add a{" "}
            <code>"verify"</code> array in <code>.qutty.json</code>{" "}
            or open a Deno, Node, Rust, or Python project.
          </div>
        )
        : (
          <ul class="agent-verify-list">
            {props.gates.map((gate) => {
              const res = props.results[gate.id];
              const isRunning = props.runningId === gate.id;
              const isChecked = props.enabled[gate.id] ?? gate.enabledByDefault;
              const isOpen = !!expanded[gate.id] || (res && !res.ok);
              return (
                <li
                  key={gate.id}
                  class={`agent-verify-row${
                    res ? (res.ok ? " is-ok" : " is-fail") : ""
                  }`}
                  data-testid="agent-verify-row"
                >
                  <div class="agent-verify-row-main">
                    <label class="agent-verify-check">
                      <input
                        type="checkbox"
                        checked={isChecked}
                        onChange={() => props.onToggleGate(gate.id)}
                      />
                      <span class="agent-verify-label">{gate.label}</span>
                    </label>
                    <code class="agent-verify-cmd">
                      {gate.program} {gate.args.join(" ")}
                    </code>
                    <span class="agent-verify-src">{gate.source}</span>
                    {isRunning
                      ? <span class="agent-verify-state">running…</span>
                      : res
                      ? (
                        <button
                          type="button"
                          class={`agent-verify-pill ${
                            res.ok ? "is-ok" : "is-fail"
                          }`}
                          onClick={() =>
                            setExpanded((prev) => ({
                              ...prev,
                              [gate.id]: !isOpen,
                            }))}
                        >
                          {res.ok ? "PASS" : `FAIL (${res.code})`} ·{" "}
                          {res.durationMs < 1000
                            ? `${res.durationMs}ms`
                            : `${(res.durationMs / 1000).toFixed(1)}s`}
                        </button>
                      )
                      : null}
                    <button
                      type="button"
                      class="btn-quiet agent-btn"
                      disabled={props.runningId !== null}
                      onClick={() => props.onRunOne(gate)}
                    >
                      Run
                    </button>
                  </div>
                  {res && isOpen && res.output && (
                    <pre class="agent-verify-output">{res.output}</pre>
                  )}
                </li>
              );
            })}
          </ul>
        )}
    </div>
  );
}

export function SkillsCatalogPanel(props: {
  catalog: ProjectSkillsCatalog | undefined;
  onRefresh(): void;
  onInsertPrompt(text: string): void;
  onRunPrompt(text: string): void;
  onOpenInEditor?(path: string): void;
}) {
  const [filter, setFilter] = useState("");
  const [selected, setSelected] = useState<ProjectCatalogItem | null>(null);
  const [argInput, setArgInput] = useState("");

  const q = filter.trim().toLowerCase();
  const match = (item: ProjectCatalogItem) =>
    !q ||
    item.name.toLowerCase().includes(q) ||
    item.description.toLowerCase().includes(q) ||
    item.relPath.toLowerCase().includes(q);

  const commands = (props.catalog?.commands ?? []).filter(match);
  const skills = (props.catalog?.skills ?? []).filter(match);
  const rules = (props.catalog?.rules ?? []).filter(match);
  const total = commands.length + skills.length + rules.length;

  const renderGroup = (
    title: string,
    items: readonly ProjectCatalogItem[],
  ) => {
    if (items.length === 0) return null;
    return (
      <div class="agent-skills-group">
        <div class="agent-skills-group-title">
          {title} <span>({items.length})</span>
        </div>
        <ul class="agent-skills-list">
          {items.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                class={`agent-skill-row${
                  selected?.id === item.id ? " is-selected" : ""
                }`}
                data-testid="agent-skill-row"
                onClick={() => {
                  setSelected(item);
                  setArgInput("");
                }}
              >
                <span class="agent-skill-name">
                  {item.kind === "command" ? `/${item.name}` : item.name}
                </span>
                <span class="agent-skill-desc">{item.description}</span>
                <span class="agent-skill-path">{item.relPath}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    );
  };

  return (
    <div class="agent-skills-panel" data-testid="agent-skills-panel">
      <div class="agent-skills-head">
        <input
          type="text"
          class="agent-skills-filter"
          placeholder="Filter slash commands, skills & rules…"
          value={filter}
          onInput={(e) => setFilter(e.currentTarget.value)}
        />
        <button
          type="button"
          class="btn-quiet agent-btn"
          onClick={props.onRefresh}
        >
          Refresh
        </button>
      </div>

      {total === 0
        ? (
          <div class="agent-tools-empty">
            No project commands, skills, or rule files found. Add Markdown files
            under <code>.claude/commands/</code>, <code>.qutty/commands/</code>,
            {" "}
            <code>.claude/skills/*/SKILL.md</code>, or root{" "}
            <code>AGENTS.md</code> / <code>CLAUDE.md</code>.
          </div>
        )
        : (
          <div class="agent-skills-split">
            <div class="agent-skills-col">
              {renderGroup("Custom Slash Commands", commands)}
              {renderGroup("Project Skills", skills)}
              {renderGroup("Rules & Instructions", rules)}
            </div>
            {selected && (
              <div class="agent-skill-detail" data-testid="agent-skill-detail">
                <div class="agent-skill-detail-head">
                  <div>
                    <strong>
                      {selected.kind === "command"
                        ? `/${selected.name}`
                        : selected.name}
                    </strong>
                    <div class="agent-skill-path">{selected.relPath}</div>
                  </div>
                  <div class="agent-skill-detail-ops">
                    {props.onOpenInEditor && (
                      <button
                        type="button"
                        class="btn-quiet agent-btn"
                        onClick={() => props.onOpenInEditor!(selected.path)}
                      >
                        Edit
                      </button>
                    )}
                    {selected.kind === "command"
                      ? (
                        <button
                          type="button"
                          class="btn-primary agent-btn"
                          onClick={() =>
                            props.onRunPrompt(
                              expandCommandTemplate(selected, argInput),
                            )}
                          data-testid="agent-skill-run"
                        >
                          Run Command
                        </button>
                      )
                      : (
                        <button
                          type="button"
                          class="btn-primary agent-btn"
                          onClick={() =>
                            props.onInsertPrompt(
                              selected.kind === "skill"
                                ? `Follow skill @${selected.relPath}: `
                                : `Follow rules in @${selected.relPath}: `,
                            )}
                          data-testid="agent-skill-insert"
                        >
                          Insert Reference
                        </button>
                      )}
                  </div>
                </div>
                {selected.kind === "command" && (
                  <input
                    type="text"
                    class="agent-skills-filter"
                    placeholder={selected.hint
                      ? `Arguments: ${selected.hint}`
                      : "Optional arguments ($ARGUMENTS)…"}
                    value={argInput}
                    onInput={(e) => setArgInput(e.currentTarget.value)}
                  />
                )}
                <pre class="agent-skill-body">{selected.body}</pre>
              </div>
            )}
          </div>
        )}
    </div>
  );
}
