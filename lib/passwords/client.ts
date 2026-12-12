/**
 * What the page (Settings → Passwords & passkeys) may do with Qutty's saved passwords: list them,
 * reveal or copy one after a confirmation, edit, delete, import a CSV, export one, and keep the
 * "Never save" list and the "Offer to save passwords" switch. Autofill is not here: that is the
 * backend's, for a web tile's form the engine reported (desktop/passwords.ts).
 *
 * On the desktop the confirmations (reveal, copy, export) are the OS's own message box, asked by
 * the backend, so no page script can answer them; the import file is read by the backend too, so
 * its passwords never pass through the page. The demo backend (`denext dev` in a browser, the e2e
 * tests) runs the same store in memory, with made-up passwords, and the page asks its
 * confirmations itself.
 *
 * Client-safe.
 *
 * @module
 */

import {
  type CsvFormat,
  CsvImportError,
  FORMAT_NAMES,
  parseImport,
  type SkippedRow,
} from "./csv.ts";
import { reusedPasswords } from "./reuse.ts";
import {
  type ImportCounts,
  memoryPasswordIo,
  memoryVault,
  type PasswordChange,
  type PasswordEntry,
  PasswordStore,
} from "./store.ts";

/** A saved password as Settings lists it: no value, and how many other sites share it. */
export interface PasswordRow extends PasswordEntry {
  /** How many other sites have the same password (0: none). */
  reused: number;
}

/** A CSV file read for import, before anything is saved. */
export interface ImportPreview {
  /** Names this preview for `importCommit` / `importCancel` / `trashImport`. */
  token: string;
  /** The file's name (no folder). */
  fileName: string;
  format: CsvFormat;
  formatName: string;
  /** Passwords read from the file. */
  rows: number;
  /** Of those: new, changing a saved one, or already saved (or repeated in the file). */
  counts: ImportCounts;
  /** Rows that could not be read (line and reason, no values), the first 50. */
  skipped: SkippedRow[];
  skippedCount: number;
}

/** What one reveal or copy is for (the confirmation says which). */
export type RevealPurpose = "reveal" | "copy";

/** The page's side of the `passwords` extension. */
export interface PasswordsClient {
  /**
   * Whether the backend asks reveal, copy and export in the OS's own message box. `false` (the
   * demo): the page asks first.
   */
  readonly confirmsNatively: boolean;
  /** Every saved password, by site. */
  list(): Promise<PasswordRow[]>;
  /** A password's value after the user confirmed; `null` when they did not. */
  reveal(id: string, purpose: RevealPurpose): Promise<string | null>;
  update(id: string, change: PasswordChange): Promise<void>;
  delete(id: string): Promise<void>;
  /**
   * The desktop's import: the OS open panel, then the backend reads the file. `null` when the
   * panel was cancelled. Absent in the demo, where the page reads a chosen file ({@linkcode importText}).
   */
  importPick?(): Promise<ImportPreview | null>;
  /** The demo's import: a file's text, read by the page. */
  importText?(fileName: string, text: string): Promise<ImportPreview>;
  /** Save what the preview counted. */
  importCommit(token: string): Promise<ImportCounts>;
  /** Forget a preview without saving. */
  importCancel(token: string): Promise<void>;
  /** Move the imported file (plain text) to the OS trash; `false` when it could not be. */
  trashImport(token: string): Promise<boolean>;
  /**
   * Export every password as a CSV file after the user confirmed (the OS save panel on the
   * desktop): the saved file's name, or `null` when they did not confirm or cancelled the panel.
   */
  exportCsv(): Promise<string | null>;
  neverSites(): Promise<string[]>;
  removeNever(origin: string): Promise<void>;
  offerToSave(): Promise<boolean>;
  setOfferToSave(offer: boolean): Promise<void>;
  /**
   * This window's browser profile: Settings shows and edits its passwords, and the window's web
   * tiles' forms are answered with them.
   */
  windowProfile(profile: string): Promise<void>;
  /** Where autofill in web tiles works here (Settings → Passwords & passkeys shows it). */
  autofill(): Promise<AutofillSupport>;
}

/** Where Denext's autofill hook works (desktop/passwords.ts `AutofillCapabilities`). */
export interface AutofillSupport {
  isolatedWorld: boolean;
  mainWorld: boolean;
  sameOriginFrames: boolean;
  crossOriginFrames: boolean;
}

