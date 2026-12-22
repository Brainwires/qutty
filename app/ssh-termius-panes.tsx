// Termius-parity panes for Qutty's Connections Manager:
// - SnippetsPane (#198): parameterized shell snippets (`{{var}}`) with 1-click run & cluster broadcast
// - CloudDiscoverPane (#204): local-CLI host auto-discovery (Tailscale, AWS, GCP, Azure, DO, Multipass)
// - KnownHostsPane (#205): visual `~/.ssh/known_hosts` inspector & stale-key removal
// - IdentitiesSubPanel (#203): reusable Identity Vault profiles shared across hosts & folders
// - SerialQuickPane (#200): local serial port enumeration & console launcher
// - FolderDefaultsPane (#202): nested folder hierarchy with inherited connection defaults

import { useEffect, useMemo, useState } from "denext";
import type { PtyBackend } from "../lib/pty-client.ts";
import type { SshHost, SshHostInput, SshTarget } from "../lib/ssh-config.ts";
import { TINT_IDS } from "../lib/workspace/themes.ts";
import {
  type CommandSnippet,
  type DiscoveredHost,
  extractSnippetVars,
  filterSnippets,
  HOST_PROTOCOLS,
  type HostFolderDefaults,
  type HostProtocol,
  type KnownHostEntry,
  loadSnippets,
  normalizeFolderPath,
  renderSnippetCommand,
  saveSnippets,
  SERIAL_BAUD_RATES,
  type SshIdentity,
} from "../lib/ssh/termius.ts";

const errorText = (err: unknown) =>
  err instanceof Error ? err.message : String(err);

// ---------------------------------------------------------------------------------------------
// #198 — Snippets Pane (parameterized `{{vars}}` + single/cluster broadcast execution)
// ---------------------------------------------------------------------------------------------

