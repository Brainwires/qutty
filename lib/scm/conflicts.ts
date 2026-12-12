// Pure 3-way Git merge conflict marker parser & resolver for Qutty's Visual Studio-parity Source Control.
// Supports both standard 2-way (`<<<<<<<` / `=======` / `>>>>>>>`) and diff3 (`|||||||`) markers.

import type { ConflictSide } from "./types.ts";

/**
 * Resolve every Git conflict block in `text` by keeping `"ours"`, `"theirs"`, or `"both"`.
 * Returns `{ resolved, count }` where `count` is the number of conflict blocks resolved.
 */
export function resolveConflictText(
  text: string,
  side: ConflictSide,
): { resolved: string; count: number } {
  const lines = text.split("\n");
  const out: string[] = [];
  let i = 0;
  let count = 0;

  while (i < lines.length) {
    if (!lines[i].startsWith("<<<<<<<")) {
      out.push(lines[i]);
      i++;
      continue;
    }

    const startIdx = i;
    i++;
    const ours: string[] = [];
    const theirs: string[] = [];
    let section: "ours" | "base" | "theirs" = "ours";
    let closed = false;

    while (i < lines.length) {
      const line = lines[i];
      if (section === "ours" && line.startsWith("|||||||")) {
        section = "base";
        i++;
        continue;
      }
      if (
        (section === "ours" || section === "base") &&
        line.startsWith("=======")
      ) {
        section = "theirs";
        i++;
        continue;
      }
      if (section === "theirs" && line.startsWith(">>>>>>>")) {
        closed = true;
        i++;
        break;
      }
      if (section === "ours") ours.push(line);
      else if (section === "theirs") theirs.push(line);
      i++;
    }

    if (!closed) {
      // Malformed / unclosed conflict block: preserve original lines verbatim.
      for (let j = startIdx; j < i; j++) out.push(lines[j]);
      continue;
    }

    count++;
    if (side === "ours") {
      out.push(...ours);
    } else if (side === "theirs") {
      out.push(...theirs);
    } else {
      out.push(...ours, ...theirs);
    }
  }

  return { resolved: out.join("\n"), count };
}
