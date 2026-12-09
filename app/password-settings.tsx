// Settings → Passwords & passkeys → Passwords: Qutty's saved passwords (desktop/passwords.ts).
//
// - The "Offer to save passwords" switch (on until turned off).
// - The list, searchable by site, user name or note: per entry Show and Copy (after a
//   confirmation: the OS's own box on the desktop, asked by the backend so no page script can
//   answer it; the page's own in the demo), Edit (user name, password, note) and Delete (after a
//   confirmation). A password used on other sites too says so (the local reuse check: nothing
//   leaves the machine).
// - Import… (a Chrome, Edge, Safari, Firefox, 1Password or Bitwarden CSV export): a preview with
//   the counts (new, updated, already saved, skipped lines) before anything is saved, then an
//   offer to move the plain-text file to the Trash. Export… (a CSV, after a strong warning).
// - The "Never save" sites, each with Remove.

import { useCallback, useEffect, useRef, useState } from "denext";
import {
  autofillStatus,
  type AutofillSupport,
  type ImportPreview,
  type PasswordRow,
  type PasswordsClient,
  type RevealPurpose,
} from "../lib/passwords/client.ts";
import type { ImportCounts, PasswordChange } from "../lib/passwords/store.ts";
import { hostLabel } from "../lib/web/url.ts";
import { useWindowProfile } from "./web-stores.ts";

const message = (err: unknown) => err instanceof Error ? err.message : `${err}`;

/** Whether `row` matches every word of the search. */
function matches(row: PasswordRow, query: string): boolean {
  const hay = `${row.origin} ${row.username} ${row.note ?? ""}`.toLowerCase();
  return query.toLowerCase().split(/\s+/).every((w) => hay.includes(w));
}

/** "3 new · 1 updated · 2 already saved". */
function countsText(c: ImportCounts): string {
  return `${c.added} new · ${c.updated} updated · ${c.unchanged} already saved`;
}

/** What waits for the page's own confirmation (the demo; the desktop asks in the OS's box). */
type Pending =
  | { kind: "reveal" | "copy" | "delete"; id: string }
  | { kind: "export" }
  | null;

/** One saved password's row. */
function PasswordItem(props: {
  row: PasswordRow;
  shown: string | undefined;
  editing: boolean;
  onAsk: (kind: "reveal" | "copy" | "delete") => void;
  onHide: () => void;
  onEdit: (on: boolean) => void;
  onSave: (change: PasswordChange) => void;
}) {
  const { row, shown } = props;
  return (
    <li class="password" data-testid="password" data-id={row.id}>
      <span class="password-what">
        <span class="password-site" title={row.origin}>
          {hostLabel(row.origin)}
        </span>
        <span class="password-user" title={row.username}>
          {row.username || "(no user name)"}
        </span>
        {shown !== undefined && (
          <code class="password-value" data-testid="password-value">
            {shown}
          </code>
        )}
        {row.reused > 0 && (
          <span class="password-reused" data-testid="password-reused">
            Also used on {row.reused} other site{row.reused === 1 ? "" : "s"}
          </span>
        )}
        {row.note && <span class="password-note">{row.note}</span>}
      </span>
      <span class="password-actions">
        {shown === undefined
          ? (
            <button
              type="button"
              class="btn-quiet"
              data-testid="password-reveal"
              onClick={() => props.onAsk("reveal")}
            >
              Show
            </button>
          )
          : (
            <button
              type="button"
              class="btn-quiet"
              data-testid="password-hide"
              onClick={props.onHide}
            >
              Hide
            </button>
          )}
        <button
          type="button"
          class="btn-quiet"
          data-testid="password-copy"
          onClick={() => props.onAsk("copy")}
        >
          Copy
        </button>
        <button
          type="button"
          class="btn-quiet"
          data-testid="password-edit"
          onClick={() => props.onEdit(!props.editing)}
        >
          Edit
        </button>
        <button
          type="button"
          class="btn-quiet"
          data-testid="password-delete"
          onClick={() => props.onAsk("delete")}
        >
          Delete
        </button>
      </span>
      {props.editing && (
        <PasswordEditor
          row={props.row}
          onCancel={() => props.onEdit(false)}
          onSave={props.onSave}
        />
      )}
    </li>
  );
}

