/**
 * A Coding tile's conversation as Markdown: one message (a row's Copy) or the whole of it (Copy
 * conversation as Markdown, Export conversation… to a `.md` file). Prompts are headed "You", the
 * agent's replies by its name and kept as the markdown they are; a tool call is one line (its
 * `Tool(arg)` and how it went), a command with its command line, a question with its answer;
 * notices and errors are short quoted lines. Thinking and turn footers are left out.
 *
 * Pure.
 *
 * @module
 */

import { type Row, toolSummary, toolTitle } from "./transcript.ts";
import { isPlanApproval, isQuestion, userQuestions } from "./interactive.ts";

/** What heads the export. */
export interface ExportMeta {
  /** The tile's name (`claude`). */
  title: string;
  /** The backend's label (`Claude Code`): the heading of its replies. */
  agent: string;
  cwd?: string;
  sessionId?: string;
  model?: string;
  /** When it was exported (epoch ms). */
  at: number;
}

/** A fence longer than any run of backticks in `s` (so a code block can hold it). */
function fence(s: string): string {
  let n = 3;
  for (const m of s.matchAll(/`{3,}/g)) n = Math.max(n, m[0].length + 1);
  return "`".repeat(n);
}

/** `s` as a quoted block (`> ` on each line). */
function quote(s: string): string {
  return s.split("\n").map((l) => (l ? `> ${l}` : ">")).join("\n");
}

/** What a row's Copy copies: a prompt's or reply's text as it is; other rows as exported. */
export function rowText(row: Row, cwd?: string): string {
  switch (row.type) {
    case "user":
    case "text":
    case "thinking":
    case "plan":
      return row.text;
    default:
      return rowMarkdown(row, "", cwd) ?? "";
  }
}

/**
 * One row as Markdown (`undefined`: left out). `agent` heads a reply; a reply right after
 * another of the agent's goes on under the same heading (`continued`).
 */
function rowMarkdown(
  row: Row,
  agent: string,
  cwd?: string,
  continued = false,
): string | undefined {
  switch (row.type) {
    case "user": {
      const files = row.attachments?.length
        ? `\n\n_Attached: ${row.attachments.map((a) => a.name).join(", ")}_`
        : "";
      return `## You\n\n${row.text}${files}`;
    }
    case "text":
      if (!row.text.trim()) return undefined;
      return continued ? row.text : `## ${agent}\n\n${row.text}`;
    case "thinking":
    case "footer":
      return undefined;
    case "plan":
      return `**Plan**\n\n${row.text}`;
    case "tool": {
      const t = toolTitle(row.name, row.input, cwd);
      const head = `- \`${t.arg ? `${t.name}(${t.arg})` : t.name}\` — ${
        toolSummary(row)
      }`;
      const cmd = row.name === "Bash" && typeof row.input?.command === "string"
        ? row.input.command
        : "";
      if (!cmd || !cmd.includes("\n")) return head;
      const f = fence(cmd);
      return `${head}\n\n${f}sh\n${cmd}\n${f}`;
    }
    case "permission": {
      if (isQuestion(row.toolName, row.input)) {
        return userQuestions(row.input).map((q) => {
          const a = row.answers?.[q.id];
          return `**Q:** ${q.question}\n\n**A:** ${
            a?.length ? a.join(", ") : row.decision ? "(dismissed)" : "(open)"
          }`;
        }).join("\n\n");
      }
      if (isPlanApproval(row.toolName)) {
        const plan = typeof row.input.plan === "string" ? row.input.plan : "";
        const how = row.decision === "deny"
          ? "kept planning"
          : row.decision
          ? "approved"
          : "open";
        return `**Plan** (${how})${plan ? `\n\n${plan}` : ""}`;
      }
      const t = toolTitle(row.toolName, row.input, cwd);
      const what = t.arg ? `${t.name}(${t.arg})` : t.name;
      const how = row.decision === "deny"
        ? "denied"
        : row.decision === "always"
        ? "allowed always"
        : row.decision === "allow"
        ? "allowed"
        : "not answered";
      return `- Asked to run \`${what}\`: ${how}`;
    }
    case "notice":
      return quote(`_${row.text}_`);
    case "error":
      return quote(
        `**Error:** ${row.text}${row.detail ? `\n${row.detail}` : ""}`,
      );
  }
}

/** The local date and time, `2026-12-04 08:30`. */
function stamp(at: number): string {
  const d = new Date(at);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${
    p(d.getHours())
  }:${p(d.getMinutes())}`;
}

/** The whole conversation as a Markdown document. */
export function transcriptMarkdown(
  rows: readonly Row[],
  meta: ExportMeta,
): string {
  const facts = [
    meta.agent,
    ...(meta.model ? [meta.model] : []),
    ...(meta.cwd ? [`\`${meta.cwd}\``] : []),
    ...(meta.sessionId ? [`session \`${meta.sessionId}\``] : []),
    `exported ${stamp(meta.at)}`,
  ];
  const parts = [`# ${meta.title}`, `_${facts.join(" · ")}_`];
  let lastText = false;
  for (const r of rows) {
    const md = rowMarkdown(r, meta.agent, meta.cwd, lastText);
    if (r.type === "text") lastText = md !== undefined || lastText;
    else if (r.type !== "thinking" && r.type !== "footer") lastText = false;
    if (md !== undefined) parts.push(md);
  }
  return `${parts.join("\n\n")}\n`;
}

/** The export's file name: the tile's name and the date (`claude-2026-12-04.md`). */
export function exportFileName(title: string, at: number): string {
  const name = title.replace(/[^\w.-]+/g, "-").replace(/^-+|-+$/g, "") ||
    "conversation";
  return `${name}-${stamp(at).slice(0, 10)}.md`;
}