/** What Settings says of autofill in web tiles. */
export function autofillStatus(caps: AutofillSupport | null): string {
  if (!caps || !caps.isolatedWorld) {
    return "Filling and saving in web tiles need the runtime's autofill hook: macOS and Linux " +
      "with a runtime update; Windows comes later.";
  }
  const frames = caps.crossOriginFrames
    ? "in the page and its frames (each by its own site)"
    : caps.sameOriginFrames
    ? "in the page and its same-site frames"
    : "in the page";
  return `Web tiles offer your passwords ${frames}: click the key in a field to fill one.`;
}

/** Each entry with its reuse count, from the entries and their values. */
export function withReuse(
  all: readonly { entry: PasswordEntry; password: string }[],
): PasswordRow[] {
  const reused = reusedPasswords(
    all.map((a) => ({
      id: a.entry.id,
      signonRealm: a.entry.signonRealm,
      password: a.password,
    })),
  );
  return all.map((a) => ({ ...a.entry, reused: reused.get(a.entry.id) ?? 0 }));
}

/** The file name an export proposes. */
export const EXPORT_NAME = "Qutty Passwords.csv";

/** How many skipped rows a preview lists. */
const SHOWN_SKIPPED = 50;

/** A file read for import, kept by its token until it is committed or cancelled. */
export interface PendingImport {
  fileName: string;
  items: {
    origin: string;
    username: string;
    password: string;
    note?: string;
  }[];
}

/** Read `text` and count what importing it would do. Throws a message the page can show. */
export async function previewImport(
  store: PasswordStore,
  token: string,
  fileName: string,
  text: string,
): Promise<{ preview: ImportPreview; pending: PendingImport }> {
  let parsed;
  try {
    parsed = parseImport(text);
  } catch (err) {
    // The message names no value of the file.
    throw new Error(
      err instanceof CsvImportError
        ? err.message
        : "the file could not be read",
    );
  }
  const items = parsed.rows.map(({ line: _line, ...item }) => item);
  return {
    preview: {
      token,
      fileName,
      format: parsed.format,
      formatName: FORMAT_NAMES[parsed.format],
      rows: items.length,
      counts: await store.planImport(items),
      skipped: parsed.skipped.slice(0, SHOWN_SKIPPED),
      skippedCount: parsed.skipped.length,
    },
    pending: { fileName, items },
  };
}

/**
 * The demo backend's passwords: Qutty's store in memory, with three made-up ones (two sharing a
 * password, so the reuse warning shows).
 */
export function createDemoPasswords(now: number = Date.now()): PasswordsClient {
  const store = new PasswordStore({
    vault: memoryVault(),
    io: memoryPasswordIo(),
    now: () => now,
  });
  const seeded = (async () => {
    await store.add({
      origin: "https://example.com",
      username: "ada@example.com",
      password: "demo-Shared-Pass-1",
    });
    await store.add({
      origin: "https://git.example.org",
      username: "ada",
      password: "demo-Shared-Pass-1",
      note: "Work account",
    });
    await store.add({
      origin: "https://accounts.example.net",
      username: "ada.lovelace",
      password: "demo-Unique-Pass-2",
    });
    await store.addNever("https://never.example.com");
  })();
  const ready = <T>(run: () => Promise<T>) => seeded.then(run);
  const pending = new Map<string, PendingImport>();
  let next = 1;
  return {
    confirmsNatively: false,
    list: () => ready(async () => withReuse(await store.withValues())),
    reveal: (id) => ready(() => store.reveal(id)),
    update: (id, change) =>
      ready(async () => void await store.update(id, change)),
    delete: (id) => ready(async () => void await store.delete(id)),
    importText: (fileName, text) =>
      ready(async () => {
        const token = `demo-import-${next++}`;
        const read = await previewImport(store, token, fileName, text);
        pending.set(token, read.pending);
        return read.preview;
      }),
    importCommit: (token) =>
      ready(async () => {
        const p = pending.get(token);
        if (!p) throw new Error("the import is no longer open");
        pending.delete(token);
        return await store.import(p.items);
      }),
    importCancel(token) {
      pending.delete(token);
      return Promise.resolve();
    },
    trashImport: () => Promise.resolve(true),
    exportCsv: () => Promise.resolve(EXPORT_NAME),
    neverSites: () => ready(() => store.neverSites()),
    removeNever: (origin) => ready(() => store.removeNever(origin)),
    offerToSave: () => ready(() => store.offerToSave()),
    setOfferToSave: (offer) => ready(() => store.setOfferToSave(offer)),
    // The demo has one set of passwords and no web tile autofill.
    windowProfile: () => Promise.resolve(),
    autofill: () =>
      Promise.resolve({
        isolatedWorld: false,
        mainWorld: false,
        sameOriginFrames: false,
        crossOriginFrames: false,
      }),
  };
}
