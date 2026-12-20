// Shared Agent Environment Modal:
// - Browser MCP (`qutty web`) + Bundled STEM/RAG Hub MCP tools
// - 1-Click Curated MCP Catalog (search, filter by tag, toggle install)
// - Configured MCP Servers + Per-Server Security Policies & Tool Audit Log
// - 100% Local Private RAG Knowledge Base (index local notes/docs, live BM25 search)
// - Global Skills & Rules shared cleanly across every Coding harness

import { useMemo, useState } from "denext";
import {
  type EnvironmentRegistry,
  type EnvMcpTransport,
  exportEnvMcpConfigJson,
  getEnvMcpPolicy,
  recordEnvMcpAudit,
  removeEnvGlobalRule,
  removeEnvMcpServer,
  setEnvMcpPolicy,
  toggleEnvMcpServer,
  upsertEnvGlobalRule,
  upsertEnvMcpServer,
} from "../lib/agent/env-mcp.ts";
import {
  filterMcpCatalog,
  MCP_CATALOG,
  type McpCatalogEntry,
  mcpCatalogTags,
} from "../lib/mcp/catalog.ts";
import {
  addDocumentToRagIndex,
  loadPrivateRagIndex,
  type PrivateRagIndex,
  ragIndexStats,
  removeDocumentFromRagIndex,
  savePrivateRagIndex,
  searchRagIndex,
} from "../lib/rag/private-rag.ts";
import { Modal } from "./modal.tsx";

type EnvTab = "browser" | "catalog" | "mcp" | "rag" | "rules";

