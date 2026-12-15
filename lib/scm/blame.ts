/**
 * Pure parsers and helpers for Git inline blame (`git blame --line-porcelain`),
 * editor Git gutter markers (`add` / `modify` / `delete` per 1-based line),
 * and Forge PR metadata (parsed from `gh pr list --json`).
 *
 * Client-safe and pure.
 *
 * @module
 */

import type { DiffFile } from "./types.ts";

/** Blame attribution for one 1-based line in a tracked file. */
export interface BlameLine {
  line: number;
  oid: string;
  author: string;
  authorTime: number;
  summary: string;
  uncommitted: boolean;
}

/** Git gutter marker for one 1-based line in the editor. */
export type GutterMark = "add" | "modify" | "delete";

/** One pull request returned by a Forge CLI (`gh pr list`). */
export interface ForgePr {
  number: number;
  title: string;
  state: string;
  url: string;
  headRefName: string;
  baseRefName: string;
  author: string;
  isDraft: boolean;
  checks?: "pass" | "fail" | "pending" | "none";
}

const ZERO_OID = /^0{40}$/;

/**
 * Parse `git blame --line-porcelain` output into per-line blame records.
 * Handles both first-seen commits (full headers) and repeated commits (short headers).
 */
export function parsePorcelainBlame(stdout: string): BlameLine[] {
  if (!stdout) return [];
  const lines = stdout.split(/\r?\n/);
  const out: BlameLine[] = [];
  const metaCache = new Map<
    string,
    { author: string; authorTime: number; summary: string }
  >();

  let curOid = "";
  let curLine = 0;
  let curAuthor = "";
  let curTime = 0;
  let curSummary = "";

  for (const raw of lines) {
    if (!raw && !curOid) continue;
    // Content line (`\t...`) closes the current record.
    if (raw.startsWith("\t")) {
      if (curOid && curLine > 0) {
        const cached = metaCache.get(curOid);
        const author = curAuthor || cached?.author || "Unknown";
        const authorTime = curTime || cached?.authorTime || 0;
        const summary = curSummary || cached?.summary || "";
        metaCache.set(curOid, { author, authorTime, summary });
        const uncommitted = ZERO_OID.test(curOid);
        out.push({
          line: curLine,
          oid: curOid,
          author: uncommitted ? "Not Committed Yet" : author,
          authorTime,
          summary: uncommitted ? "Uncommitted changes" : summary,
          uncommitted,
        });
      }
      curOid = "";
      curLine = 0;
      curAuthor = "";
      curTime = 0;
      curSummary = "";
      continue;
    }

    // Header line: `<40-hex-oid> <orig-line> <final-line> [<num-lines>]`
    if (!curOid) {
      const m = /^([0-9a-f]{40})\s+\d+\s+(\d+)/.exec(raw);
      if (m) {
        curOid = m[1];
        curLine = Number(m[2]);
      }
      continue;
    }

    if (raw.startsWith("author ")) {
      curAuthor = raw.slice("author ".length).trim();
    } else if (raw.startsWith("author-time ")) {
      curTime = Number(raw.slice("author-time ".length).trim()) || 0;
    } else if (raw.startsWith("summary ")) {
      curSummary = raw.slice("summary ".length).trim();
    }
  }
  return out;
}

/**
 * Project a parsed unified `DiffFile` into a map of 1-based new-file line numbers to
 * editor gutter marks (`add`, `modify`, `delete`).
 */
export function gutterMarksFromDiff(
  diff: DiffFile | null,
): Record<number, GutterMark> {
  const marks: Record<number, GutterMark> = {};
  if (!diff || diff.binary) return marks;
  for (const hunk of diff.hunks) {
    let newNo = hunk.newStart;
    const raw = hunk.lines;
    let i = 0;
    while (i < raw.length) {
      const ch = raw[i][0];
      if (ch === " ") {
        newNo++;
        i++;
        continue;
      }
      if (ch === "\\") {
        i++;
        continue;
      }
      let dels = 0;
      let adds = 0;
      while (i < raw.length && raw[i][0] === "-") {
        dels++;
        i++;
      }
      const addStart = newNo;
      while (i < raw.length && raw[i][0] === "+") {
        adds++;
        newNo++;
        i++;
      }
      if (adds > 0 && dels > 0) {
        const modCount = Math.min(adds, dels);
        for (let k = 0; k < modCount; k++) marks[addStart + k] = "modify";
        for (let k = modCount; k < adds; k++) marks[addStart + k] = "add";
      } else if (adds > 0) {
        for (let k = 0; k < adds; k++) marks[addStart + k] = "add";
      } else if (dels > 0) {
        marks[Math.max(1, addStart)] = "delete";
      }
    }
  }
  return marks;
}

/** Format a Unix timestamp (seconds) into a compact relative age (`2h ago`, `5d ago`). */
export function formatBlameAge(
  unixSec: number,
  nowSec = Math.floor(Date.now() / 1000),
): string {
  if (!unixSec || unixSec <= 0) return "";
  const diff = Math.max(0, nowSec - unixSec);
  if (diff < 60) return "just now";
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  if (diff < 86400 * 30) return `${Math.floor(diff / 86400)}d ago`;
  if (diff < 86400 * 365) return `${Math.floor(diff / (86400 * 30))}mo ago`;
  return `${Math.floor(diff / (86400 * 365))}y ago`;
}

/** Parse `gh pr list --json ...` stdout into sanitized `ForgePr[]`. */
export function parseGhPrList(json: string): ForgePr[] {
  if (!json.trim()) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  const out: ForgePr[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const r = item as Record<string, unknown>;
    const num = typeof r.number === "number" ? r.number : 0;
    const title = typeof r.title === "string" ? r.title : "";
    const url = typeof r.url === "string" ? r.url : "";
    if (!num || !title) continue;
    const authorObj = typeof r.author === "object" && r.author !== null
      ? r.author as Record<string, unknown>
      : {};
    const author = typeof authorObj.login === "string"
      ? authorObj.login
      : typeof r.author === "string"
      ? r.author
      : "";
    let checks: ForgePr["checks"] = "none";
    if (Array.isArray(r.statusCheckRollup) && r.statusCheckRollup.length > 0) {
      const states = r.statusCheckRollup.map((c) => {
        const obj = typeof c === "object" && c !== null
          ? c as Record<string, unknown>
          : {};
        return String(obj.conclusion ?? obj.state ?? obj.status ?? "")
          .toUpperCase();
      });
      if (
        states.some((s) =>
          s === "FAILURE" || s === "ERROR" || s === "TIMED_OUT"
        )
      ) {
        checks = "fail";
      } else if (
        states.some((s) =>
          s === "PENDING" || s === "IN_PROGRESS" || s === "QUEUED"
        )
      ) {
        checks = "pending";
      } else if (states.every((s) => s === "SUCCESS" || s === "SKIPPED")) {
        checks = "pass";
      }
    }
    out.push({
      number: num,
      title,
      state: typeof r.state === "string" ? r.state : "OPEN",
      url,
      headRefName: typeof r.headRefName === "string" ? r.headRefName : "",
      baseRefName: typeof r.baseRefName === "string" ? r.baseRefName : "",
      author,
      isDraft: r.isDraft === true,
      checks,
    });
  }
  return out;
}