/** The inline editor: user name, a new password (blank keeps it), note. */
function PasswordEditor(props: {
  row: PasswordRow;
  onCancel: () => void;
  onSave: (change: PasswordChange) => void;
}) {
  const [username, setUsername] = useState(props.row.username);
  const [password, setPassword] = useState("");
  const [note, setNote] = useState(props.row.note ?? "");
  const value = (e: { currentTarget: HTMLInputElement }) =>
    e.currentTarget.value;
  return (
    <form
      class="password-editor"
      data-testid="password-editor"
      onSubmit={(e) => {
        e.preventDefault();
        props.onSave({
          username,
          note,
          ...(password ? { password } : {}),
        });
      }}
    >
      <input
        type="text"
        aria-label="User name"
        data-testid="password-edit-username"
        value={username}
        onInput={(e) => setUsername(value(e))}
      />
      <input
        type="password"
        aria-label="New password"
        placeholder="New password (blank keeps it)"
        autocomplete="new-password"
        data-testid="password-edit-password"
        value={password}
        onInput={(e) => setPassword(value(e))}
      />
      <input
        type="text"
        aria-label="Note"
        placeholder="Note"
        data-testid="password-edit-note"
        value={note}
        onInput={(e) => setNote(value(e))}
      />
      <button type="submit" class="btn-quiet" data-testid="password-edit-save">
        Save
      </button>
      <button type="button" class="btn-quiet" onClick={props.onCancel}>
        Cancel
      </button>
    </form>
  );
}

