/**
 * The web API trap's report (diagnostics only; docs/web-trap.md): reads the runs' JSON (from
 * desktop/webtrap-selftest.ts and scripts/web-trap-chrome.ts) and prints Markdown tables, one
 * column per engine:
 *
 * - each run's verdict, final URL, user agent and notes;
 * - WebAuthn: the surface's WebAuthn rows and the page's own `credentials.get` / `create` calls;
 * - the APIs the page probed (CDP runs), with every engine's value for them, differences marked;
 * - every other surface row that differs between engines;
 * - requests that failed or answered an error, and the headers of the sign-in document request.
 *
 *   deno run --allow-read scripts/web-trap-report.ts runs/*.json > report.md
 *
 * @module
 */

import type { Probe, TrapRun } from "../lib/web/trap/record.ts";

type Row = Record<string, unknown>;

const runs: TrapRun[] = [];
for (const path of Deno.args) {
  try {
    runs.push(JSON.parse(await Deno.readTextFile(path)));
  } catch (e) {
    console.error(`skipped ${path}: ${(e as Error).message}`);
  }
}
const ORDER = [
  "wkwebview",
  "chrome-headful",
  "chrome-headless",
  "webview2",
  "webkitgtk",
];
/** A run's column: its engine and, for a web view, its popup mode. */
const label = (r: TrapRun) =>
  `${r.engine}${r.popups ? ` [${r.popups}]` : ""}${
    r.entry === "popup" ? " via popup" : ""
  }`;
const rank = (r: TrapRun) => {
  const i = ORDER.findIndex((e) => r.engine.startsWith(e));
  return (i < 0 ? ORDER.length : i) * 10 + (r.entry === "popup" ? 2 : 0) +
    (r.popups === "same-view" ? 1 : 0);
};
runs.sort((a, b) => rank(a) - rank(b));
const engines = runs.map(label);

/** One cell: a surface entry in short form. */
function cell(entry: unknown): string {
  if (entry === undefined) return "·";
  const e = entry as Row;
  let s: string;
  if (e.threw) s = `throws ${e.threw}`;
  else if (e.missing) s = "missing";
  else if (e === null || typeof e !== "object") s = String(e);
  else {
    s = typeof e.value === "string"
      ? e.value
      : String(JSON.stringify(e.value) ?? "undefined");
  }
  return s.replaceAll("|", "\\|").replaceAll("\n", " ").slice(0, 160);
}

/** The run's surface in the page's world where it has one, else the isolated world's. */
function surfaceOf(run: TrapRun): Record<string, unknown> {
  const s = run.surface as Row;
  if (s.pageWorld) return s.pageWorld as Row;
  const ev = (s.evaluate ?? {}) as Row;
  const main = (ev.main as Row | undefined)?.value as Row | undefined;
  return main ?? ev;
}

/** Which world the surface column comes from. */
function worldOf(run: TrapRun): string {
  const s = run.surface as Row;
  if (s.pageWorld) return "page (CDP)";
  const ev = (s.evaluate ?? {}) as Row;
  return (ev.main as Row | undefined)?.value
    ? "page (nonce'd script)"
    : `isolated (${cell(ev["main.injection"])})`;
}

const out: string[] = [];
const table = (head: string[], rows: string[][]) => {
  out.push(`| ${head.join(" | ")} |`);
  out.push(`| ${head.map(() => "---").join(" | ")} |`);
  for (const r of rows) out.push(`| ${r.join(" | ")} |`);
  out.push("");
};

