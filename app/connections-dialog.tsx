// The SSH connection manager: a keyboard-first modal. The filter field has focus from the
// start; ↑ / ↓ move the selection, Enter connects in a new tile, Escape closes. The list is
// grouped Favorites / Qutty hosts / ~/.ssh/config / Recent (lib/connections.ts); the detail
// pane shows the selected host and its actions. Qutty hosts (qutty.conf) can be edited,
// renamed and deleted here; hosts from the user's own config are read-only and can be
// duplicated into Qutty hosts. Text that matches nothing but reads as `user@host:port` offers
// a quick connect. "Port forwards…" opens the host's forward panel (app/forwards-panel.tsx) in
// the pane, for the connection a tile to it has open.
//
// Passwords never pass through here: ssh asks for them in the tile's terminal.
//
// No confirm()/alert(): they block the desktop bridge. Deleting asks inside the pane.

import { useEffect, useMemo, useRef, useState } from "denext";
import {
  connectionGroups,
  type ConnectionItem,
  EMPTY_FORM,
  flattenGroups,
  type FormErrors,
  formForDuplicate,
  formFromHost,
  formFromQuickTarget,
  type HostForm,
  hostInputFromForm,
  keepSelection,
  moveSelection,
  quickConnectTarget,
} from "../lib/connections.ts";
import type { PtyBackend } from "../lib/pty-client.ts";
import {
  type SshHost,
  type SshHostInput,
  type SshQuickTarget,
  type SshTarget,
  targetLabel,
} from "../lib/ssh-config.ts";
import type { SshRecent } from "../lib/ssh-command.ts";
import { type KeyPlatform, shortcutLabel } from "../lib/workspace/keys.ts";
import { isTintId, TINT_IDS } from "../lib/workspace/themes.ts";
import { Modal } from "./modal.tsx";
import { ForwardsPanel } from "./forwards-panel.tsx";
import {
  buildCopyIdCommand,
  type SshKeyEntry,
  type SshKeyType,
  validateKeyGenName,
} from "../lib/ssh/keys.ts";
import {
  buildPortForwardMap,
  clusterGroupsFromHosts,
  formatJumpChain,
  parseJumpChain,
  resolveHostJumpPath,
} from "../lib/ssh/jump-chain.ts";
import {
  buildSessionLogFilename,
  HOST_PROTOCOLS,
  type HostFolderDefaults,
  type HostProtocol,
  loadHostFolders,
  loadIdentities,
  normalizeFolderPath,
  resolveInheritedHost,
  saveHostFolders,
  saveIdentities,
  SERIAL_BAUD_RATES,
  type SshIdentity,
} from "../lib/ssh/termius.ts";
import {
  CloudDiscoverPane,
  FolderDefaultsPane,
  IdentitiesSubPanel,
  KnownHostsPane,
  SerialQuickPane,
  SnippetsPane,
} from "./ssh-termius-panes.tsx";

/** What to connect to, as the workspace opens it. */
export interface ConnectRequest {
  target: SshTarget;
  label: string;
  tint?: string;
  /** A quick-connect destination (the tile then offers to save it). */
  quick?: SshQuickTarget;
}

export interface ConnectionsDialogProps {
  backend: PtyBackend;
  platform: KeyPlatform;
  /** Open straight into the New form, prefilled (the "save this host" offer). */
  initialForm?: HostForm;
  onConnect(request: ConnectRequest): void;
  /** Run a snippet command in the currently focused terminal tile. */
  onRunSnippet?(command: string, autoExecute: boolean): void;
  /** Broadcast a snippet command across all hosts tagged `#tag`. */
  onBroadcastSnippet?(tag: string, command: string, autoExecute: boolean): void;
  /** Open Remote Process Takeover pre-targeted to `target`. */
  onBrowseSessions?(target: SshTarget): void;
  onClose(): void;
}

/** The detail pane's mode. */
type Pane =
  | { mode: "view" }
  | { mode: "form"; form: HostForm; previousAlias?: string; errors: FormErrors }
  | { mode: "confirmDelete"; host: SshHost }
  | { mode: "forwards"; item: ConnectionItem }
  | { mode: "keys" }
  | { mode: "snippets" }
  | { mode: "discover" }
  | { mode: "knownHosts" }
  | { mode: "folders" }
  | { mode: "serial" };

const errorText = (err: unknown) =>
  err instanceof Error ? err.message : String(err);

/** The request for a row. */
function requestFor(item: ConnectionItem): ConnectRequest {
  const quick = "alias" in item.target ? undefined : item.target;
  return {
    target: item.target,
    label: item.label,
    ...(isTintId(item.host?.tint) ? { tint: item.host!.tint } : {}),
    ...(quick && !item.host ? { quick } : {}),
  };
}

