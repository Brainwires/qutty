/**
 * Password CSV files: the exports of other password managers in, Qutty's export out.
 *
 * Formats read, told apart by their header row (case and order do not matter):
 *
 * | Format    | Header                                                                    |
 * | --------- | ------------------------------------------------------------------------- |
 * | Chrome    | `name,url,username,password,note` (Edge's is the same; older: no `note`)   |
 * | Safari    | `Title,URL,Username,Password,Notes,OTPAuth`                               |
 * | Firefox   | `url,username,password,httpRealm,formActionOrigin,guid,timeCreated,...`  |
 * | 1Password | `Title,Url,Username,Password,OTPAuth,Favorite,Archived,Tags,Notes` (8), or `Title,Website,Username,Password,Notes` |
 * | Bitwarden | `folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp` |
 *
 * A row becomes an {@linkcode ImportRow} (an http(s) site, a user name, a password, maybe a note)
 * or is skipped with its line number and why ({@linkcode SkippedRow}): never with its values, so
 * a reason can be shown or logged without leaking a password.
 *
 * Pure and client-safe.
 *
 * @module
 */

import { siteOrigin } from "./match.ts";

/** A format this module reads. */
export type CsvFormat =
  | "chrome"
  | "safari"
  | "firefox"
  | "1password"
  | "bitwarden";

/** The formats' names as the import preview shows them. */
export const FORMAT_NAMES: Record<CsvFormat, string> = {
  chrome: "Chrome / Edge",
  safari: "Safari",
  firefox: "Firefox",
  "1password": "1Password",
  bitwarden: "Bitwarden",
};

/** One password read from a file. */
export interface ImportRow {
  /** The 1-based line the row starts on. */
  line: number;
  /** The origin it is saved for (lib/passwords/match.ts `siteOrigin`). */
  origin: string;
  username: string;
  password: string;
  note?: string;
}

/** Why a row was not read. Names no value of the row. */
export type SkipReason =
  | "columns"
  | "no-url"
  | "not-web"
  | "no-password"
  | "too-long"
  | "not-login";

/** A row that was not read. */
export interface SkippedRow {
  line: number;
  reason: SkipReason;
}

/** A file read. */
export interface ParsedImport {
  format: CsvFormat;
  rows: ImportRow[];
  skipped: SkippedRow[];
}

/** The longest values kept (longer ones skip the row: they are not a site's password). */
export const MAX_USERNAME = 1024;
export const MAX_PASSWORD = 4096;
export const MAX_NOTE = 4096;
/** The largest file read (characters). A password export is far smaller. */
const MAX_CSV = 16 * 1024 * 1024;

/** A file that could not be read at all (not CSV, no known header, too big). */
export class CsvImportError extends Error {
  override name = "CsvImportError";
}

/** One record of the file, with the line it starts on. */
interface CsvRecord {
  line: number;
  fields: string[];
}

/**
 * RFC 4180 records: commas, double quotes (`""` inside a quoted field), CRLF or LF, fields across
 * lines when quoted. A leading byte-order mark is dropped; blank lines are skipped. An unclosed
 * quote throws.
 */
export function parseCsv(text: string): CsvRecord[] {
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const out: CsvRecord[] = [];
  let fields: string[] = [];
  let field = "";
  let quoted = false;
  let line = 1;
  let start = 1;
  let i = 0;
  const endRecord = () => {
    fields.push(field);
    if (fields.length > 1 || fields[0] !== "") {
      out.push({ line: start, fields });
    }
    fields = [];
    field = "";
  };
  while (i < src.length) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') {
        field += '"';
        i += 2;
        continue;
      }
      if (c === '"') quoted = false;
      else {
        if (c === "\n") line++;
        field += c;
      }
      i++;
      continue;
    }
    if (c === '"' && field === "") quoted = true;
    else if (c === ",") {
      fields.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      endRecord();
      line++;
      start = line;
    } else field += c;
    i++;
  }
  if (quoted) throw new CsvImportError("the file ends inside a quoted field");
  if (field !== "" || fields.length) endRecord();
  return out;
}

/** The header's columns, lower case and trimmed. */
const normalize = (header: readonly string[]) =>
  header.map((h) => h.trim().toLowerCase());

/** Which format a header row is, or `null` for none of them. */
export function detectFormat(header: readonly string[]): CsvFormat | null {
  const h = new Set(normalize(header));
  const has = (...names: string[]) => names.every((n) => h.has(n));
  if (has("login_uri", "login_username", "login_password")) return "bitwarden";
  if (has("url", "username", "password", "httprealm")) return "firefox";
  if (!has("username", "password")) return null;
  if (has("title") && (has("archived") || has("favorite") || has("website"))) {
    return "1password";
  }
  if (has("title", "url")) return "safari";
  if (has("name", "url")) return "chrome";
  return null;
}