export function AgentEnvModal(props: {
  registry: EnvironmentRegistry;
  onChange(next: EnvironmentRegistry): void;
  onClose(): void;
}) {
  const { registry } = props;
  const [tab, setTab] = useState<EnvTab>("browser");
  const [srvName, setSrvName] = useState("");
  const [srvTransport, setSrvTransport] = useState<EnvMcpTransport>("stdio");
  const [srvCmd, setSrvCmd] = useState("");
  const [srvArgs, setSrvArgs] = useState("");
  const [ruleTitle, setRuleTitle] = useState("");
  const [ruleKind, setRuleKind] = useState<"rule" | "skill">("rule");
  const [ruleBody, setRuleBody] = useState("");
  const [copied, setCopied] = useState(false);

  // MCP Catalog state
  const [catalogQuery, setCatalogQuery] = useState("");
  const [catalogTag, setCatalogTag] = useState("all");
  const allCatalogTags = useMemo(() => mcpCatalogTags(MCP_CATALOG), []);
  const catalogItems = useMemo(
    () => filterMcpCatalog(MCP_CATALOG, catalogQuery, catalogTag),
    [catalogQuery, catalogTag],
  );

  // Security policy editor state
  const [policyServerId, setPolicyServerId] = useState<string | null>(null);

  // Local Private RAG state
  const [ragIndex, setRagIndex] = useState<PrivateRagIndex>(() =>
    loadPrivateRagIndex()
  );
  const [ragTitle, setRagTitle] = useState("");
  const [ragContent, setRagContent] = useState("");
  const [ragQuery, setRagQuery] = useState("");
  const ragStats = useMemo(() => ragIndexStats(ragIndex), [ragIndex]);
  const ragHits = useMemo(
    () =>
      ragQuery.trim() ? searchRagIndex(ragIndex, ragQuery, { topK: 5 }) : [],
    [ragIndex, ragQuery],
  );

  const updateRag = (next: PrivateRagIndex) => {
    setRagIndex(next);
    savePrivateRagIndex(next);
  };

  const addRagDoc = () => {
    if (!ragTitle.trim() || !ragContent.trim()) return;
    const { index } = addDocumentToRagIndex(ragIndex, {
      title: ragTitle,
      content: ragContent,
    });
    updateRag(index);
    setRagTitle("");
    setRagContent("");
  };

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

  const installCatalogServer = (entry: McpCatalogEntry) => {
    if (entry.builtIn) return;
    const existing = registry.servers.find((s) => s.name === entry.name);
    if (existing) {
      props.onChange(toggleEnvMcpServer(registry, existing.id));
      return;
    }
    const next = upsertEnvMcpServer(registry, {
      name: entry.name,
      transport: entry.transport,
      commandOrUrl: entry.commandOrUrl,
      args: [...entry.args],
      description: entry.description,
      enabled: true,
    });
    props.onChange(recordEnvMcpAudit(next, {
      serverId: entry.name,
      toolName: "catalog_install",
      allowed: true,
      reason: `Installed "${entry.title}" from 1-click MCP Catalog`,
    }));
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
              Hub MCP
            </button>
            <button
              type="button"
              role="tab"
              class={`btn-quiet agent-btn${
                tab === "catalog" ? " is-active" : ""
              }`}
              onClick={() => setTab("catalog")}
            >
              MCP Catalog
            </button>
            <button
              type="button"
              role="tab"
              class={`btn-quiet agent-btn${tab === "mcp" ? " is-active" : ""}`}
              onClick={() => setTab("mcp")}
            >
              Servers & Security ({registry.servers.length})
            </button>
            <button
              type="button"
              role="tab"
              class={`btn-quiet agent-btn${tab === "rag" ? " is-active" : ""}`}
              onClick={() => setTab("rag")}
            >
              Private RAG ({ragStats.documentCount})
            </button>
            <button
              type="button"
              role="tab"
              class={`btn-quiet agent-btn${
                tab === "rules" ? " is-active" : ""
              }`}
              onClick={() => setTab("rules")}
            >
              Skills & Rules ({registry.rules.length})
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
            <div class="agent-dim">
              <strong>Always-On Offline Hub Tools:</strong> Private RAG (
              <code>rag_search</code>, <code>rag_list_docs</code>,{" "}
              <code>rag_add_doc</code>) &amp; STEM Compute / SVG Plotter (
              <code>compute_eval</code>,{" "}
              <code>plot_svg</code>) are built into Qutty&apos;s Hub MCP for
              every subscription harness.
            </div>
          </div>
        )}

        {tab === "catalog" && (
          <div class="agent-env-section" data-testid="agent-env-catalog">
            <div class="agent-env-form">
              <input
                type="text"
                placeholder="Search MCP catalog (postgres, github, docs, math…)"
                value={catalogQuery}
                onInput={(e) =>
                  setCatalogQuery((e.currentTarget as HTMLInputElement).value)}
              />
              <select
                value={catalogTag}
                onChange={(e) =>
                  setCatalogTag((e.currentTarget as HTMLSelectElement).value)}
              >
                <option value="all">All tags</option>
                {allCatalogTags.map((t) => (
                  <option key={t} value={t}>{t}</option>
                ))}
              </select>
            </div>
            <div class="mcp-catalog-grid">
              {catalogItems.map((entry) => {
                const existing = registry.servers.find((s) =>
                  s.name === entry.name
                );
                const active = entry.builtIn || existing?.enabled === true;
                return (
                  <div class="mcp-catalog-card" key={entry.id}>
                    <div class="mcp-catalog-head">
                      <strong>{entry.title}</strong>
                      {entry.verified && (
                        <span class="agent-env-badge">verified</span>
                      )}
                    </div>
                    <div class="agent-dim">{entry.description}</div>
                    <div class="mcp-catalog-foot">
                      <span class="agent-dim">
                        {entry.tags.slice(0, 3).join(" · ")}
                      </span>
                      <span class="agent-changes-spacer" />
                      {entry.builtIn
                        ? (
                          <span class="agent-env-badge is-ok">
                            Built-in ✓
                          </span>
                        )
                        : (
                          <button
                            type="button"
                            class={active
                              ? "btn-quiet agent-btn"
                              : "btn-primary agent-btn"}
                            onClick={() => installCatalogServer(entry)}
                          >
                            {active
                              ? "Disable"
                              : existing
                              ? "Enable"
                              : "+ Install"}
                          </button>
                        )}
                    </div>
                  </div>
                );
              })}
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
                  above or install from the MCP Catalog tab.
                </div>
              )}
              {registry.servers.map((s) => {
                const pol = getEnvMcpPolicy(registry, s.id);
                const editingPol = policyServerId === s.id;
                return (
                  <div class="mcp-srv-block" key={s.id}>
                    <div class="agent-env-row">
                      <input
                        type="checkbox"
                        checked={s.enabled}
                        onChange={() =>
                          props.onChange(toggleEnvMcpServer(registry, s.id))}
                      />
                      <strong>{s.name}</strong>
                      {pol.readOnly && (
                        <span class="agent-env-badge">read-only</span>
                      )}
                      {pol.requireConfirmation && (
                        <span class="agent-env-badge">confirm</span>
                      )}
                      <code class="agent-dim">
                        [{s.transport}] {s.commandOrUrl} {s.args.join(" ")}
                      </code>
                      <span class="agent-changes-spacer" />
                      <button
                        type="button"
                        class="agent-link-btn"
                        onClick={() =>
                          setPolicyServerId(editingPol ? null : s.id)}
                      >
                        {editingPol ? "Hide Policy" : "Policy"}
                      </button>
                      <button
                        type="button"
                        class="agent-link-btn is-danger"
                        onClick={() =>
                          props.onChange(removeEnvMcpServer(registry, s.id))}
                      >
                        Remove
                      </button>
                    </div>
                    {editingPol && (
                      <div
                        class="mcp-policy-editor"
                        data-testid="mcp-policy-editor"
                      >
                        <label>
                          <input
                            type="checkbox"
                            checked={pol.readOnly}
                            onChange={(e) =>
                              props.onChange(setEnvMcpPolicy(registry, {
                                ...pol,
                                readOnly:
                                  (e.currentTarget as HTMLInputElement).checked,
                              }))}
                          />{" "}
                          Read-only (block mutating calls)
                        </label>
                        <label>
                          <input
                            type="checkbox"
                            checked={pol.requireConfirmation}
                            onChange={(e) =>
                              props.onChange(setEnvMcpPolicy(registry, {
                                ...pol,
                                requireConfirmation:
                                  (e.currentTarget as HTMLInputElement).checked,
                              }))}
                          />{" "}
                          Require confirmation before tool calls
                        </label>
                        <label>
                          Rate limit/min:{" "}
                          <input
                            type="number"
                            min={1}
                            max={600}
                            value={pol.rateLimitPerMinute}
                            onInput={(e) =>
                              props.onChange(setEnvMcpPolicy(registry, {
                                ...pol,
                                rateLimitPerMinute: Math.max(
                                  1,
                                  Number(
                                    (e.currentTarget as HTMLInputElement).value,
                                  ) || 60,
                                ),
                              }))}
                          />
                        </label>
                        <label>
                          Blocked globs (comma-separated):{" "}
                          <input
                            type="text"
                            value={pol.blockedPaths.join(", ")}
                            onInput={(e) =>
                              props.onChange(setEnvMcpPolicy(registry, {
                                ...pol,
                                blockedPaths:
                                  (e.currentTarget as HTMLInputElement).value
                                    .split(",")
                                    .map((x) => x.trim())
                                    .filter(Boolean),
                              }))}
                          />
                        </label>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
            {(registry.auditLog?.length ?? 0) > 0 && (
              <div class="mcp-audit-box" data-testid="mcp-audit-log">
                <div class="agent-dim">
                  <strong>
                    Recent Security Audit Log ({registry.auditLog!.length})
                  </strong>
                </div>
                {registry.auditLog!.slice(0, 8).map((a) => (
                  <div class="mcp-audit-row" key={a.id}>
                    <span class={a.allowed ? "is-ok" : "is-err"}>
                      {a.allowed ? "✓" : "✕"}
                    </span>
                    <code>{a.serverId}.{a.toolName}</code>
                    {a.reason && <span class="agent-dim">{a.reason}</span>}
                  </div>
                ))}
              </div>
            )}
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

        {tab === "rag" && (
          <div class="agent-env-section" data-testid="agent-env-rag">
            <div class="agent-dim">
              <strong>100% Local Private RAG</strong> — {ragStats.documentCount}
              {" "}
              docs · {ragStats.chunkCount} chunks · ~
              {ragStats.totalTokens}{" "}
              tokens (offline, zero cloud uploads). Coding harnesses query this
              via <code>rag_search</code>.
            </div>
            <div class="agent-env-form is-col">
              <div class="agent-env-form">
                <input
                  type="text"
                  placeholder="Document title (e.g. architecture-spec.md)"
                  value={ragTitle}
                  onInput={(e) =>
                    setRagTitle((e.currentTarget as HTMLInputElement).value)}
                />
                <button
                  type="button"
                  class="btn-primary agent-btn"
                  onClick={addRagDoc}
                >
                  Index Locally
                </button>
              </div>
              <textarea
                rows={3}
                placeholder="Paste spec, notes, README, or textbook excerpt to index locally…"
                value={ragContent}
                onInput={(e) =>
                  setRagContent((e.currentTarget as HTMLTextAreaElement).value)}
              />
            </div>
            {ragIndex.documents.length > 0 && (
              <div class="agent-env-form">
                <input
                  type="text"
                  placeholder="Test Private RAG query…"
                  value={ragQuery}
                  onInput={(e) =>
                    setRagQuery((e.currentTarget as HTMLInputElement).value)}
                />
              </div>
            )}
            {ragHits.length > 0 && (
              <div class="mcp-rag-list">
                {ragHits.map((h, i) => (
                  <div class="mcp-rag-hit" key={i}>
                    <div class="mcp-rag-hit-head">
                      <strong>{h.title}</strong>
                      <span class="agent-dim">
                        chunk #{h.chunkIndex + 1} · score {h.score.toFixed(2)}
                      </span>
                    </div>
                    <div class="mcp-rag-hit-text">{h.text.slice(0, 240)}</div>
                  </div>
                ))}
              </div>
            )}
            <div class="agent-env-list">
              {ragIndex.documents.map((d) => (
                <div class="agent-env-row" key={d.id}>
                  <strong>{d.title}</strong>
                  <span class="agent-dim">
                    {d.chunkCount} chunks · ~{d.totalTokens} tok
                  </span>
                  <span class="agent-changes-spacer" />
                  <button
                    type="button"
                    class="agent-link-btn is-danger"
                    onClick={() =>
                      updateRag(removeDocumentFromRagIndex(ragIndex, d.id))}
                  >
                    Remove
                  </button>
                </div>
              ))}
            </div>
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