export function SnippetsPane(props: {
  hosts: readonly SshHost[];
  onRunInTerminal?(command: string, autoExecute: boolean): void;
  onBroadcastCluster?(tag: string, command: string, autoExecute: boolean): void;
  onBack(): void;
}) {
  const [snippets, setSnippets] = useState<CommandSnippet[]>(() =>
    loadSnippets()
  );
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(
    () => snippets[0]?.id ?? null,
  );
  const [varValues, setVarValues] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [draftTitle, setDraftTitle] = useState("");
  const [draftCmd, setDraftCmd] = useState("");
  const [draftDesc, setDraftDesc] = useState("");
  const [draftTags, setDraftTags] = useState("");
  const [draftAutoExec, setDraftAutoExec] = useState(true);

  const visible = useMemo(
    () => filterSnippets(snippets, query),
    [snippets, query],
  );
  const selected = visible.find((s) => s.id === selectedId) ?? visible[0] ??
    null;
  const vars = useMemo(
    () => selected ? extractSnippetVars(selected.command) : [],
    [selected?.id, selected?.command],
  );
  const rendered = selected
    ? renderSnippetCommand(selected.command, varValues)
    : "";

  const clusterTags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const h of props.hosts) {
      for (const t of h.tags ?? []) {
        counts.set(t, (counts.get(t) ?? 0) + 1);
      }
    }
    return [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [props.hosts]);

  const persist = (next: CommandSnippet[]) => {
    setSnippets(next);
    saveSnippets(next);
  };

  const addSnippet = (e: { preventDefault(): void }) => {
    e.preventDefault();
    const title = draftTitle.trim();
    const command = draftCmd.trim();
    if (!title || !command) return;
    const item: CommandSnippet = {
      id: `snip-${Date.now().toString(36)}`,
      title,
      command,
      ...(draftDesc.trim() ? { description: draftDesc.trim() } : {}),
      tags: draftTags.split(/[\s,]+/).filter(Boolean),
      autoExecute: draftAutoExec,
    };
    const next = [item, ...snippets];
    persist(next);
    setSelectedId(item.id);
    setDraftTitle("");
    setDraftCmd("");
    setDraftDesc("");
    setDraftTags("");
    setAdding(false);
    setNotice(`Saved snippet "${title}"`);
  };

  const removeSnippet = (id: string) => {
    const next = snippets.filter((s) => s.id !== id);
    persist(next);
    if (selectedId === id) setSelectedId(next[0]?.id ?? null);
  };

  return (
    <div class="ssh-termius-pane" data-testid="ssh-snippets-pane">
      <div class="host-detail-head">
        <button type="button" class="btn-quiet" onClick={props.onBack}>
          ← Back
        </button>
        <h3>Command Snippets</h3>
        <button
          type="button"
          class="btn-quiet"
          data-testid="snippet-new-btn"
          onClick={() => setAdding((v) => !v)}
        >
          {adding ? "Cancel" : "+ New Snippet"}
        </button>
      </div>
      {notice && <p class="ssh-keys-notice">{notice}</p>}

      {adding && (
        <form
          class="ssh-mini-form"
          data-testid="snippet-create-form"
          onSubmit={addSnippet}
        >
          <input
            type="text"
            class="text-input"
            placeholder="Title (e.g. Restart Nginx)"
            value={draftTitle}
            onInput={(e) => setDraftTitle(e.currentTarget.value)}
            data-testid="snippet-title-input"
          />
          <textarea
            class="text-input ssh-code-area"
            rows={2}
            placeholder="Command with optional {{variables}}, e.g. sudo systemctl restart {{service}}"
            value={draftCmd}
            onInput={(e) => setDraftCmd(e.currentTarget.value)}
            data-testid="snippet-cmd-input"
          />
          <div class="ssh-mini-row">
            <input
              type="text"
              class="text-input"
              placeholder="Description (optional)"
              value={draftDesc}
              onInput={(e) => setDraftDesc(e.currentTarget.value)}
            />
            <input
              type="text"
              class="text-input"
              placeholder="Tags (ops, deploy)"
              value={draftTags}
              onInput={(e) => setDraftTags(e.currentTarget.value)}
            />
          </div>
          <div class="ssh-mini-row">
            <label class="form-check">
              <input
                type="checkbox"
                checked={draftAutoExec}
                onChange={(e) => setDraftAutoExec(e.currentTarget.checked)}
              />
              Auto-execute (append Enter)
            </label>
            <button
              type="submit"
              class="btn-primary"
              data-testid="snippet-save-btn"
            >
              Save Snippet
            </button>
          </div>
        </form>
      )}

      <input
        type="text"
        class="text-input"
        placeholder="Filter snippets by name, command, or tag…"
        value={query}
        onInput={(e) => setQuery(e.currentTarget.value)}
        data-testid="snippet-filter"
      />

      <div class="ssh-snippet-split">
        <div class="ssh-snippet-list">
          {visible.map((s) => (
            <button
              key={s.id}
              type="button"
              class={`ssh-snippet-row${
                selected?.id === s.id ? " is-active" : ""
              }`}
              data-testid="snippet-row"
              onClick={() => {
                setSelectedId(s.id);
                setVarValues({});
              }}
            >
              <strong>{s.title}</strong>
              <code>{s.command}</code>
              {s.tags.length > 0 && (
                <span class="ssh-mini-tags">
                  {s.tags.map((t) => <span class="tag" key={t}>#{t}</span>)}
                </span>
              )}
            </button>
          ))}
          {visible.length === 0 && (
            <p class="field-hint">No snippets match your search.</p>
          )}
        </div>

        {selected && (
          <div class="ssh-snippet-detail" data-testid="snippet-detail">
            <div class="ssh-key-head">
              <strong>{selected.title}</strong>
              <button
                type="button"
                class="btn-quiet is-danger"
                onClick={() =>
                  removeSnippet(selected.id)}
              >
                Delete
              </button>
            </div>
            {selected.description && (
              <p class="field-hint">{selected.description}</p>
            )}
            {vars.length > 0 && (
              <div class="ssh-var-grid">
                {vars.map((v) => (
                  <label class="form-field" key={v}>
                    <span class="form-label">{`{{${v}}}`}</span>
                    <input
                      type="text"
                      class="text-input"
                      data-testid={`snippet-var-${v}`}
                      placeholder={`Enter ${v}…`}
                      value={varValues[v] ?? ""}
                      onInput={(e) =>
                        setVarValues((prev) => ({
                          ...prev,
                          [v]: e.currentTarget.value,
                        }))}
                    />
                  </label>
                ))}
              </div>
            )}
            <pre
              class="ssh-cmd-preview"
              data-testid="snippet-preview"
            >{rendered}</pre>
            <div class="pane-actions">
              {props.onRunInTerminal && (
                <button
                  type="button"
                  class="btn-primary"
                  data-testid="snippet-run-active"
                  onClick={() => {
                    props.onRunInTerminal!(
                      rendered,
                      selected.autoExecute !== false,
                    );
                    setNotice(`Sent "${selected.title}" to active terminal`);
                  }}
                >
                  Run in Active Terminal
                </button>
              )}
              <button
                type="button"
                class="btn-quiet"
                onClick={() => {
                  void navigator.clipboard?.writeText(rendered);
                  setNotice("Copied command to clipboard");
                }}
              >
                Copy
              </button>
            </div>
            {props.onBroadcastCluster && clusterTags.length > 0 && (
              <div class="ssh-cluster-run">
                <span class="theme-group-label">
                  Broadcast snippet to #cluster
                </span>
                <div class="conn-cluster-chips">
                  {clusterTags.map(([tag, count]) => (
                    <button
                      key={tag}
                      type="button"
                      class="conn-cluster-btn"
                      data-testid={`snippet-broadcast-${tag}`}
                      onClick={() => {
                        props.onBroadcastCluster!(
                          tag,
                          rendered,
                          selected.autoExecute !== false,
                        );
                        setNotice(
                          `Broadcast "${selected.title}" to #${tag} (${count} hosts)`,
                        );
                      }}
                    >
                      <span>#{tag}</span>
                      <span class="conn-cluster-count">{count}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// #204 — Local-CLI Cloud & Tailscale Host Auto-Discovery
// ---------------------------------------------------------------------------------------------

export function CloudDiscoverPane(props: {
  backend: PtyBackend;
  existingAliases: ReadonlySet<string>;
  onImportHost(input: SshHostInput): Promise<void>;
  onBrowseSessions?(target: SshTarget): void;
  onBack(): void;
}) {
  const [hosts, setHosts] = useState<DiscoveredHost[]>([]);
  const [providers, setProviders] = useState<string[]>([]);
  const [scanning, setScanning] = useState(false);
  const [importing, setImporting] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const scan = async () => {
    if (!props.backend.sshDiscoverHosts) return;
    setScanning(true);
    setErr(null);
    setNotice(null);
    try {
      const res = await props.backend.sshDiscoverHosts();
      setHosts(res.hosts);
      setProviders(res.providersChecked);
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setScanning(false);
    }
  };

  useEffect(() => {
    void scan();
  }, []);

  const importOne = async (d: DiscoveredHost) => {
    setImporting(d.alias);
    setErr(null);
    try {
      let alias = d.alias;
      for (let n = 2; props.existingAliases.has(alias); n++) {
        alias = `${d.alias}-${n}`;
      }
      await props.onImportHost({
        alias,
        hostName: d.hostName,
        ...(d.user ? { user: d.user } : {}),
        tags: d.tags,
        folder: `Discovered / ${d.provider}`,
      });
      setNotice(`Imported ${alias} (${d.hostName}) into Qutty hosts`);
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setImporting(null);
    }
  };

  return (
    <div class="ssh-termius-pane" data-testid="ssh-discover-pane">
      <div class="host-detail-head">
        <button type="button" class="btn-quiet" onClick={props.onBack}>
          ← Back
        </button>
        <h3>Local-CLI Host Discovery</h3>
        <button
          type="button"
          class="btn-quiet"
          disabled={scanning}
          data-testid="discover-rescan"
          onClick={() => void scan()}
        >
          {scanning ? "Scanning…" : "Rescan"}
        </button>
      </div>
      <p class="field-hint">
        Discovers hosts using local CLIs already authenticated on this computer
        (Tailscale, AWS, GCP, Azure, DigitalOcean, Multipass) — zero cloud
        accounts required.
      </p>
      {providers.length > 0 && (
        <p class="field-hint">
          CLIs detected: <code>{providers.join(", ")}</code>
        </p>
      )}
      {err && <p class="form-error">{err}</p>}
      {notice && <p class="ssh-keys-notice">{notice}</p>}

      {scanning && hosts.length === 0
        ? <p class="field-hint">Probing installed CLIs…</p>
        : hosts.length === 0
        ? (
          <p class="field-hint">
            No hosts discovered. Sign into <code>tailscale</code>,{" "}
            <code>aws</code>, <code>gcloud</code>, <code>az</code>,{" "}
            <code>doctl</code>, or <code>multipass</code>{" "}
            locally and click Rescan.
          </p>
        )
        : (
          <ul class="ssh-key-list">
            {hosts.map((d) => {
              const exists = props.existingAliases.has(d.alias);
              return (
                <li
                  key={`${d.provider}:${d.alias}:${d.hostName}`}
                  class="ssh-key-card"
                  data-testid="discover-row"
                >
                  <div class="ssh-key-head">
                    <strong>{d.alias}</strong>
                    <span class="tag">{d.provider}</span>
                    {d.state && <span class="tag">{d.state}</span>}
                    {d.region && <span class="tag">{d.region}</span>}
                  </div>
                  <div class="ssh-key-meta">
                    <code>
                      {d.user ? `${d.user}@${d.hostName}` : d.hostName}
                    </code>
                    {d.detail && <span>{d.detail}</span>}
                  </div>
                  <div class="pane-actions">
                    <button
                      type="button"
                      class={exists ? "btn-quiet" : "btn-primary"}
                      disabled={importing === d.alias}
                      data-testid={`discover-import-${d.alias}`}
                      onClick={() => void importOne(d)}
                    >
                      {importing === d.alias
                        ? "Importing…"
                        : exists
                        ? "Import Copy"
                        : "Import to Hosts"}
                    </button>
                    {props.onBrowseSessions && (
                      <button
                        type="button"
                        class="btn-quiet"
                        data-testid={`discover-sessions-${d.alias}`}
                        onClick={() =>
                          props.onBrowseSessions!({
                            host: d.hostName,
                            ...(d.user ? { user: d.user } : {}),
                          })}
                      >
                        Live Sessions…
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// #205 — Visual `known_hosts` Manager
// ---------------------------------------------------------------------------------------------

export function KnownHostsPane(props: {
  backend: PtyBackend;
  onBack(): void;
}) {
  const [entries, setEntries] = useState<KnownHostEntry[]>([]);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = async () => {
    if (!props.backend.sshKnownHosts) return;
    setLoading(true);
    setErr(null);
    try {
      setEntries(await props.backend.sshKnownHosts());
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const remove = async (entry: KnownHostEntry) => {
    if (!props.backend.sshRemoveKnownHost) return;
    setErr(null);
    try {
      const next = await props.backend.sshRemoveKnownHost(entry.lineNumber);
      setEntries(next);
      setNotice(`Removed host key at line ${entry.lineNumber}`);
    } catch (e) {
      setErr(errorText(e));
    }
  };

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter((e) =>
      e.hosts.toLowerCase().includes(q) ||
      e.keyType.toLowerCase().includes(q) ||
      e.keyPreview.toLowerCase().includes(q)
    );
  }, [entries, query]);

  return (
    <div class="ssh-termius-pane" data-testid="ssh-known-hosts-pane">
      <div class="host-detail-head">
        <button type="button" class="btn-quiet" onClick={props.onBack}>
          ← Back
        </button>
        <h3>Known Hosts (~/.ssh/known_hosts)</h3>
      </div>
      <p class="field-hint">
        Remove stale host keys cleanly after reprovisioning a VM or rotating a
        server key.
      </p>
      {err && <p class="form-error">{err}</p>}
      {notice && <p class="ssh-keys-notice">{notice}</p>}
      <input
        type="text"
        class="text-input"
        placeholder="Filter hostnames, IPs, or key type…"
        value={query}
        onInput={(e) => setQuery(e.currentTarget.value)}
        data-testid="known-hosts-filter"
      />
      {loading
        ? <p class="field-hint">Reading ~/.ssh/known_hosts…</p>
        : filtered.length === 0
        ? <p class="field-hint">No matching entries in ~/.ssh/known_hosts.</p>
        : (
          <ul class="ssh-key-list">
            {filtered.map((e) => (
              <li
                key={`${e.lineNumber}:${e.hosts}`}
                class="ssh-key-card"
                data-testid="known-host-row"
              >
                <div class="ssh-key-head">
                  <strong>{e.hashed ? "(hashed host)" : e.hosts}</strong>
                  <span class="tag">{e.keyType}</span>
                  <span class="tag">line {e.lineNumber}</span>
                </div>
                <div class="ssh-key-meta">
                  <code>{e.keyPreview}</code>
                </div>
                <div class="pane-actions">
                  <button
                    type="button"
                    class="btn-quiet is-danger"
                    data-testid={`known-host-remove-${e.lineNumber}`}
                    onClick={() => void remove(e)}
                  >
                    Remove Key
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// #203 — Reusable Identity Vault Sub-Panel (inside SSH Keys & Identities)
// ---------------------------------------------------------------------------------------------

export function IdentitiesSubPanel(props: {
  identities: readonly SshIdentity[];
  onChange(next: SshIdentity[]): void;
}) {
  const [name, setName] = useState("");
  const [user, setUser] = useState("");
  const [identityFile, setIdentityFile] = useState("~/.ssh/id_ed25519");

  const add = (e: { preventDefault(): void }) => {
    e.preventDefault();
    if (!name.trim()) return;
    const item: SshIdentity = {
      id: `id-${Date.now().toString(36)}`,
      name: name.trim(),
      ...(user.trim() ? { user: user.trim() } : {}),
      ...(identityFile.trim() ? { identityFile: identityFile.trim() } : {}),
    };
    props.onChange([item, ...props.identities]);
    setName("");
    setUser("");
  };

  return (
    <div class="ssh-identity-box" data-testid="ssh-identities-panel">
      <h4>Reusable Identities</h4>
      <p class="field-hint">
        Attach an identity to hosts or folders — updating it updates every
        linked host.
      </p>
      <form class="ssh-keygen-form" onSubmit={add}>
        <input
          type="text"
          class="text-input"
          placeholder="Identity name (e.g. Prod Ops)"
          value={name}
          onInput={(e) => setName(e.currentTarget.value)}
          data-testid="identity-name-input"
        />
        <input
          type="text"
          class="text-input"
          placeholder="User (e.g. deploy)"
          value={user}
          onInput={(e) => setUser(e.currentTarget.value)}
          data-testid="identity-user-input"
        />
        <input
          type="text"
          class="text-input"
          placeholder="Key path (~/.ssh/id_ed25519_sk)"
          value={identityFile}
          onInput={(e) => setIdentityFile(e.currentTarget.value)}
        />
        <button
          type="submit"
          class="btn-primary"
          data-testid="identity-add-btn"
        >
          Add Identity
        </button>
      </form>
      {props.identities.length > 0 && (
        <ul class="ssh-key-list">
          {props.identities.map((id) => (
            <li key={id.id} class="ssh-key-card" data-testid="identity-row">
              <div class="ssh-key-head">
                <strong>{id.name}</strong>
                {id.user && <span class="tag">{id.user}</span>}
                <button
                  type="button"
                  class="btn-quiet is-danger"
                  onClick={() =>
                    props.onChange(
                      props.identities.filter((x) =>
                        x.id !== id.id
                      ),
                    )}
                >
                  Remove
                </button>
              </div>
              {id.identityFile && (
                <div class="ssh-key-meta">
                  <code>{id.identityFile}</code>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// #200 — Serial Port Quick-Connect Pane
// ---------------------------------------------------------------------------------------------

export function SerialQuickPane(props: {
  backend: PtyBackend;
  onSaveAndConnect(input: SshHostInput): Promise<void>;
  onBack(): void;
}) {
  const [ports, setPorts] = useState<string[]>([]);
  const [device, setDevice] = useState("");
  const [baud, setBaud] = useState(115200);
  const [alias, setAlias] = useState("serial-console");
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);

  const scan = async () => {
    if (!props.backend.sshSerialPorts) return;
    setLoading(true);
    setErr(null);
    try {
      const list = await props.backend.sshSerialPorts();
      setPorts(list);
      if (list.length > 0 && !device) setDevice(list[0]);
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void scan();
  }, []);

  const submit = async (e: { preventDefault(): void }) => {
    e.preventDefault();
    if (!device.trim() || !alias.trim()) return;
    setErr(null);
    try {
      await props.onSaveAndConnect({
        alias: alias.trim(),
        protocol: "serial",
        serialDevice: device.trim(),
        serialBaud: baud,
        tags: ["serial"],
      });
    } catch (e2) {
      setErr(errorText(e2));
    }
  };

  return (
    <form
      class="ssh-termius-pane"
      data-testid="ssh-serial-pane"
      onSubmit={(e) => void submit(e)}
    >
      <div class="host-detail-head">
        <button type="button" class="btn-quiet" onClick={props.onBack}>
          ← Back
        </button>
        <h3>Serial Port Console (TTY / COM)</h3>
        <button
          type="button"
          class="btn-quiet"
          onClick={() => void scan()}
        >
          Refresh Ports
        </button>
      </div>
      <p class="field-hint">
        Connect directly to routers, switches, Raspberry Pi, ESP32/Arduino, and
        embedded consoles.
      </p>
      {err && <p class="form-error">{err}</p>}
      <div class="form-grid">
        <label class="form-field">
          <span class="form-label">Profile Name</span>
          <input
            type="text"
            class="text-input"
            value={alias}
            onInput={(e) => setAlias(e.currentTarget.value)}
            data-testid="serial-alias"
          />
        </label>
        <label class="form-field">
          <span class="form-label">Device Path</span>
          <input
            type="text"
            class="text-input"
            placeholder="/dev/cu.usbserial-0001 or COM3"
            value={device}
            onInput={(e) => setDevice(e.currentTarget.value)}
            data-testid="serial-device"
          />
        </label>
        <label class="form-field">
          <span class="form-label">Baud Rate</span>
          <select
            class="text-input"
            value={String(baud)}
            onChange={(e) => setBaud(Number(e.currentTarget.value))}
            data-testid="serial-baud"
          >
            {SERIAL_BAUD_RATES.map((r) => (
              <option key={r} value={String(r)}>{r} bps</option>
            ))}
          </select>
        </label>
      </div>
      {!loading && ports.length > 0 && (
        <div class="conn-cluster-chips">
          {ports.map((p) => (
            <button
              key={p}
              type="button"
              class={`conn-cluster-btn${device === p ? " is-active" : ""}`}
              onClick={() => setDevice(p)}
            >
              {p}
            </button>
          ))}
        </div>
      )}
      <div class="pane-actions">
        <button
          type="submit"
          class="btn-primary"
          disabled={!device.trim() || !alias.trim()}
          data-testid="serial-connect"
        >
          Save &amp; Open Serial Console
        </button>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------------------------------------
// #202 — Nested Host Folder Inherited Defaults Pane
// ---------------------------------------------------------------------------------------------

export function FolderDefaultsPane(props: {
  folders: readonly HostFolderDefaults[];
  identities: readonly SshIdentity[];
  onChange(next: HostFolderDefaults[]): void;
  onBack(): void;
}) {
  const [path, setPath] = useState("");
  const [user, setUser] = useState("");
  const [identityFile, setIdentityFile] = useState("");
  const [identityId, setIdentityId] = useState("");
  const [proxyJump, setProxyJump] = useState("");
  const [tint, setTint] = useState("");
  const [protocol, setProtocol] = useState<HostProtocol>("ssh");

  const saveFolder = (e: { preventDefault(): void }) => {
    e.preventDefault();
    const norm = normalizeFolderPath(path);
    if (!norm) return;
    const entry: HostFolderDefaults = {
      path: norm,
      ...(user.trim() ? { user: user.trim() } : {}),
      ...(identityFile.trim() ? { identityFile: identityFile.trim() } : {}),
      ...(identityId ? { identityId } : {}),
      ...(proxyJump.trim() ? { proxyJump: proxyJump.trim() } : {}),
      ...(tint ? { tint } : {}),
      ...(protocol !== "ssh" ? { protocol } : {}),
    };
    const rest = props.folders.filter((f) =>
      normalizeFolderPath(f.path) !== norm
    );
    props.onChange(
      [entry, ...rest].sort((a, b) => a.path.localeCompare(b.path)),
    );
    setPath("");
    setUser("");
    setIdentityFile("");
    setProxyJump("");
  };

  return (
    <div class="ssh-termius-pane" data-testid="ssh-folders-pane">
      <div class="host-detail-head">
        <button type="button" class="btn-quiet" onClick={props.onBack}>
          ← Back
        </button>
        <h3>Folder Inherited Defaults</h3>
      </div>
      <p class="field-hint">
        Defaults set on a parent folder (e.g.{" "}
        <code>Client / Prod</code>) automatically cascade down to nested
        subfolders and hosts.
      </p>
      <form class="ssh-mini-form" onSubmit={saveFolder}>
        <div class="form-grid">
          <label class="form-field">
            <span class="form-label">Folder Path</span>
            <input
              type="text"
              class="text-input"
              placeholder="Client A / Prod / US-East"
              value={path}
              onInput={(e) => setPath(e.currentTarget.value)}
              data-testid="folder-path-input"
            />
          </label>
          <label class="form-field">
            <span class="form-label">Default User</span>
            <input
              type="text"
              class="text-input"
              placeholder="deploy"
              value={user}
              onInput={(e) => setUser(e.currentTarget.value)}
            />
          </label>
          <label class="form-field">
            <span class="form-label">Default Key</span>
            <input
              type="text"
              class="text-input"
              placeholder="~/.ssh/id_ed25519"
              value={identityFile}
              onInput={(e) => setIdentityFile(e.currentTarget.value)}
            />
          </label>
          <label class="form-field">
            <span class="form-label">Default Jump Host</span>
            <input
              type="text"
              class="text-input"
              placeholder="bastion"
              value={proxyJump}
              onInput={(e) => setProxyJump(e.currentTarget.value)}
            />
          </label>
          <label class="form-field">
            <span class="form-label">Default Protocol</span>
            <select
              class="text-input"
              value={protocol}
              onChange={(e) =>
                setProtocol(e.currentTarget.value as HostProtocol)}
            >
              {HOST_PROTOCOLS.map((p) => (
                <option key={p.id} value={p.id}>{p.label}</option>
              ))}
            </select>
          </label>
          <label class="form-field">
            <span class="form-label">Default Tint</span>
            <select
              class="text-input"
              value={tint}
              onChange={(e) => setTint(e.currentTarget.value)}
            >
              <option value="">None</option>
              {TINT_IDS.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
          </label>
          {props.identities.length > 0 && (
            <label class="form-field">
              <span class="form-label">Reusable Identity</span>
              <select
                class="text-input"
                value={identityId}
                onChange={(e) => setIdentityId(e.currentTarget.value)}
              >
                <option value="">None</option>
                {props.identities.map((id) => (
                  <option key={id.id} value={id.id}>{id.name}</option>
                ))}
              </select>
            </label>
          )}
        </div>
        <div class="pane-actions">
          <button
            type="submit"
            class="btn-primary"
            data-testid="folder-save-btn"
          >
            Save Folder Defaults
          </button>
        </div>
      </form>

      {props.folders.length > 0 && (
        <ul class="ssh-key-list">
          {props.folders.map((f) => (
            <li key={f.path} class="ssh-key-card" data-testid="folder-row">
              <div class="ssh-key-head">
                <strong>{f.path}</strong>
                {f.protocol && <span class="tag">{f.protocol}</span>}
                {f.tint && <span class="tag">{f.tint}</span>}
                <button
                  type="button"
                  class="btn-quiet is-danger"
                  onClick={() =>
                    props.onChange(
                      props.folders.filter((x) =>
                        x.path !== f.path
                      ),
                    )}
                >
                  Remove
                </button>
              </div>
              <div class="ssh-key-meta">
                {f.user && (
                  <span>
                    user: <code>{f.user}</code>
                  </span>
                )}
                {f.identityFile && (
                  <span>
                    key: <code>{f.identityFile}</code>
                  </span>
                )}
                {f.proxyJump && (
                  <span>
                    jump: <code>{f.proxyJump}</code>
                  </span>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
