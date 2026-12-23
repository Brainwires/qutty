// Command Palette (searchable action launcher covering tiles, terminal, view, browser, settings,
// and themes). Pure scoring and filtering; UI lives in app/command-palette.tsx.

export type PaletteCategory =
  | "File"
  | "Tiles"
  | "Terminal"
  | "View"
  | "Browser"
  | "Plugins"
  | "Settings"
  | "Theme";

/** One executable command in the Command Palette. */
export interface PaletteCommand {
  id: string;
  title: string;
  category: PaletteCategory;
  /** Extra search terms not shown in the title. */
  keywords?: string;
  /** Quiet right-aligned hint (shortcut, tile kind, current state). */
  hint?: string;
  run(): void;
}

/**
 * Score how well `query` matches `cmd` (`-1` when it does not match; higher is better).
 * Every whitespace-separated token in `query` must match either as a substring or as a fuzzy
 * subsequence in `title`, `category`, `keywords`, or `hint`.
 */
export function scorePaletteCommand(
  cmd: Pick<PaletteCommand, "title" | "category" | "keywords" | "hint">,
  rawQuery: string,
): number {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return 0;
  const title = cmd.title.toLowerCase();
  const full = `${cmd.title} ${cmd.category} ${cmd.keywords ?? ""} ${
    cmd.hint ?? ""
  }`.toLowerCase();

  const tokens = q.split(/\s+/).filter(Boolean);
  let score = 0;
  for (const tok of tokens) {
    const titleIdx = title.indexOf(tok);
    if (titleIdx === 0) {
      score += 120;
      continue;
    }
    if (titleIdx > 0) {
      const boundary = /[\s/\-:(]/.test(title[titleIdx - 1]);
      score += boundary ? 90 : 60;
      continue;
    }
    const fullIdx = full.indexOf(tok);
    if (fullIdx >= 0) {
      score += 35;
      continue;
    }
    // Fuzzy subsequence fallback against title + category.
    let ti = 0;
    let streak = 0;
    let maxStreak = 0;
    for (let i = 0; i < full.length && ti < tok.length; i++) {
      if (full[i] === tok[ti]) {
        ti++;
        streak++;
        if (streak > maxStreak) maxStreak = streak;
      } else {
        streak = 0;
      }
    }
    if (ti < tok.length) return -1;
    score += 10 + maxStreak * 2;
  }
  // Slight preference for shorter, more specific titles on ties.
  return score - Math.min(20, Math.floor(title.length / 8));
}

/** Filter and rank `commands` for `query` (preserving original order when `query` is empty). */
export function filterPaletteCommands<T extends PaletteCommand>(
  commands: readonly T[],
  query: string,
  limit = 60,
): T[] {
  const q = query.trim();
  if (!q) return commands.slice(0, limit);
  const scored: { cmd: T; score: number; index: number }[] = [];
  for (let i = 0; i < commands.length; i++) {
    const s = scorePaletteCommand(commands[i], q);
    if (s >= 0) scored.push({ cmd: commands[i], score: s, index: i });
  }
  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  return scored.slice(0, limit).map((x) => x.cmd);
}
