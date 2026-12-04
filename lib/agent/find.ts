/**
 * A Coding tile's Find bar, without a DOM: which rows match what is typed (case-insensitive,
 * over what each row shows, its expanded detail too), in the order they are drawn, and what has
 * to open for a match to be seen: the group of reads it is in, the subagents it is nested under,
 * and the row itself when the match is in its collapsed part (a tool's detail, a thinking
 * block). The view highlights the matches inside the rows it draws and steps through these.
 *
 * Pure.
 *
 * @module
 */

import {
  diffLines,
  type DisplayItem,
  footerText,
  type Row,
  toolSummary,
  toolTitle,
} from "./transcript.ts";
import { planText, userQuestions } from "./interactive.ts";

/** One matching row. */
export interface FindMatch {
  /** The row's id. */
  rowId: string;
  /** The top-level display item it is in (the transcript's windowing scrolls to it). */
  item: number;
  /** How many times the text occurs in it. */
  count: number;
}

/** The matches, and the ids of what must be open to see them (groups, subagents, rows). */
export interface FindResult {
  matches: FindMatch[];
  /** The occurrences, all rows together. */
  total: number;
  expand: Set<string>;
}

/** The most of a row's text searched (a huge output's tail is left out). */
const MAX_ROW_TEXT = 200_000;

/** What a row shows, its head and, separately, what it shows only once expanded. */
function rowSearchText(
  row: Row,
  cwd?: string,
): { shown: string; hidden: string } {
  switch (row.type) {
    case "user":
      return {
        shown: [row.text, ...(row.attachments ?? []).map((a) => a.name)].join(
          "\n",
        ),
        hidden: "",
      };
    case "text":
    case "plan":
      return { shown: row.text, hidden: "" };
    case "thinking":
      return { shown: "Thinking", hidden: row.text };
    case "tool": {
      const t = toolTitle(row.name, row.input, cwd);
      const d = row.detail;
      const hidden: string[] = [];
      const input = row.input ?? {};
      for (const k of ["command", "content", "old_string", "new_string"]) {
        if (typeof input[k] === "string") hidden.push(input[k] as string);
      }
      if (d?.patch) {
        hidden.push(diffLines(d.patch).map((l) => l.text).join("\n"));
      }
      if (d?.stdout) hidden.push(d.stdout);
      if (d?.stderr) hidden.push(d.stderr);
      if (row.result) hidden.push(row.result);
      return {
        shown: `${t.name} ${t.arg}\n${toolSummary(row)}`,
        // A command's output is often its result too: counted once.
        hidden: [...new Set(hidden)].join("\n"),
      };
    }
    case "permission": {
      const t = toolTitle(row.toolName, row.input, cwd);
      const qs = userQuestions(row.input).map((q) =>
        [q.question, ...q.options.map((o) => o.label)].join("\n")
      );
      const preview = typeof row.input.preview === "string"
        ? row.input.preview
        : typeof row.input.command === "string"
        ? row.input.command
        : "";
      return {
        shown: [t.name, t.arg, preview, planText(row.input), ...qs].join("\n"),
        hidden: "",
      };
    }
    case "error":
      return { shown: `${row.text}\n${row.detail ?? ""}`, hidden: "" };
    case "notice":
      return { shown: row.text, hidden: "" };
    case "footer":
      return { shown: footerText(row), hidden: "" };
  }
}

/** How many times `q` (lowercase) occurs in `s`. */
export function countIn(s: string, q: string): number {
  if (!q) return 0;
  const hay = s.length > MAX_ROW_TEXT ? s.slice(0, MAX_ROW_TEXT) : s;
  const low = hay.toLowerCase();
  let n = 0;
  for (let i = low.indexOf(q); i >= 0; i = low.indexOf(q, i + q.length)) n++;
  return n;
}

/** The rows matching `query` among the display items, in drawing order. */
export function findMatches(
  items: readonly DisplayItem[],
  query: string,
  cwd?: string,
): FindResult {
  const q = query.trim().toLowerCase();
  const matches: FindMatch[] = [];
  const expand = new Set<string>();
  let total = 0;
  if (!q) return { matches, total, expand };
  const visit = (row: Row, item: number, open: readonly string[]) => {
    const text = rowSearchText(row, cwd);
    const shown = countIn(text.shown, q);
    const hidden = countIn(text.hidden, q);
    if (shown + hidden === 0) return;
    matches.push({ rowId: row.id, item, count: shown + hidden });
    total += shown + hidden;
    for (const id of open) expand.add(id);
    if (hidden > 0) expand.add(row.id);
  };
  const walk = (
    list: readonly DisplayItem[],
    top: number | undefined,
    open: readonly string[],
  ) => {
    list.forEach((it, i) => {
      const item = top ?? i;
      if (it.kind === "group") {
        for (const r of it.rows) visit(r, item, [...open, it.id]);
        return;
      }
      visit(it.row, item, open);
      if (it.permission) visit(it.permission, item, open);
      if (it.children) walk(it.children, item, [...open, it.row.id]);
    });
  };
  walk(items, undefined, []);
  return { matches, total, expand };
}

/** The next match's index from `current`, forward (`1`) or back (`-1`), wrapping round. */
export function stepMatch(current: number, count: number, dir: 1 | -1): number {
  if (count === 0) return -1;
  if (current < 0) return dir === 1 ? 0 : count - 1;
  return (current + dir + count) % count;
}