out.push("## Runs", "");
table(["", ...engines], [
  ["mode", ...runs.map((r) => r.mode)],
  ["popups (allowPopups)", ...runs.map((r) => r.popups ?? "· (browser)")],
  ["entry", ...runs.map((r) => r.entry ?? "direct")],
  [
    "popup flow",
    ...runs.map((r) =>
      r.popupFlow
        ? JSON.stringify(r.popupFlow).replaceAll("|", "\\|").slice(0, 600)
        : "·"
    ),
  ],
  [
    "new-window events",
    ...runs.map((r) =>
      r.newWindows === undefined ? "·" : r.newWindows.join("; ") || "none"
    ),
  ],
  ["surface world", ...runs.map(worldOf)],
  ["verdict", ...runs.map((r) => `**${r.page?.verdict ?? "?"}**`)],
  ["signals", ...runs.map((r) => (r.page?.signals ?? []).join("; ") || "·")],
  ["final URL", ...runs.map((r) => `\`${r.page?.url ?? "?"}\``)],
  ["title", ...runs.map((r) => r.page?.title ?? "·")],
  ["headings", ...runs.map((r) => (r.page?.headings ?? []).join(" / ") || "·")],
  ["user agent", ...runs.map((r) => `\`${r.userAgent}\``)],
  [
    "engine's own user agent",
    ...runs.map((r) =>
      r.engineUserAgent === undefined
        ? "·"
        : r.engineUserAgent === r.userAgent
        ? "same"
        : `\`${r.engineUserAgent}\``
    ),
  ],
  [
    "probes / requests",
    ...runs.map((r) => `${r.probes.length} / ${r.requests.length}`),
  ],
  ["os", ...runs.map((r) => r.os)],
]);

const surfaces = runs.map(surfaceOf);
const keys = [...new Set(surfaces.flatMap((s) => Object.keys(s)))]
  .filter((k) => k !== "main" && k !== "world");
const differs = (k: string) =>
  new Set(surfaces.map((s) => cell(s[k]))).size > 1;

out.push("## WebAuthn", "");
const webauthn = keys.filter((k) =>
  /PublicKeyCredential|credentials|active|isSecureContext|hasFocus|publickey/i
    .test(k)
);
table(
  ["API", ...engines],
  webauthn.map((k) => [`\`${k}\``, ...surfaces.map((s) => cell(s[k]))]),
);
const calls = runs.flatMap((r) =>
  r.probes.filter((p) => /CredentialsContainer|PublicKeyCredential/.test(p.api))
    .map((p) => [label(r), p] as const)
);
if (calls.length) {
  out.push("What the page itself called:", "");
  table(
    [
      "engine",
      "API",
      "kind",
      "arguments",
      "result",
      "count",
      "frame",
      "caller",
    ],
    calls.map(([e, p]) => [
      e,
      `\`${p.api}\``,
      p.kind,
      `\`${JSON.stringify((p as Probe & { arg?: unknown }).arg ?? "")}\``,
      p.settled ?? p.threw ?? JSON.stringify(p.value ?? p.type),
      String(p.count),
      p.frame,
      p.caller ?? "·",
    ]),
  );
}

/** The surface key that answers a probe's API, if any. */
function surfaceKey(api: string): string | undefined {
  const [head, ...rest] = api.split(".");
  const tail = rest.join(".");
  const tries = [
    api,
    `${head.toLowerCase()}.${tail}`,
    head === "Navigator" ? `navigator.${tail}` : "",
    head === "Screen" ? `screen.${tail}` : "",
    head === "matchMedia" ? "" : `window.${tail}`,
  ];
  return tries.find((t) => t && keys.includes(t));
}

out.push("## What the page probed (CDP runs)", "");
const probed = new Map<string, Map<string, Probe>>();
/** The late trap's timeline entries (requests, view changes), shown in time order below. */
const timed = (p: Probe) => p.kind === "net" || p.kind === "view";
for (const r of runs) {
  for (const p of r.probes.filter((p) => !timed(p))) {
    const k = `${p.kind} ${p.api}${
      (p as Probe & { arg?: unknown }).arg !== undefined
        ? ` ${JSON.stringify((p as Probe & { arg?: unknown }).arg)}`
        : ""
    }`;
    if (!probed.has(k)) probed.set(k, new Map());
    const m = probed.get(k)!;
    const was = m.get(label(r));
    if (was) was.count += p.count;
    else m.set(label(r), { ...p });
  }
}
const probedRows = [...probed.entries()].sort(([a], [b]) => a.localeCompare(b))
  .map(([k, m]) => {
    const api = [...m.values()][0].api;
    const sk = surfaceKey(api);
    const values = surfaces.map((s) => sk ? cell(s[sk]) : "·");
    const mark = sk && differs(sk) ? "**differs**" : "";
    return [
      `\`${k.slice(0, 120).replaceAll("|", "\\|")}\``,
      ...runs.map((r) => {
        const p = m.get(label(r));
        if (!p) return r.mode === "cdp" ? "not probed" : "n/a";
        const v = p.threw
          ? `throws ${p.threw}`
          : p.missing
          ? "missing"
          : p.settled ?? JSON.stringify(p.value ?? p.type);
        return `${p.count}× ${String(v).replaceAll("|", "\\|").slice(0, 80)}`;
      }),
      ...values,
      mark,
    ];
  });
