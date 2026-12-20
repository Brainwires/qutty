// Shared Environment MCP Servers, Global Skills/Rules, and Agent Browser Control
// (`qutty web`) configuration modal — shared cleanly across every Coding harness.

import { useState } from "denext";
import {
  type EnvironmentRegistry,
  type EnvMcpTransport,
  exportEnvMcpConfigJson,
  removeEnvGlobalRule,
  removeEnvMcpServer,
  toggleEnvMcpServer,
  upsertEnvGlobalRule,
  upsertEnvMcpServer,
} from "../lib/agent/env-mcp.ts";
import { Modal } from "./modal.tsx";

export function AgentEnvModal(props: {
  registry: EnvironmentRegistry;
  onChange(next: EnvironmentRegistry): void;
  onClose(): void;
}) {
  const { registry } = props;
  const [tab, setTab] = useState<"mcp" | "rules" | "browser">("browser");
  const [srvName, setSrvName] = useState("");
  const [srvTransport, setSrvTransport] = useState<EnvMcpTransport>("stdio");
  const [srvCmd, setSrvCmd] = useState("");
  const [srvArgs, setSrvArgs] = useState("");
  const [ruleTitle, setRuleTitle] = useState("");
  const [ruleKind, setRuleKind] = useState<"rule" | "skill">("rule");
  const [ruleBody, setRuleBody] = useState("");
  const [copied, setCopied] = useState(false);

  const addServer = () => {
    if (!srvName.trim() || !srvCmd.trim()) return;
    props.onChange(upsertEnvMcpServer(registry, {
      name: srvName,
      transport: srvTransport,
      commandOrUrl: srvCmd,
      args: srvArgs.split(/\s+/).filter(Boolean),
      enabled: true,
    }));
    setSrvName("");
    setSrvCmd("");
    setSrvArgs("");
  };

  const addRule = () => {
    if (!ruleTitle.trim() || !ruleBody.trim()) return;
    props.onChange(upsertEnvGlobalRule(registry, {
      title: ruleTitle,
      kind: ruleKind,
      body: ruleBody,
      enabled: true,
    }));
    setRuleTitle("");
    setRuleBody("");
  };

  return (
    <Modal
      label="Shared Agent Environment & Browser MCP"
      testid="agent-env-modal"
      class="agent-env-modal"
      onClose={props.onClose}
    >
      <div class="agent-env-body">
        <div class="agent-env-head">
          <h3>Shared Agent Environment</h3>
          <div class="agent-env-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              class={`btn-quiet agent-btn${
                tab === "browser" ? " is-active" : ""
              }`}
              onClick={() => setTab("browser")}
            >
              Browser MCP (qutty web)
            </button>
            <button
              type="button"
              role="tab"
              class={`btn-quiet agent-btn${tab === "mcp" ? " is-active" : ""}`}
              onClick={() => setTab("mcp")}
            >
              MCP Servers ({registry.servers.length})
            </button>
            <button
              type="button"
              role="tab"
              class={`btn-quiet agent-btn${
                tab === "rules" ? " is-active" : ""
              }`}
              onClick={() => setTab("rules")}
            >
              Global Skills & Rules ({registry.rules.length})
            </button>
          </div>
          <button
            type="button"
            class="btn-quiet agent-btn"
            onClick={props.onClose}
          >
            Close
          </button>
        </div>

        {tab === "browser" && (
          <div class="agent-env-section" data-testid="agent-env-browser">
            <label class="agent-env-toggle">
              <input
                type="checkbox"
                checked={registry.agentWebControl}
                data-testid="agent-web-control-toggle"
                onChange={(e) =>
                  props.onChange({
                    ...registry,
                    agentWebControl:
                      (e.currentTarget as HTMLInputElement).checked,
                  })}
              />
              <span>
                <strong>
                  Enable Agent Browser Control MCP (<code>qutty web</code>)
                </strong>
                <div class="agent-dim">
                  Lets every Coding tile (Claude Code, Codex, Antigravity,
                  Gemini CLI, OpenCode, Ollama) open, read, click, type, scroll,
                  and screenshot Qutty Web Tiles directly through the built-in
                  {" "}
                  <code>qutty</code> MCP server — no Chrome extension required.
                </div>
              </span>
            </label>
            <div class="agent-env-tools-grid">
              {[
                "open_web",
                "web_navigate",
                "web_go",
                "read_page",
                "web_click",
                "web_type",
                "web_scroll",
                "web_screenshot",
              ].map((t) => (
                <code class="agent-env-tool-pill" key={t}>{t}</code>
              ))}
            </div>
          </div>
        )}

        {tab === "mcp" && (
          <div class="agent-env-section" data-testid="agent-env-mcp">
            <div class="agent-env-form">
              <input
                type="text"
                placeholder="Server name (e.g. postgres)"
                value={srvName}
                onInput={(e) =>
                  setSrvName((e.currentTarget as HTMLInputElement).value)}
              />
              <select
                value={srvTransport}
                onChange={(e) =>
                  setSrvTransport(
                    (e.currentTarget as HTMLSelectElement)
                      .value as EnvMcpTransport,
                  )}
              >
                <option value="stdio">stdio</option>
                <option value="http">http</option>
              </select>
              <input
                type="text"
                placeholder={srvTransport === "http"
                  ? "https://…"
                  : "Command (e.g. npx)"}
                value={srvCmd}
                onInput={(e) =>
                  setSrvCmd((e.currentTarget as HTMLInputElement).value)}
              />
              {srvTransport === "stdio" && (
                <input
                  type="text"
                  placeholder="Args (space-separated)"
                  value={srvArgs}
                  onInput={(e) =>
                    setSrvArgs((e.currentTarget as HTMLInputElement).value)}
                />
              )}
              <button
                type="button"
                class="btn-primary agent-btn"
                onClick={addServer}
              >
                Add
              </button>
            </div>
            <div class="agent-env-list">
              {registry.servers.length === 0 && (
                <div class="agent-dim">
                  No shared environment MCP servers configured yet. Add one
                  above to share across all harnesses.
                </div>
              )}
              {registry.servers.map((s) => (
                <div class="agent-env-row" key={s.id}>
                  <input
                    type="checkbox"
                    checked={s.enabled}
                    onChange={() =>
                      props.onChange(toggleEnvMcpServer(registry, s.id))}
                  />
                  <strong>{s.name}</strong>
                  <code class="agent-dim">
                    [{s.transport}] {s.commandOrUrl} {s.args.join(" ")}
                  </code>
                  <span class="agent-changes-spacer" />
                  <button
                    type="button"
                    class="agent-link-btn is-danger"
                    onClick={() =>
                      props.onChange(removeEnvMcpServer(registry, s.id))}
                  >
                    Remove
                  </button>
                </div>
              ))}
            </div>
            {registry.servers.length > 0 && (
              <div class="agent-env-export">
                <button
                  type="button"
                  class="btn-quiet agent-btn"
                  onClick={() => {
                    void globalThis.navigator?.clipboard?.writeText(
                      exportEnvMcpConfigJson(registry),
                    ).then(() => {
                      setCopied(true);
                      setTimeout(() => setCopied(false), 1800);
                    }, () => {});
                  }}
                >
                  {copied ? "Copied mcpServers JSON ✓" : "Copy mcpServers JSON"}
                </button>
              </div>
            )}
          </div>
        )}

        {tab === "rules" && (
          <div class="agent-env-section" data-testid="agent-env-rules">
            <div class="agent-env-form is-col">
              <div class="agent-env-form">
                <input
                  type="text"
                  placeholder="Title (e.g. Never use mock data in tests)"
                  value={ruleTitle}
                  onInput={(e) =>
                    setRuleTitle((e.currentTarget as HTMLInputElement).value)}
                />
                <select
                  value={ruleKind}
                  onChange={(e) =>
                    setRuleKind(
                      (e.currentTarget as HTMLSelectElement).value as
                        | "rule"
                        | "skill",
                    )}
                >
                  <option value="rule">Global Rule</option>
                  <option value="skill">Global Skill</option>
                </select>
                <button
                  type="button"
                  class="btn-primary agent-btn"
                  onClick={addRule}
                >
                  Save
                </button>
              </div>
              <textarea
                rows={3}
                placeholder="Instructions shared automatically across every Coding tile…"
                value={ruleBody}
                onInput={(e) =>
                  setRuleBody((e.currentTarget as HTMLTextAreaElement).value)}
              />
            </div>
            <div class="agent-env-list">
              {registry.rules.map((r) => (
                <div class="agent-env-row" key={r.id}>
                  <span class="agent-env-badge">{r.kind}</span>
                  <strong>{r.title}</strong>
                  <span class="agent-dim">{r.body.slice(0, 80)}</span>
                  <span class="agent-changes-spacer" />
                  <button
                    type="button"
                    class="agent-link-btn is-danger"
                    onClick={() =>
                      props.onChange(removeEnvGlobalRule(registry, r.id))}
                  >
                    Remove
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
