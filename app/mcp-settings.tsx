// Settings → Agents → MCP Servers manager: add from curated official templates or custom
// stdio/HTTP entries, toggle enabled/harnesses, and export standard `.mcp.json` (Claude Code)
// or `config.toml` (Codex) blocks in one click.

import { useState } from "denext";
import {
  buildClaudeMcpJson,
  buildCodexMcpToml,
  MCP_STORAGE_KEY,
  MCP_TEMPLATES,
  type McpHarness,
  type McpServerEntry,
  type McpTransport,
  nextMcpServerId,
  parseMcpArgs,
  parseMcpEnv,
  parseMcpServers,
  sanitizeMcpServer,
} from "../lib/agent/mcp-registry.ts";

function loadServers(): McpServerEntry[] {
  try {
    return parseMcpServers(globalThis.localStorage?.getItem(MCP_STORAGE_KEY));
  } catch {
    return [];
  }
}

function saveServers(list: readonly McpServerEntry[]): void {
  try {
    globalThis.localStorage?.setItem(MCP_STORAGE_KEY, JSON.stringify(list));
  } catch {
    // Storage unavailable or full.
  }
}

export function McpServersSection() {
  const [servers, setServers] = useState<McpServerEntry[]>(loadServers);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [transport, setTransport] = useState<McpTransport>("stdio");
  const [command, setCommand] = useState("npx");
  const [argsText, setArgsText] = useState("");
  const [url, setUrl] = useState("");
  const [envText, setEnvText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  const commit = (next: McpServerEntry[]) => {
    setServers(next);
    saveServers(next);
  };

  const addTemplate = (tplId: string) => {
    const tpl = MCP_TEMPLATES.find((t) => t.id === tplId);
    if (!tpl) return;
    const entry = sanitizeMcpServer({
      id: nextMcpServerId(tpl.id, servers),
      name: tpl.name,
      transport: tpl.transport,
      ...(tpl.command ? { command: tpl.command } : {}),
      ...(tpl.args ? { args: tpl.args } : {}),
      ...(tpl.url ? { url: tpl.url } : {}),
      enabled: true,
      harnesses: tpl.harnesses,
    });
    if (entry) commit([...servers, entry]);
  };

  const submitCustom = (e: { preventDefault(): void }) => {
    e.preventDefault();
    setError(null);
    const id = nextMcpServerId(name || "mcp-server", servers);
    const entry = sanitizeMcpServer({
      id,
      name: name.trim(),
      transport,
      ...(transport === "stdio"
        ? { command: command.trim(), args: parseMcpArgs(argsText) }
        : { url: url.trim() }),
      env: parseMcpEnv(envText),
      enabled: true,
      harnesses: ["claude", "codex", "acp"],
    });
    if (!entry) {
      setError(
        transport === "stdio"
          ? "Name and command are required for stdio MCP servers."
          : "Name and a valid http(s):// URL are required.",
      );
      return;
    }
    commit([...servers, entry]);
    setName("");
    setArgsText("");
    setUrl("");
    setEnvText("");
    setAdding(false);
  };

  const toggleHarness = (id: string, harness: McpHarness) => {
    commit(
      servers.map((s) => {
        if (s.id !== id) return s;
        const has = s.harnesses.includes(harness);
        const next = has
          ? s.harnesses.filter((h) => h !== harness)
          : [...s.harnesses, harness];
        return { ...s, harnesses: next.length > 0 ? next : s.harnesses };
      }),
    );
  };

  const copyConfig = (label: string, text: string) => {
    void globalThis.navigator?.clipboard?.writeText(text).catch(() => {});
    setCopied(label);
    setTimeout(() => setCopied((c) => (c === label ? null : c)), 1500);
  };

  return (
    <div class="mcp-settings" data-testid="mcp-settings">
      <div class="mcp-settings-head">
        <div>
          <strong>MCP Servers</strong>
          <p class="settings-hint">
            Manage Model Context Protocol servers across Claude Code, Codex, and
            ACP coding harnesses.
          </p>
        </div>
        <div class="mcp-settings-actions">
          <button
            type="button"
            class="btn-quiet"
            data-testid="mcp-copy-claude"
            disabled={servers.length === 0}
            onClick={() => copyConfig("claude", buildClaudeMcpJson(servers))}
          >
            {copied === "claude" ? "Copied .mcp.json" : "Copy .mcp.json"}
          </button>
          <button
            type="button"
            class="btn-quiet"
            data-testid="mcp-copy-codex"
            disabled={servers.length === 0}
            onClick={() => copyConfig("codex", buildCodexMcpToml(servers))}
          >
            {copied === "codex" ? "Copied TOML" : "Copy Codex TOML"}
          </button>
          <button
            type="button"
            class="btn-primary"
            data-testid="mcp-add-toggle"
            onClick={() => setAdding((v) => !v)}
          >
            {adding ? "Cancel" : "+ Custom Server"}
          </button>
        </div>
      </div>

      <div class="mcp-templates">
        <span class="mcp-templates-label">Quick add:</span>
        {MCP_TEMPLATES.map((tpl) => (
          <button
            type="button"
            key={tpl.id}
            class="mcp-template-chip"
            data-testid="mcp-template-btn"
            data-template={tpl.id}
            title={tpl.description}
            onClick={() => addTemplate(tpl.id)}
          >
            + {tpl.name}
          </button>
        ))}
      </div>

      {adding && (
        <form
          class="mcp-form"
          data-testid="mcp-custom-form"
          onSubmit={submitCustom}
        >
          <div class="mcp-form-row">
            <input
              type="text"
              placeholder="Server name (e.g. Postgres)"
              value={name}
              onInput={(e) =>
                setName((e.currentTarget as HTMLInputElement).value)}
            />
            <select
              value={transport}
              onChange={(e) =>
                setTransport(
                  (e.currentTarget as HTMLSelectElement).value as McpTransport,
                )}
            >
              <option value="stdio">stdio</option>
              <option value="http">HTTP</option>
            </select>
          </div>
          {transport === "stdio"
            ? (
              <div class="mcp-form-row">
                <input
                  type="text"
                  placeholder="Command (e.g. npx, uvx)"
                  value={command}
                  onInput={(e) =>
                    setCommand((e.currentTarget as HTMLInputElement).value)}
                />
                <input
                  type="text"
                  placeholder="Args (e.g. -y @modelcontextprotocol/server-git)"
                  value={argsText}
                  onInput={(e) =>
                    setArgsText((e.currentTarget as HTMLInputElement).value)}
                />
              </div>
            )
            : (
              <input
                type="url"
                placeholder="https://mcp.example.com/sse"
                value={url}
                onInput={(e) =>
                  setUrl((e.currentTarget as HTMLInputElement).value)}
              />
            )}
          <textarea
            rows={2}
            placeholder="Optional env (KEY=VALUE per line; QUTTY_* keys are ignored)"
            value={envText}
            onInput={(e) =>
              setEnvText((e.currentTarget as HTMLTextAreaElement).value)}
          />
          {error && <div class="agent-change-error">{error}</div>}
          <div class="mcp-form-actions">
            <button type="submit" class="btn-primary">Save MCP Server</button>
          </div>
        </form>
      )}

      {servers.length === 0
        ? (
          <div class="settings-hint">
            No MCP servers configured yet. Click any template above or add a
            custom server.
          </div>
        )
        : (
          <div class="mcp-list" data-testid="mcp-list">
            {servers.map((s) => (
              <div
                class={`mcp-row${s.enabled ? "" : " is-disabled"}`}
                data-testid="mcp-row"
                key={s.id}
              >
                <label class="mcp-row-main">
                  <input
                    type="checkbox"
                    checked={s.enabled}
                    onChange={(e) =>
                      commit(
                        servers.map((x) =>
                          x.id === s.id
                            ? {
                              ...x,
                              enabled: (e.currentTarget as HTMLInputElement)
                                .checked,
                            }
                            : x
                        ),
                      )}
                  />
                  <span class="mcp-row-name">{s.name}</span>
                  <span class="mcp-row-badge">{s.transport}</span>
                  <code class="mcp-row-cmd">
                    {s.transport === "http"
                      ? s.url
                      : [s.command, ...(s.args ?? [])].join(" ")}
                  </code>
                </label>
                <div class="mcp-row-controls">
                  {(["claude", "codex", "acp"] as const).map((h) => (
                    <button
                      type="button"
                      key={h}
                      class={`mcp-harness-chip${
                        s.harnesses.includes(h) ? " is-on" : ""
                      }`}
                      onClick={() => toggleHarness(s.id, h)}
                    >
                      {h}
                    </button>
                  ))}
                  <button
                    type="button"
                    class="agent-link-btn is-danger"
                    onClick={() => commit(servers.filter((x) => x.id !== s.id))}
                  >
                    Remove
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
    </div>
  );
}