export function ConnectionsDialog(props: ConnectionsDialogProps) {
  const { backend } = props;
  const [hosts, setHosts] = useState<SshHost[]>([]);
  const [recents, setRecents] = useState<SshRecent[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [query, setQuery] = useState("");
  // The row asked for; what is shown selected is that row if it is still listed, else the first.
  const [wanted, setWanted] = useState<string | null>(null);
  const [pane, setPane] = useState<Pane>(() =>
    props.initialForm
      ? { mode: "form", form: props.initialForm, errors: {} }
      : { mode: "view" }
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [folders, setFolders] = useState<HostFolderDefaults[]>(() =>
    loadHostFolders()
  );
  const [identities, setIdentities] = useState<SshIdentity[]>(() =>
    loadIdentities()
  );
  const [activeFolder, setActiveFolder] = useState<string>("");
  const filterRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  const updateFolders = (next: HostFolderDefaults[]) => {
    setFolders(next);
    saveHostFolders(next);
  };
  const updateIdentities = (next: SshIdentity[]) => {
    setIdentities(next);
    saveIdentities(next);
  };

  const reload = async (select?: string) => {
    try {
      const r = await backend.sshHosts();
      setHosts(r.hosts);
      setRecents(r.recents);
      if (select) setWanted(select);
      setError(null);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoaded(true);
    }
  };
  useEffect(() => {
    void reload();
    if (!props.initialForm) filterRef.current?.focus();
  }, []);

  const resolvedHosts = useMemo(
    () => hosts.map((h) => resolveInheritedHost(h, folders, identities)),
    [hosts, folders, identities],
  );
  const folderNames = useMemo(() => {
    const set = new Set<string>();
    for (const f of folders) set.add(normalizeFolderPath(f.path));
    for (const h of hosts) {
      if (h.folder) set.add(normalizeFolderPath(h.folder));
    }
    return [...set].filter(Boolean).sort();
  }, [folders, hosts]);
  const visibleHosts = useMemo(
    () =>
      activeFolder
        ? resolvedHosts.filter((h) => {
          const nf = normalizeFolderPath(h.folder ?? "");
          return nf === activeFolder || nf.startsWith(`${activeFolder} / `);
        })
        : resolvedHosts,
    [resolvedHosts, activeFolder],
  );
  const existingAliases = useMemo(
    () => new Set(hosts.flatMap((h) => h.aliases)),
    [hosts],
  );
  const groups = useMemo(
    () => connectionGroups(visibleHosts, recents, query),
    [visibleHosts, recents, query],
  );
  const clusters = useMemo(() => clusterGroupsFromHosts(hosts), [hosts]);
  const items = useMemo(() => flattenGroups(groups), [groups]);
  const quick = quickConnectTarget(query, groups);
  const selected = keepSelection(items, wanted);
  const current = items.find((i) => i.key === selected) ?? null;

  // Keep the selected row in view.
  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(".is-selected");
    el?.scrollIntoView?.({ block: "nearest" });
  }, [selected]);

  const connect = (req: ConnectRequest) => {
    props.onConnect(req);
  };
  const connectQuick = (t: SshQuickTarget) =>
    connect({ target: t, label: targetLabel(t), quick: t });

  const onFilterKey = (e: { key: string; preventDefault(): void }) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setWanted(moveSelection(items, selected, e.key === "ArrowDown" ? 1 : -1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (current) connect(requestFor(current));
      else if (quick) connectQuick(quick);
    }
  };

  const startEdit = (form: HostForm, previousAlias?: string) => {
    setError(null);
    setPane({ mode: "form", form, previousAlias, errors: {} });
  };
  const backToView = () => {
    setPane({ mode: "view" });
    setError(null);
    filterRef.current?.focus();
  };

  const save = async (form: HostForm, previousAlias?: string) => {
    const checked = hostInputFromForm(form, previousAlias);
    if (!checked.input) {
      setPane({ mode: "form", form, previousAlias, errors: checked.errors });
      return;
    }
    setBusy(true);
    try {
      const saved = await backend.sshSaveHost(checked.input);
      setQuery("");
      await reload(`${saved.favorite ? "favorites" : "qutty"}:${saved.alias}`);
      backToView();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (host: SshHost) => {
    setBusy(true);
    try {
      await backend.sshDeleteHost(host.alias);
      await reload();
      backToView();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const mod = (keys: string) => shortcutLabel(keys, props.platform);

  return (
    <Modal
      label="Connections"
      testid="connections-dialog"
      class="connections"
      onClose={props.onClose}
    >
      <div class="modal-head">
        <h2>Connections</h2>
        <div class="conn-head-tabs">
          <button
            type="button"
            class={`btn-quiet${pane.mode === "snippets" ? " is-active" : ""}`}
            data-testid="conn-snippets"
            onClick={() =>
              setPane(
                pane.mode === "snippets"
                  ? { mode: "view" }
                  : { mode: "snippets" },
              )}
          >
            Snippets
          </button>
          <button
            type="button"
            class={`btn-quiet${pane.mode === "discover" ? " is-active" : ""}`}
            data-testid="conn-discover"
            onClick={() =>
              setPane(
                pane.mode === "discover"
                  ? { mode: "view" }
                  : { mode: "discover" },
              )}
          >
            Discover
          </button>
          <button
            type="button"
            class={`btn-quiet${pane.mode === "keys" ? " is-active" : ""}`}
            data-testid="conn-keys"
            onClick={() =>
              setPane(
                pane.mode === "keys" ? { mode: "view" } : { mode: "keys" },
              )}
          >
            Keys &amp; IDs
          </button>
          <button
            type="button"
            class={`btn-quiet${pane.mode === "knownHosts" ? " is-active" : ""}`}
            data-testid="conn-known-hosts"
            onClick={() =>
              setPane(
                pane.mode === "knownHosts"
                  ? { mode: "view" }
                  : { mode: "knownHosts" },
              )}
          >
            Known Hosts
          </button>
          <button
            type="button"
            class={`btn-quiet${pane.mode === "folders" ? " is-active" : ""}`}
            data-testid="conn-folders"
            onClick={() =>
              setPane(
                pane.mode === "folders"
                  ? { mode: "view" }
                  : { mode: "folders" },
              )}
          >
            Folders
          </button>
          <button
            type="button"
            class={`btn-quiet${pane.mode === "serial" ? " is-active" : ""}`}
            data-testid="conn-serial"
            onClick={() => setPane(
              pane.mode === "serial" ? { mode: "view" } : { mode: "serial" },
            )}
          >
            Serial
          </button>
          <button
            type="button"
            class="btn-quiet"
            data-testid="conn-new"
            onClick={() => startEdit({ ...EMPTY_FORM })}
          >
            + New host
          </button>
        </div>
        <button
          type="button"
          class="bar-btn"
          data-testid="conn-close"
          aria-label="Close connections"
          onClick={props.onClose}
        >
          ×
        </button>
      </div>
      <div class="conn-filter-row">
        <input
          ref={filterRef}
          type="text"
          class="text-input conn-filter"
          data-testid="conn-filter"
          placeholder="Filter hosts, or type user@host:port"
          spellcheck={false}
          autocomplete="off"
          aria-label="Filter hosts"
          aria-controls="conn-list"
          value={query}
          onInput={(e) => setQuery(e.currentTarget.value)}
          onKeyDown={onFilterKey}
        />
      </div>
      <div class="conn-body">
        <div
          class="conn-list"
          id="conn-list"
          role="listbox"
          aria-label="Hosts"
          data-testid="conn-list"
          ref={listRef}
        >
          {folderNames.length > 0 && (
            <div class="conn-cluster-bar" data-testid="conn-folder-bar">
              <span class="theme-group-label">Folders</span>
              <div class="conn-cluster-chips">
                <button
                  type="button"
                  class={`conn-cluster-btn${
                    activeFolder === "" ? " is-active" : ""
                  }`}
                  onClick={() =>
                    setActiveFolder("")}
                >
                  All
                </button>
                {folderNames.map((fn) => (
                  <button
                    key={fn}
                    type="button"
                    class={`conn-cluster-btn${
                      activeFolder === fn ? " is-active" : ""
                    }`}
                    onClick={() => setActiveFolder(fn)}
                  >
                    {fn}
                  </button>
                ))}
              </div>
            </div>
          )}
          {clusters.length > 0 && (
            <div class="conn-cluster-bar" data-testid="conn-cluster-bar">
              <span class="theme-group-label">Cluster broadcast groups</span>
              <div class="conn-cluster-chips">
                {clusters.map((cluster) => (
                  <button
                    key={cluster.tag}
                    type="button"
                    class="conn-cluster-btn"
                    data-testid={`conn-cluster-${cluster.tag}`}
                    title={`Open all ${cluster.hosts.length} hosts tagged "${cluster.tag}" side-by-side`}
                    onClick={() => {
                      for (const h of cluster.hosts) {
                        connect({
                          target: { alias: h.alias },
                          label: h.alias,
                          ...(isTintId(h.tint) ? { tint: h.tint } : {}),
                        });
                      }
                    }}
                  >
                    <span>#{cluster.tag}</span>
                    <span class="conn-cluster-count">
                      {cluster.hosts.length}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}
          {groups.map((g) => (
            <div class="conn-group" key={g.id} data-group={g.id}>
              <span class="theme-group-label">{g.label}</span>
              {g.items.map((item) => (
                <HostRow
                  key={item.key}
                  item={item}
                  selected={item.key === selected}
                  onSelect={() => setWanted(item.key)}
                  onConnect={() =>
                    connect(requestFor(item))}
                />
              ))}
            </div>
          ))}
          {quick && (
            <button
              type="button"
              class="conn-quick"
              data-testid="conn-quick"
              onClick={() => connectQuick(quick)}
            >
              <span class="conn-quick-verb">Connect to</span>
              <span class="conn-quick-target">{targetLabel(quick)}</span>
              <kbd>↵</kbd>
            </button>
          )}
          {loaded && items.length === 0 && !quick && (
            <p class="conn-empty" data-testid="conn-empty">
              {hosts.length === 0 && recents.length === 0 && query === ""
                ? "No hosts in ~/.ssh/config yet. Add one with New host."
                : "No hosts match. Type user@host or user@host:port to connect."}
            </p>
          )}
        </div>
        <div class="conn-detail" data-testid="conn-detail">
          {error && (
            <p class="form-error" role="alert" data-testid="conn-error">
              {error}
            </p>
          )}
          {pane.mode === "form" && (
            <HostFormPane
              form={pane.form}
              hosts={hosts}
              identities={identities}
              errors={pane.errors}
              editing={pane.previousAlias !== undefined}
              busy={busy}
              onChange={(form) => setPane({ ...pane, form })}
              onSave={() => void save(pane.form, pane.previousAlias)}
              onCancel={backToView}
            />
          )}
          {pane.mode === "keys" && (
            <SshKeyManagerPane
              backend={backend}
              selectedHost={current?.host}
              identities={identities}
              onIdentitiesChange={updateIdentities}
              onBack={backToView}
            />
          )}
          {pane.mode === "snippets" && (
            <SnippetsPane
              hosts={hosts}
              onRunInTerminal={props.onRunSnippet}
              onBroadcastCluster={props.onBroadcastSnippet}
              onBack={backToView}
            />
          )}
          {pane.mode === "discover" && (
            <CloudDiscoverPane
              backend={backend}
              existingAliases={existingAliases}
              onImportHost={async (input: SshHostInput) => {
                const saved = await backend.sshSaveHost(input);
                await reload(`qutty:${saved.alias}`);
              }}
              onBrowseSessions={props.onBrowseSessions}
              onBack={backToView}
            />
          )}
          {pane.mode === "knownHosts" && (
            <KnownHostsPane backend={backend} onBack={backToView} />
          )}
          {pane.mode === "folders" && (
            <FolderDefaultsPane
              folders={folders}
              identities={identities}
              onChange={updateFolders}
              onBack={backToView}
            />
          )}
          {pane.mode === "serial" && (
            <SerialQuickPane
              backend={backend}
              onSaveAndConnect={async (input: SshHostInput) => {
                const saved = await backend.sshSaveHost(input);
                await reload(`qutty:${saved.alias}`);
                connect({ target: { alias: saved.alias }, label: saved.alias });
              }}
              onBack={backToView}
            />
          )}
          {pane.mode === "confirmDelete" && (
            <ConfirmDelete
              host={pane.host}
              busy={busy}
              onDelete={() => void remove(pane.host)}
              onCancel={backToView}
            />
          )}
          {pane.mode === "forwards" && (
            <div
              class="conn-forwards"
              onKeyDown={(e) => {
                if (e.key !== "Escape") return;
                e.stopPropagation();
                backToView();
              }}
            >
              <div class="host-detail-head">
                <button
                  type="button"
                  class="btn-quiet"
                  data-testid="conn-forwards-back"
                  onClick={backToView}
                >
                  ← Back
                </button>
                <h3>{pane.item.label}</h3>
              </div>
              <ForwardsPanel
                backend={backend}
                target={pane.item.target}
                label={pane.item.label}
              />
            </div>
          )}
          {pane.mode === "view" && current && (
            <HostDetail
              item={current}
              allHosts={hosts}
              onForwards={() => setPane({ mode: "forwards", item: current })}
              onConnect={() => connect(requestFor(current))}
              onBrowseSessions={props.onBrowseSessions &&
                  current.host?.protocol !== "serial"
                ? () => props.onBrowseSessions!(current.target)
                : undefined}
              onEdit={(h) => startEdit(formFromHost(h), h.alias)}
              onDelete={(h) => setPane({ mode: "confirmDelete", host: h })}
              onDuplicate={(h) => startEdit(formForDuplicate(h, hosts))}
              onSaveQuick={(t) => startEdit(formFromQuickTarget(t))}
            />
          )}
          {pane.mode === "view" && !current && (
            <p class="conn-placeholder">
              {quick
                ? "Press Enter to connect. You can save the host afterwards."
                : "Select a host to see its settings."}
            </p>
          )}
        </div>
      </div>
      <div class="modal-foot">
        <span>
          <kbd>↑</kbd> <kbd>↓</kbd> select
        </span>
        <span>
          <kbd>↵</kbd> connect in a new tile
        </span>
        <span>
          <kbd>esc</kbd> close
        </span>
        <span class="modal-foot-end">
          <kbd>{mod("Mod+Shift+O")}</kbd> opens this
        </span>
      </div>
    </Modal>
  );
}

function HostRow(props: {
  item: ConnectionItem;
  selected: boolean;
  onSelect(): void;
  onConnect(): void;
}) {
  const { item } = props;
  const tint = isTintId(item.host?.tint) ? item.host!.tint : undefined;
  return (
    <div
      role="option"
      aria-selected={props.selected}
      class={`conn-row${props.selected ? " is-selected" : ""}`}
      data-testid="conn-row"
      data-key={item.key}
      data-group={item.group}
      onPointerDown={(e) => e.preventDefault()} // keep focus in the filter field
      onClick={props.onSelect}
      onDoubleClick={props.onConnect}
    >
      <span class="conn-tint" data-tint={tint} aria-hidden="true" />
      <span class="conn-row-text">
        <span class="conn-row-label">{item.label}</span>
        {item.detail !== item.label && (
          <span class="conn-row-detail">{item.detail}</span>
        )}
      </span>
      {item.host?.tags?.map((t) => <span class="tag" key={t}>{t}</span>)}
    </div>
  );
}

/** One `label: value` line of the detail pane (left out when there is no value). */
function Fact(
  props: { label: string; value?: string | number; mono?: boolean },
) {
  if (props.value === undefined || props.value === "") return null;
  return (
    <div class="fact">
      <dt>{props.label}</dt>
      <dd class={props.mono === false ? "" : "mono"}>{props.value}</dd>
    </div>
  );
}

interface HostDetailProps {
  item: ConnectionItem;
  allHosts: readonly SshHost[];
  onConnect(): void;
  onForwards(): void;
  onBrowseSessions?(): void;
  onEdit(host: SshHost): void;
  onDelete(host: SshHost): void;
  onDuplicate(host: SshHost): void;
  onSaveQuick(target: SshQuickTarget): void;
}

function HostDetail(props: HostDetailProps) {
  const { item } = props;
  const h = item.host;
  const quick = "alias" in item.target ? undefined : item.target;
  const tint = isTintId(h?.tint) ? h!.tint : undefined;
  const jumpChain = h?.proxyJump ? resolveHostJumpPath(h, props.allHosts) : [];
  const tunnelEdges = h ? buildPortForwardMap(h) : [];
  return (
    <div class="host-detail" data-testid="host-detail" data-key={item.key}>
      <div class="host-detail-head">
        <span class="conn-tint is-large" data-tint={tint} aria-hidden="true" />
        <h3 data-testid="host-detail-label">{item.label}</h3>
        {h && !h.editable && (
          <span class="tag" data-testid="host-readonly">read-only</span>
        )}
      </div>
      <dl class="facts">
        <Fact
          label="Protocol"
          value={h?.protocol && h.protocol !== "ssh"
            ? h.protocol.toUpperCase()
            : undefined}
          mono={false}
        />
        <Fact label="Folder" value={h?.folder} mono={false} />
        <Fact
          label="Inherited"
          value={(h as (SshHost & { inheritedFrom?: string }) | undefined)
            ?.inheritedFrom}
          mono={false}
        />
        <Fact label="User" value={h?.user ?? quick?.user} />
        <Fact label="Host" value={h?.hostName ?? quick?.host} />
        <Fact label="Port" value={h?.port ?? quick?.port} />
        <Fact label="Serial" value={h?.serialDevice} />
        <Fact
          label="Baud"
          value={h?.serialDevice ? h?.serialBaud ?? 115200 : undefined}
        />
        <Fact label="Key" value={h?.identityFile} />
        <Fact label="Jump host" value={h?.proxyJump} />
        <Fact label="Tags" value={h?.tags?.join(", ")} mono={false} />
        <Fact label="Tint" value={tint} mono={false} />
        <Fact
          label="tmux"
          value={h?.tmux ? "attach on connect" : undefined}
          mono={false}
        />
        <Fact
          label="Session log"
          value={h?.logSession
            ? `auto (~/.config/qutty/logs/${buildSessionLogFilename(h.alias)})`
            : undefined}
        />
        <Fact label="Command" value={h?.remoteCommand} />
        <Fact label="From" value={h?.source} />
      </dl>
      {jumpChain.length > 1 && (
        <div class="ssh-topology-box" data-testid="host-jump-chain">
          <span class="theme-group-label">Bastion / ProxyJump route</span>
          <div class="ssh-hop-chain">
            <span class="ssh-hop-node is-local">Local</span>
            {jumpChain.map((hop, idx) => (
              <span key={`${hop}:${idx}`} class="ssh-hop-step">
                <span class="ssh-hop-arrow">→</span>
                <span
                  class={`ssh-hop-node${
                    idx === jumpChain.length - 1 ? " is-dest" : ""
                  }`}
                >
                  {hop}
                </span>
              </span>
            ))}
          </div>
        </div>
      )}
      {tunnelEdges.length > 0 && (
        <div class="ssh-topology-box" data-testid="host-tunnel-map">
          <span class="theme-group-label">Port-Forward Topology Map</span>
          <ul class="ssh-tunnel-list">
            {tunnelEdges.map((edge) => (
              <li key={edge.spec} class="ssh-tunnel-row">
                <span class={`ssh-tunnel-kind is-${edge.kind}`}>
                  -{edge.kind}
                </span>
                <code>{edge.leftEnd}</code>
                <span class="ssh-hop-arrow">{edge.direction}</span>
                <code>{edge.rightEnd}</code>
              </li>
            ))}
          </ul>
        </div>
      )}
      {h && h.directives.length > 0 && (
        <div class="directives" data-testid="host-directives">
          <span class="theme-group-label">Other settings</span>
          <ul>
            {h.directives.map((d, i) => (
              <li key={i}>
                <span class="mono">{d.key}</span> {d.value}
              </li>
            ))}
          </ul>
        </div>
      )}
      <div class="pane-actions">
        <button
          type="button"
          class="btn-primary"
          data-testid="host-connect"
          onClick={props.onConnect}
        >
          Connect
        </button>
        <button
          type="button"
          class="btn-quiet"
          data-testid="host-forwards"
          onClick={props.onForwards}
        >
          Port forwards…
        </button>
        {props.onBrowseSessions && (
          <button
            type="button"
            class="btn-quiet"
            data-testid="host-live-sessions"
            onClick={props.onBrowseSessions}
          >
            Live Sessions…
          </button>
        )}
        {h?.editable && (
          <button
            type="button"
            class="btn-quiet"
            data-testid="host-edit"
            onClick={() => props.onEdit(h)}
          >
            Edit
          </button>
        )}
        {h?.editable && (
          <button
            type="button"
            class="btn-quiet is-danger"
            data-testid="host-delete"
            onClick={() => props.onDelete(h)}
          >
            Delete
          </button>
        )}
        {h && !h.editable && (
          <button
            type="button"
            class="btn-quiet"
            data-testid="host-duplicate"
            onClick={() => props.onDuplicate(h)}
          >
            Duplicate to Qutty hosts
          </button>
        )}
        {!h && quick && (
          <button
            type="button"
            class="btn-quiet"
            data-testid="host-save-quick"
            onClick={() => props.onSaveQuick(quick)}
          >
            Save as a Qutty host
          </button>
        )}
      </div>
      {h && !h.editable && (
        <p class="field-hint">
          This host is in your own ssh config, which Qutty never rewrites.
        </p>
      )}
    </div>
  );
}

function ConfirmDelete(props: {
  host: SshHost;
  busy: boolean;
  onDelete(): void;
  onCancel(): void;
}) {
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => cancelRef.current?.focus(), []);
  return (
    <div
      class="confirm"
      data-testid="host-confirm-delete"
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.stopPropagation();
        props.onCancel();
      }}
    >
      <h3>Delete {props.host.alias}?</h3>
      <p class="field-hint">
        It is removed from ~/.ssh/qutty.conf. Open tiles stay connected.
      </p>
      <div class="pane-actions">
        <button
          type="button"
          class="btn-primary is-danger"
          data-testid="host-confirm-delete-yes"
          disabled={props.busy}
          onClick={props.onDelete}
        >
          Delete
        </button>
        <button
          type="button"
          class="btn-quiet"
          ref={cancelRef}
          data-testid="host-confirm-delete-no"
          onClick={props.onCancel}
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

interface HostFormPaneProps {
  form: HostForm;
  hosts: readonly SshHost[];
  identities: readonly SshIdentity[];
  errors: FormErrors;
  editing: boolean;
  busy: boolean;
  onChange(form: HostForm): void;
  onSave(): void;
  onCancel(): void;
}

type TextKey = Exclude<
  keyof HostForm,
  "favorite" | "tmux" | "tint" | "protocol" | "identityId" | "logSession"
>;

function HostFormPane(props: HostFormPaneProps) {
  const { form, errors } = props;
  const firstRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => firstRef.current?.focus(), []);
  const text = (key: TextKey, label: string, placeholder = "") => (
    <label class="form-field" key={key}>
      <span class="form-label">{label}</span>
      <input
        ref={key === "alias" ? firstRef : undefined}
        type="text"
        class={`text-input${errors[key] ? " is-invalid" : ""}`}
        data-testid={`form-${key}`}
        placeholder={placeholder}
        spellcheck={false}
        autocomplete="off"
        value={form[key]}
        onInput={(e) =>
          props.onChange({ ...form, [key]: e.currentTarget.value })}
      />
      {errors[key] && (
        <span class="form-field-error" data-testid={`form-error-${key}`}>
          {errors[key]}
        </span>
      )}
    </label>
  );
  const check = (key: "favorite" | "tmux" | "logSession", label: string) => (
    <label class="form-check">
      <input
        type="checkbox"
        data-testid={`form-${key}`}
        checked={form[key]}
        onChange={(e) =>
          props.onChange({ ...form, [key]: e.currentTarget.checked })}
      />
      {label}
    </label>
  );
  return (
    <form
      class="host-form"
      data-testid="host-form"
      onSubmit={(e) => {
        e.preventDefault();
        props.onSave();
      }}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.stopPropagation();
        props.onCancel();
      }}
    >
      <h3>{props.editing ? `Edit ${form.alias}` : "New Qutty host"}</h3>
      <div class="form-grid">
        {text("alias", "Name", "web-1")}
        <label class="form-field">
          <span class="form-label">Protocol</span>
          <select
            class="text-input"
            data-testid="form-protocol"
            value={form.protocol}
            onChange={(e) =>
              props.onChange({
                ...form,
                protocol: e.currentTarget.value as HostProtocol,
              })}
          >
            {HOST_PROTOCOLS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label} — {p.hint}
              </option>
            ))}
          </select>
        </label>
        {form.protocol === "serial"
          ? (
            <>
              {text("serialDevice", "Serial device", "/dev/cu.usbserial-0001")}
              <label class="form-field">
                <span class="form-label">Baud rate</span>
                <select
                  class="text-input"
                  data-testid="form-serialBaud"
                  value={form.serialBaud || "115200"}
                  onChange={(e) =>
                    props.onChange({
                      ...form,
                      serialBaud: e.currentTarget.value,
                    })}
                >
                  {SERIAL_BAUD_RATES.map((r) => (
                    <option key={r} value={String(r)}>{r} bps</option>
                  ))}
                </select>
              </label>
            </>
          )
          : (
            <>
              {text("hostName", "Host", "web-1.example.com")}
              {text("user", "User", "deploy")}
              {text("port", "Port", form.protocol === "telnet" ? "23" : "22")}
            </>
          )}
        {text("folder", "Folder (nested)", "Client / Prod / US-East")}
        {props.identities.length > 0 && (
          <label class="form-field">
            <span class="form-label">Reusable Identity</span>
            <select
              class="text-input"
              data-testid="form-identityId"
              value={form.identityId}
              onChange={(e) =>
                props.onChange({ ...form, identityId: e.currentTarget.value })}
            >
              <option value="">None (use host / folder fields)</option>
              {props.identities.map((id) => (
                <option key={id.id} value={id.id}>
                  {id.name}
                  {id.user ? ` (${id.user})` : ""}
                </option>
              ))}
            </select>
          </label>
        )}
        {form.protocol !== "serial" &&
          text("identityFile", "Key file", "~/.ssh/id_ed25519")}
        {form.protocol !== "serial" &&
          text("proxyJump", "Jump host", "bastion")}
        {text("tags", "Tags", "prod, eu")}
        {form.protocol !== "serial" &&
          text("remoteCommand", "Remote command", "")}
      </div>
      {props.hosts.length > 0 && (
        <div class="ssh-jump-builder" data-testid="form-jump-builder">
          <span class="form-label">Bastion chain builder</span>
          <div class="ssh-jump-builder-row">
            <select
              class="text-input"
              aria-label="Append bastion host to ProxyJump"
              value=""
              onChange={(e) => {
                const picked = e.currentTarget.value;
                if (!picked) {
                  return;
                }
                const existing = parseJumpChain(form.proxyJump).map((h) =>
                  h.raw
                );
                if (!existing.includes(picked)) {
                  const next = formatJumpChain([...existing, picked]);
                  if (next) props.onChange({ ...form, proxyJump: next });
                }
              }}
            >
              <option value="">+ Add bastion hop…</option>
              {props.hosts
                .filter((h) => h.alias !== form.alias)
                .map((h) => (
                  <option key={h.alias} value={h.alias}>
                    {h.alias}
                    {h.hostName ? ` (${h.hostName})` : ""}
                  </option>
                ))}
            </select>
            {form.proxyJump.trim() && (
              <button
                type="button"
                class="btn-quiet"
                onClick={() => props.onChange({ ...form, proxyJump: "" })}
              >
                Clear hops
              </button>
            )}
          </div>
        </div>
      )}
      <div class="form-field">
        <span class="form-label">Tint</span>
        <TintPicker
          value={form.tint}
          onChange={(tint) => props.onChange({ ...form, tint })}
        />
      </div>
      <div class="form-checks">
        {check("favorite", "Favorite")}
        {check("tmux", "Attach to tmux on connect")}
        {check("logSession", "Record session log")}
      </div>
      {props.editing && (
        <p class="field-hint">
          Settings this form does not show (forwards, agent…) are kept.
        </p>
      )}
      <div class="pane-actions">
        <button
          type="submit"
          class="btn-primary"
          data-testid="form-save"
          disabled={props.busy}
        >
          Save
        </button>
        <button
          type="button"
          class="btn-quiet"
          data-testid="form-cancel"
          onClick={props.onCancel}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}

function TintPicker(props: { value: string; onChange(tint: string): void }) {
  const options = ["", ...TINT_IDS];
  return (
    <div class="tint-picker" role="radiogroup" aria-label="Tint">
      {options.map((t) => (
        <button
          type="button"
          key={t || "none"}
          role="radio"
          aria-checked={props.value === t}
          aria-label={t || "no tint"}
          title={t || "no tint"}
          class={`tint-swatch${props.value === t ? " is-active" : ""}`}
          data-testid="form-tint"
          data-value={t || "none"}
          data-tint={t || undefined}
          onClick={() => props.onChange(t)}
        />
      ))}
    </div>
  );
}

function SshKeyManagerPane(props: {
  backend: PtyBackend;
  selectedHost?: SshHost;
  identities: readonly SshIdentity[];
  onIdentitiesChange(next: SshIdentity[]): void;
  onBack(): void;
}) {
  const [keys, setKeys] = useState<SshKeyEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [newName, setNewName] = useState("id_ed25519_qutty");
  const [newType, setNewType] = useState<SshKeyType>("ed25519");
  const [newComment, setNewComment] = useState("");
  const [creating, setCreating] = useState(false);

  const loadKeys = async () => {
    setLoading(true);
    setErr(null);
    try {
      setKeys(await props.backend.sshKeys());
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadKeys();
  }, []);

  const generate = async (e: { preventDefault(): void }) => {
    e.preventDefault();
    const invalid = validateKeyGenName(newName);
    if (invalid) {
      setErr(invalid);
      return;
    }
    setCreating(true);
    setErr(null);
    setNotice(null);
    try {
      const created = await props.backend.sshKeyGen({
        name: newName.trim(),
        type: newType,
        ...(newComment.trim() ? { comment: newComment.trim() } : {}),
      });
      setNotice(`Generated ${created.keyType} key ${created.privatePath}`);
      await loadKeys();
    } catch (e2) {
      setErr(errorText(e2));
    } finally {
      setCreating(false);
    }
  };

  return (
    <div class="ssh-keys-pane" data-testid="ssh-keys-pane">
      <div class="host-detail-head">
        <button type="button" class="btn-quiet" onClick={props.onBack}>
          ← Back
        </button>
        <h3>SSH Key Manager (~/.ssh)</h3>
      </div>
      {err && <p class="form-error">{err}</p>}
      {notice && <p class="ssh-keys-notice">{notice}</p>}

      <form class="ssh-keygen-form" onSubmit={(e) => void generate(e)}>
        <input
          type="text"
          class="text-input"
          placeholder="Key filename (e.g. id_ed25519_prod)"
          value={newName}
          onInput={(e) => setNewName(e.currentTarget.value)}
          data-testid="ssh-keygen-name"
        />
        <select
          class="text-input"
          value={newType}
          onChange={(e) => setNewType(e.currentTarget.value as SshKeyType)}
          aria-label="Key type"
        >
          <option value="ed25519">Ed25519</option>
          <option value="ed25519-sk">Ed25519-SK (FIDO2 / YubiKey)</option>
          <option value="ecdsa">ECDSA</option>
          <option value="ecdsa-sk">ECDSA-SK (FIDO2 / YubiKey)</option>
          <option value="rsa">RSA 4096</option>
        </select>
        <input
          type="text"
          class="text-input"
          placeholder="Comment (optional)"
          value={newComment}
          onInput={(e) => setNewComment(e.currentTarget.value)}
        />
        <button
          type="submit"
          class="btn-primary"
          disabled={creating}
          data-testid="ssh-keygen-submit"
        >
          {creating ? "Generating…" : "Generate Key"}
        </button>
      </form>

      {loading
        ? <p class="field-hint">Scanning ~/.ssh keys…</p>
        : keys.length === 0
        ? (
          <p class="field-hint">
            No public keys found in ~/.ssh. Generate an Ed25519 key above.
          </p>
        )
        : (
          <ul class="ssh-key-list">
            {keys.map((k) => (
              <li
                key={k.publicPath}
                class="ssh-key-card"
                data-testid="ssh-key-row"
              >
                <div class="ssh-key-head">
                  <strong>{k.name}</strong>
                  <span class="tag">{k.keyType}</span>
                  {k.loadedInAgent && (
                    <span class="ssh-key-agent-badge">in ssh-agent</span>
                  )}
                </div>
                <div class="ssh-key-meta">
                  <code>{k.publicPath}</code>
                  {k.fingerprint && <code>{k.fingerprint}</code>}
                </div>
                <div class="pane-actions">
                  {k.publicKey && (
                    <button
                      type="button"
                      class="btn-quiet"
                      onClick={() => {
                        void navigator.clipboard?.writeText(k.publicKey!);
                        setNotice(`Copied public key ${k.name}.pub`);
                      }}
                    >
                      Copy Public Key
                    </button>
                  )}
                  <button
                    type="button"
                    class="btn-quiet"
                    onClick={() => {
                      const cmd = buildCopyIdCommand(
                        k.publicPath,
                        props.selectedHost,
                      );
                      void navigator.clipboard?.writeText(cmd);
                      setNotice(`Copied: ${cmd}`);
                    }}
                  >
                    Copy ssh-copy-id
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}

      <IdentitiesSubPanel
        identities={props.identities}
        onChange={props.onIdentitiesChange}
      />
    </div>
  );
}