table(
  [
    "probe",
    ...engines.map((e) => `${e} (probe)`),
    ...engines.map((e) => `${e} (value)`),
    "",
  ],
  probedRows,
);

out.push("## Other surface differences", "");
const probedKeys = new Set(
  [...probed.values()].map((m) => surfaceKey([...m.values()][0].api)),
);
table(
  ["API", ...engines],
  keys.filter((k) => !webauthn.includes(k) && !probedKeys.has(k) && differs(k))
    .map((k) => [`\`${k}\``, ...surfaces.map((s) => cell(s[k]))]),
);

out.push("## Timeline (late trap: requests, view changes, WebAuthn calls)", "");
for (const r of runs) {
  const events = r.probes.filter((p) =>
    timed(p) || /CredentialsContainer|PublicKeyCredential\./.test(p.api)
  ).map((p) => ({
    p,
    t: Number((p as Probe & { arg?: { t?: number } }).arg?.t ?? 0),
  })).sort((a, b) => a.t - b.t);
  if (!events.some((e) => timed(e.p))) continue;
  const t0 = events.find((e) => e.t)?.t ?? 0;
  out.push(`### ${label(r)}`, "");
  table(
    ["+ms", "kind", "what", "status / value", "codes", ""],
    events.slice(0, 300).map(({ p, t }) => {
      const a = (p as Probe & { arg?: Record<string, unknown> }).arg ?? {};
      const status = p.kind === "view"
        ? String(p.value ?? "")
        : String(p.value ?? p.settled ?? p.threw ?? "");
      const codes = Array.isArray(a.codes) ? a.codes.join(" ") : "";
      const bad = (typeof p.value === "number" && p.value >= 400) ||
        /(^| )er,/.test(codes) ||
        /failed|rejected/.test(status);
      return [
        t ? String(t - t0) : "·",
        p.kind,
        `\`${p.api.slice(0, 140).replaceAll("|", "\\|")}\``,
        status.replaceAll("|", "\\|").slice(0, 160),
        codes,
        bad ? "**error**" : "",
      ];
    }),
  );
}

out.push("## Requests", "");
for (const r of runs) {
  out.push(`### ${label(r)}`, "");
  const errors = r.requests.filter((q) =>
    typeof q.status === "string" || (q.status ?? 0) >= 400
  );
  const docs = r.requests.filter((q) => q.type === "Document");
  if (!r.requests.length) {
    out.push(
      "No request log (snapshot mode). Headers to the local page:",
      "",
      "```json",
      JSON.stringify(r.localHeaders ?? {}, null, 2),
      "```",
      "",
    );
  } else {
    table(
      ["document request", "status", "redirected to"],
      docs.map((
        q,
      ) => [
        `\`${q.url}\``,
        String(q.status ?? "?"),
        q.redirectedTo ? `\`${q.redirectedTo}\`` : "·",
      ]),
    );
    if (errors.length) {
      table(
        ["failed / error request", "type", "status"],
        errors.slice(0, 40).map((
          q,
        ) => [`\`${q.url.slice(0, 200)}\``, q.type, String(q.status)]),
      );
    }
    const signin = docs.find((q) => q.url.includes("accounts.google.com"));
    if (signin) {
      out.push("Headers of the first sign-in document request:", "", "```json");
      out.push(JSON.stringify(signin.headers, null, 2), "```", "");
    }
  }
  if (r.notes.length) {
    out.push("Notes:", "", ...r.notes.map((n) => `- ${n.slice(0, 1500)}`), "");
  }
}
console.log(out.join("\n"));