/** Each format's columns: where the site, user name, password and note are. */
interface Columns {
  url: string[];
  username: string;
  password: string;
  note?: string;
  /** Bitwarden: the item's type column, whose value must be `login`. */
  type?: string;
  /** Firefox: a value here is HTTP authentication, not a web form. */
  httpRealm?: string;
}

const COLUMNS: { [F in CsvFormat]: Columns } = {
  chrome: {
    url: ["url"],
    username: "username",
    password: "password",
    note: "note",
  },
  safari: {
    url: ["url"],
    username: "username",
    password: "password",
    note: "notes",
  },
  firefox: {
    url: ["url"],
    username: "username",
    password: "password",
    httpRealm: "httprealm",
  },
  "1password": {
    url: ["url", "website"],
    username: "username",
    password: "password",
    note: "notes",
  },
  bitwarden: {
    url: ["login_uri"],
    username: "login_username",
    password: "login_password",
    note: "notes",
    type: "type",
  },
};

/**
 * The first http(s) origin in a URL column. Bitwarden and 1Password may list several, separated
 * by commas or new lines; the first web one is the site.
 */
function firstOrigin(value: string): string | null {
  for (const part of value.split(/[,\n]/)) {
    const site = siteOrigin(part);
    if (site) return site.origin;
  }
  return null;
}

/** One record as a row of `format`, or why not. */
function readRecord(
  rec: CsvRecord,
  index: Map<string, number>,
  cols: Columns,
  width: number,
): ImportRow | SkippedRow {
  const skip = (reason: SkipReason): SkippedRow => ({ line: rec.line, reason });
  if (rec.fields.length !== width) return skip("columns");
  const get = (name: string | undefined) =>
    name === undefined || !index.has(name) ? "" : rec.fields[index.get(name)!];
  if (cols.type && get(cols.type).trim().toLowerCase() !== "login") {
    return skip("not-login");
  }
  if (cols.httpRealm && get(cols.httpRealm).trim() !== "") {
    return skip("not-web");
  }
  const url = cols.url.map(get).find((v) => v.trim() !== "") ?? "";
  if (!url.trim()) return skip("no-url");
  const origin = firstOrigin(url);
  if (!origin) return skip("not-web");
  const password = get(cols.password);
  if (!password) return skip("no-password");
  const username = get(cols.username);
  const note = get(cols.note);
  if (
    password.length > MAX_PASSWORD || username.length > MAX_USERNAME ||
    note.length > MAX_NOTE
  ) return skip("too-long");
  return {
    line: rec.line,
    origin,
    username,
    password,
    ...(note ? { note } : {}),
  };
}

/** A password manager's CSV export as rows. Throws {@linkcode CsvImportError} for an unknown file. */
export function parseImport(text: string): ParsedImport {
  if (text.length > MAX_CSV) throw new CsvImportError("the file is too large");
  const records = parseCsv(text);
  if (!records.length) throw new CsvImportError("the file is empty");
  const header = normalize(records[0].fields);
  const format = detectFormat(header);
  if (!format) {
    throw new CsvImportError(
      "the file is not a password export from Chrome, Edge, Safari, Firefox, 1Password or Bitwarden",
    );
  }
  const index = new Map<string, number>();
  header.forEach((name, i) => {
    if (!index.has(name)) index.set(name, i);
  });
  const rows: ImportRow[] = [];
  const skipped: SkippedRow[] = [];
  for (const rec of records.slice(1)) {
    const row = readRecord(rec, index, COLUMNS[format], header.length);
    if ("reason" in row) skipped.push(row);
    else rows.push(row);
  }
  return { format, rows, skipped };
}

/** A field as CSV writes it: quoted when it has a comma, a quote or a line break. */
function csvField(value: string): string {
  return /[",\r\n]/.test(value) || /^\s|\s$/.test(value)
    ? `"${value.replaceAll('"', '""')}"`
    : value;
}

/** One password as Qutty exports it. */
export interface ExportRow {
  origin: string;
  username: string;
  password: string;
  note?: string;
}

/**
 * Passwords as Chrome's CSV (`name,url,username,password,note`), which Chrome, Edge, Safari,
 * Firefox, 1Password and Bitwarden all import. CRLF line ends, as RFC 4180 has them.
 */
export function exportCsv(rows: readonly ExportRow[]): string {
  const lines = ["name,url,username,password,note"];
  for (const r of rows) {
    const name = siteOrigin(r.origin)?.host ?? r.origin;
    lines.push(
      [name, r.origin, r.username, r.password, r.note ?? ""].map(csvField).join(
        ",",
      ),
    );
  }
  return `${lines.join("\r\n")}\r\n`;
}
