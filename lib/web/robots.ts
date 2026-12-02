/**
 * robots.txt (RFC 9309) for the companion's `web_crawl` (lib/hub/fetch-tools.ts): the rules of
 * the group for our user agent (`Qutty`, else `*`), matched longest-first with `*` and `$`
 * patterns (an Allow wins a tie), and the group's `Crawl-delay`.
 *
 * Client-safe and pure.
 *
 * @module
 */

/** One origin's rules for us. */
export interface RobotsRules {
  rules: { allow: boolean; pattern: string }[];
  /** Seconds between requests, when the group asks for it. */
  crawlDelay?: number;
}

/** Everything allowed (no robots.txt, or a 4xx for it). */
export const ALLOW_ALL: RobotsRules = { rules: [] };
/** Nothing allowed (robots.txt could not be read: a 5xx, or no answer). */
export const DISALLOW_ALL: RobotsRules = {
  rules: [{ allow: false, pattern: "/" }],
};

/** The rules of `text` for user agent `agent` (its product token, `Qutty`). */
export function parseRobots(text: string, agent: string): RobotsRules {
  const me = agent.toLowerCase();
  interface Group {
    agents: string[];
    rules: RobotsRules["rules"];
    delay?: number;
  }
  const groups: Group[] = [];
  let current: Group | undefined;
  let lastWasAgent = false;
  for (const raw of text.split(/\r\n|\r|\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const value = m[2].trim();
    if (key === "user-agent") {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (!current) continue;
    if (key === "allow" || key === "disallow") {
      // An empty Disallow allows everything: no rule.
      if (value) current.rules.push({ allow: key === "allow", pattern: value });
    } else if (key === "crawl-delay") {
      const n = Number(value);
      if (Number.isFinite(n) && n >= 0) current.delay = n;
    }
  }
  const mine = groups.filter((g) =>
    g.agents.some((a) => a !== "*" && me.includes(a))
  );
  const chosen = mine.length > 0
    ? mine
    : groups.filter((g) => g.agents.includes("*"));
  const rules = chosen.flatMap((g) => g.rules);
  const delays = chosen.map((g) => g.delay).filter((d): d is number =>
    d !== undefined
  );
  return delays.length > 0
    ? { rules, crawlDelay: Math.max(...delays) }
    : { rules };
}

/** Whether `pattern` (with `*` and a final `$`) matches the start of `path`. */
function patternMatches(pattern: string, path: string): boolean {
  const anchored = pattern.endsWith("$");
  const body = anchored ? pattern.slice(0, -1) : pattern;
  const re = new RegExp(
    "^" + body.split("*").map((p) => p.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
      .join(".*") +
      (anchored ? "$" : ""),
  );
  return re.test(path);
}

/** Whether `rules` let us fetch `url` (its path and query). */
export function robotsAllow(rules: RobotsRules, url: string): boolean {
  let path: string;
  try {
    const u = new URL(url);
    path = (u.pathname || "/") + u.search;
  } catch {
    return false;
  }
  if (path === "/robots.txt") return true;
  let best: { allow: boolean; len: number } | undefined;
  for (const r of rules.rules) {
    if (!patternMatches(r.pattern, path)) continue;
    const len = r.pattern.length;
    if (!best || len > best.len || (len === best.len && r.allow)) {
      best = { allow: r.allow, len };
    }
  }
  return best ? best.allow : true;
}