/** The page's own confirmation (demo) for a reveal, a copy, a delete or the export. */
function Confirmation(props: {
  pending: NonNullable<Pending>;
  row?: PasswordRow;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { pending, row } = props;
  const site = row ? hostLabel(row.origin) : "";
  const text = pending.kind === "export"
    ? "Export every saved password to a CSV file? The file is NOT encrypted: anyone and any program that can read it gets every password in it. Delete it after use."
    : pending.kind === "delete"
    ? `Delete the saved password for ${site}? It cannot be brought back.`
    : `${pending.kind === "copy" ? "Copy" : "Show"} the password for ${site}?`;
  const label = pending.kind === "export"
    ? "Export passwords…"
    : pending.kind === "delete"
    ? "Delete password"
    : pending.kind === "copy"
    ? "Copy password"
    : "Show password";
  return (
    <div class="password-confirm" data-testid="password-confirm" role="alert">
      <span class="field-hint">{text}</span>
      <button
        type="button"
        class={`btn-quiet${
          pending.kind === "copy" || pending.kind === "reveal"
            ? ""
            : " is-danger"
        }`}
        data-testid="password-confirm-ok"
        onClick={props.onConfirm}
      >
        {label}
      </button>
      <button
        type="button"
        class="btn-quiet"
        data-testid="password-confirm-cancel"
        onClick={props.onCancel}
      >
        Cancel
      </button>
    </div>
  );
}

/** The import preview, then its result and the offer to trash the file. */
function ImportPanel(props: {
  preview: ImportPreview;
  done: ImportCounts | null;
  trashed: boolean | null;
  onCommit: () => void;
  onCancel: () => void;
  onTrash: () => void;
}) {
  const { preview, done, trashed } = props;
  return (
    <div class="password-import" data-testid="passwords-import-preview">
      <span class="field-label">
        {preview.fileName} ({preview.formatName})
      </span>
      {done
        ? (
          <>
            <span class="field-hint" data-testid="passwords-import-done">
              Imported: {countsText(done)}.
            </span>
            <span class="field-hint">
              {preview.fileName}{" "}
              holds every password in plain text. Move it to the Trash now (and
              empty the Trash).
            </span>
            {trashed === null
              ? (
                <span class="password-import-actions">
                  <button
                    type="button"
                    class="btn-quiet is-danger"
                    data-testid="passwords-import-trash"
                    onClick={props.onTrash}
                  >
                    Move file to Trash
                  </button>
                  <button
                    type="button"
                    class="btn-quiet"
                    data-testid="passwords-import-keep"
                    onClick={props.onCancel}
                  >
                    Keep file
                  </button>
                </span>
              )
              : (
                <span class="field-hint" data-testid="passwords-import-trashed">
                  {trashed
                    ? "The file is in the Trash."
                    : "The file could not be moved to the Trash: delete it yourself."}
                </span>
              )}
          </>
        )
        : (
          <>
            <span class="field-hint" data-testid="passwords-import-counts">
              {preview.rows} password{preview.rows === 1 ? "" : "s"} found:{" "}
              {countsText(preview.counts)}
              {preview.skippedCount
                ? ` · ${preview.skippedCount} line${
                  preview.skippedCount === 1 ? "" : "s"
                } skipped (${
                  preview.skipped.map((s) => `${s.line}: ${s.reason}`).join(
                    ", ",
                  )
                })`
                : ""}
            </span>
            <span class="password-import-actions">
              <button
                type="button"
                class="btn-quiet"
                data-testid="passwords-import-commit"
                disabled={!preview.counts.added && !preview.counts.updated}
                onClick={props.onCommit}
              >
                Import
              </button>
              <button
                type="button"
                class="btn-quiet"
                data-testid="passwords-import-cancel"
                onClick={props.onCancel}
              >
                Cancel
              </button>
            </span>
          </>
        )}
    </div>
  );
}

/** The import's state: its preview, then what it came to. */
interface ImportState {
  preview: ImportPreview;
  done: ImportCounts | null;
  trashed: boolean | null;
}

export function PasswordSettingsSection(props: {
  passwords: PasswordsClient;
  /** Whether the tab is showing: the list is read when it is. */
  active: boolean;
}) {
  const { passwords, active } = props;
  const [rows, setRows] = useState<PasswordRow[] | null>(null);
  const [never, setNever] = useState<string[]>([]);
  const [offer, setOffer] = useState(true);
  const [query, setQuery] = useState("");
  const [shown, setShown] = useState<Record<string, string>>({});
  const [pending, setPending] = useState<Pending>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [importing, setImporting] = useState<ImportState | null>(null);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [autofill, setAutofill] = useState<AutofillSupport | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  // The window's browser profile: its passwords are listed (the backend was told).
  const profile = useWindowProfile();

  const reload = useCallback(async () => {
    try {
      await passwords.windowProfile(profile);
      const [list, sites, on, caps] = await Promise.all([
        passwords.list(),
        passwords.neverSites(),
        passwords.offerToSave(),
        passwords.autofill().catch(() => null),
      ]);
      setRows(list);
      setNever(sites);
      setOffer(on);
      setAutofill(caps);
      setError("");
    } catch (err) {
      setError(message(err));
    }
  }, [passwords, profile]);

  useEffect(() => {
    if (active) void reload();
    // Values shown go when the tab is left.
    if (!active) setShown({});
  }, [active, reload]);

  /** Run `work`, showing its error; then read the list again when `refresh`. */
  const run = async (work: () => Promise<void>, refresh = false) => {
    try {
      await work();
      setError("");
    } catch (err) {
      setError(message(err));
    }
    if (refresh) await reload();
  };

  const reveal = (id: string, purpose: RevealPurpose) =>
    run(async () => {
      const value = await passwords.reveal(id, purpose);
      if (value === null) return;
      if (purpose === "copy") {
        await navigator.clipboard.writeText(value);
        setStatus("Password copied.");
      } else setShown((s) => ({ ...s, [id]: value }));
    });

  const remove = (id: string) =>
    run(async () => {
      await passwords.delete(id);
      setShown(({ [id]: _gone, ...rest }) => rest);
    }, true);

  const doExport = () =>
    run(async () => {
      const name = await passwords.exportCsv();
      if (name) setStatus(`Exported to ${name}.`);
    });

  /** Ask (or, on the desktop, let the backend ask) before `kind`. */
  const ask = (next: NonNullable<Pending>) => {
    if (next.kind === "delete" || !passwords.confirmsNatively) {
      setPending(next);
      return;
    }
    if (next.kind === "export") void doExport();
    else void reveal(next.id, next.kind);
  };

  const confirm = () => {
    const p = pending;
    setPending(null);
    if (!p) return;
    if (p.kind === "export") void doExport();
    else if (p.kind === "delete") void remove(p.id);
    else void reveal(p.id, p.kind);
  };

  const startImport = () =>
    run(async () => {
      if (!passwords.importPick) {
        fileRef.current?.click();
        return;
      }
      const preview = await passwords.importPick();
      if (preview) setImporting({ preview, done: null, trashed: null });
    });

  const importFile = (file: File) =>
    run(async () => {
      const preview = await passwords.importText!(file.name, await file.text());
      setImporting({ preview, done: null, trashed: null });
    });

  const commit = (state: ImportState) =>
    run(async () => {
      const done = await passwords.importCommit(state.preview.token);
      setImporting({ ...state, done });
    }, true);

  const closeImport = (state: ImportState) => {
    setImporting(null);
    void passwords.importCancel(state.preview.token).catch(() => undefined);
  };

  const trash = (state: ImportState) =>
    run(async () => {
      const trashed = await passwords.trashImport(state.preview.token);
      setImporting({ ...state, trashed });
    });

  const changeOffer = (next: boolean) => {
    setOffer(next);
    void run(async () => {
      try {
        await passwords.setOfferToSave(next);
      } catch (err) {
        setOffer(!next);
        throw err;
      }
    });
  };

  const visible = (rows ?? []).filter((r) =>
    !query.trim() || matches(r, query.trim())
  );
  const pendingRow = pending && pending.kind !== "export"
    ? rows?.find((r) => r.id === pending.id)
    : undefined;

  return (
    <div class="passwords" data-testid="passwords">
      <label class="field field-check">
        <input
          type="checkbox"
          data-testid="setting-passwords-offer"
          checked={offer}
          onChange={(e) => changeOffer((e.target as HTMLInputElement).checked)}
        />
        <span class="field-label">Offer to save passwords</span>
      </label>
      <span class="field-hint">
        After you sign in to a site in a web tile, Qutty asks whether to save
        the password. Never in a private window. Saved passwords are filled only
        when you click the key in a field or pick an account, never on their
        own.
      </span>
      <span class="field-hint" data-testid="passwords-autofill">
        {autofillStatus(autofill)}
      </span>
      <div class="field">
        <span class="field-label">Saved passwords</span>
        <span class="password-tools">
          <input
            type="search"
            class="password-search"
            placeholder="Search"
            aria-label="Search saved passwords"
            data-testid="passwords-search"
            value={query}
            onInput={(e) => setQuery((e.target as HTMLInputElement).value)}
          />
          <button
            type="button"
            class="btn-quiet"
            data-testid="passwords-import"
            title="Import a CSV export from Chrome, Edge, Safari, Firefox, 1Password or Bitwarden"
            onClick={() => void startImport()}
          >
            Import…
          </button>
          <button
            type="button"
            class="btn-quiet"
            data-testid="passwords-export"
            disabled={!rows?.length}
            onClick={() => ask({ kind: "export" })}
          >
            Export…
          </button>
          <input
            type="file"
            ref={fileRef}
            data-testid="passwords-import-file"
            accept=".csv,text/csv"
            hidden
            onChange={(e) => {
              const input = e.target as HTMLInputElement;
              const file = input.files?.[0];
              if (file) void importFile(file);
              input.value = "";
            }}
          />
        </span>
        {importing && (
          <ImportPanel
            preview={importing.preview}
            done={importing.done}
            trashed={importing.trashed}
            onCommit={() => void commit(importing)}
            onCancel={() => closeImport(importing)}
            onTrash={() => void trash(importing)}
          />
        )}
        {pending && (
          <Confirmation
            pending={pending}
            row={pendingRow}
            onConfirm={confirm}
            onCancel={() => setPending(null)}
          />
        )}
        {visible.length
          ? (
            <ul class="password-list" aria-label="Saved passwords">
              {visible.map((r) => (
                <PasswordItem
                  key={r.id}
                  row={r}
                  shown={shown[r.id]}
                  editing={editing === r.id}
                  onAsk={(kind) => ask({ kind, id: r.id })}
                  onHide={() => setShown(({ [r.id]: _gone, ...rest }) => rest)}
                  onEdit={(on) => setEditing(on ? r.id : null)}
                  onSave={(change) =>
                    void run(async () => {
                      await passwords.update(r.id, change);
                      setEditing(null);
                      setShown(({ [r.id]: _gone, ...rest }) => rest);
                    }, true)}
                />
              ))}
            </ul>
          )
          : (
            <span class="field-hint" data-testid="passwords-empty">
              {rows === null
                ? "Reading…"
                : query.trim()
                ? "No match."
                : "None yet."}
            </span>
          )}
        {status && (
          <span class="field-hint" data-testid="passwords-status">
            {status}
          </span>
        )}
        {error && (
          <span class="form-field-error" data-testid="passwords-error">
            {error}
          </span>
        )}
        <span class="field-hint">
          The passwords themselves live in this computer's secure store (the
          macOS Keychain, the Windows credential vault, the Linux Secret
          Service); the list of sites and user names is kept beside Qutty's
          settings. Passwords used on more than one site are marked: the check
          runs on this computer only.
        </span>
      </div>
      <div class="field">
        <span class="field-label">Never save</span>
        {never.length
          ? (
            <ul class="password-list" aria-label="Sites never to save for">
              {never.map((origin) => (
                <li class="password" data-testid="password-never" key={origin}>
                  <span class="password-what">
                    <span class="password-site" title={origin}>{origin}</span>
                  </span>
                  <button
                    type="button"
                    class="btn-quiet"
                    data-testid="password-never-remove"
                    onClick={() =>
                      void run(() =>
                        passwords.removeNever(origin), true)}
                  >
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          )
          : <span class="field-hint">None.</span>}
        <span class="field-hint">
          Sites you answered "Never for this site" to. Removed, Qutty asks
          again.
        </span>
      </div>
    </div>
  );
}
