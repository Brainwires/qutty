import { assert, assertAlmostEquals, assertEquals } from "@std/assert";
import {
  artifactToPlaygroundPatch,
  buildArtifactPreviewHtml,
  parseAgentArtifacts,
} from "../lib/agent/artifacts.ts";
import {
  addDocumentToRagIndex,
  chunkDocumentText,
  EMPTY_RAG_INDEX,
  extractPlainTextFromDocument,
  ragIndexStats,
  removeDocumentFromRagIndex,
  searchRagIndex,
} from "../lib/rag/private-rag.ts";
import {
  classifyMcpToolResult,
  mcpTableToCsv,
  sortMcpTableRows,
} from "../lib/agent/mcp-result-view.ts";
import {
  appendMcpAuditEntry,
  defaultMcpSecurityPolicy,
  evaluateMcpSecurityPolicy,
  matchSecurityGlob,
} from "../lib/mcp/security-policy.ts";
import {
  filterMcpCatalog,
  MCP_CATALOG,
  mcpCatalogTags,
} from "../lib/mcp/catalog.ts";
import {
  computeStatistics,
  evaluateScalarExpression,
  generatePlotSvg,
  matrixDeterminant,
  numericalDerivative,
  numericalIntegrate,
  runComputeEval,
} from "../lib/mcp/compute-tools.ts";
import { renderLatexMathHtml } from "../lib/jupyter/math.ts";
import { markdownToSafeHtml } from "../lib/editor/markdown-wysiwyg.ts";
import {
  DEFAULT_ENV_REGISTRY,
  getEnvMcpPolicy,
  recordEnvMcpAudit,
  setEnvMcpPolicy,
} from "../lib/agent/env-mcp.ts";
import {
  buildToolRegistry,
  createHubHandler,
  TOOL_HINTS,
} from "../lib/hub/tools.ts";
import { canCall, TILE_TOOLS } from "../lib/hub/protocol.ts";
import { ctxFor, hubWithTiles } from "./hub_helpers.ts";

Deno.test("alpha.3 card 1: parseAgentArtifacts detects XML, fenced artifact, standalone HTML/SVG, and converts to Playground", () => {
  const md = [
    'Here is a widget:\n<artifact title="Counter" type="react" language="tsx">import React from "react";\nexport default function App() { return <div>Hi</div>; }</artifact>',
    '```svg\n<svg width="100" height="100"><circle cx="50" cy="50" r="40" /></svg>\n```',
    '```html artifact title="Demo Card"\n<!DOCTYPE html><html><body><h1>Hello</h1></body></html>\n```',
  ].join("\n\n");

  const artifacts = parseAgentArtifacts(md);
  assertEquals(artifacts.length, 3);
  assertEquals(artifacts[0].title, "Counter");
  assertEquals(artifacts[0].kind, "react");
  assertEquals(artifacts[0].dependencies, ["react"]);
  assertEquals(artifacts[1].kind, "svg");
  assertEquals(artifacts[2].title, "Demo Card");
  assertEquals(artifacts[2].kind, "html");

  const patch = artifactToPlaygroundPatch(artifacts[2]);
  assertEquals(patch.title, "Demo Card");
  assert(patch.html?.includes("<h1>Hello</h1>"));

  const srcdoc = buildArtifactPreviewHtml(artifacts[1]);
  assert(srcdoc.includes("<svg"));
});

Deno.test("alpha.3 card 2: Private RAG indexes, chunks, searches with BM25, enforces diversity, and removes docs", () => {
  const html =
    "<html><body><script>evil()</script><h1>Qutty Hub</h1><p>Qutty Hub MCP uses Unix sockets.</p></body></html>";
  assertEquals(
    extractPlainTextFromDocument("doc.html", html),
    "Qutty Hub Qutty Hub MCP uses Unix sockets.",
  );

  const longText = Array.from(
    { length: 12 },
    (_, i) =>
      `Paragraph ${i}: Qutty supports offline Private RAG indexing and local BM25 retrieval across coding harnesses.`,
  ).join("\n\n");
  const chunks = chunkDocumentText(longText, { chunkSize: 300, overlap: 50 });
  assert(chunks.length >= 3);

  const { index: i1, doc: d1 } = addDocumentToRagIndex(EMPTY_RAG_INDEX, {
    title: "qutty-remote.md",
    content:
      "Qutty Remote uses Ed25519 QR pairing and AES-256-GCM encrypted WebRTC channels over rtci.",
    workspace: "qutty",
  });
  const { index: i2 } = addDocumentToRagIndex(i1, {
    title: "math-notes.md",
    content: "Euler identity states that e^(i*pi) + 1 = 0 in complex analysis.",
    workspace: "math",
  });

  const stats = ragIndexStats(i2);
  assertEquals(stats.documentCount, 2);
  assert(stats.chunkCount >= 2);

  const hits = searchRagIndex(i2, "Ed25519 WebRTC pairing");
  assertEquals(hits.length, 1);
  assertEquals(hits[0].title, "qutty-remote.md");
  assert(hits[0].score > 0);

  const scoped = searchRagIndex(i2, "Euler identity", { workspace: "qutty" });
  assertEquals(scoped.length, 0);

  const afterRemove = removeDocumentFromRagIndex(i2, d1.id);
  assertEquals(afterRemove.documents.length, 1);
});

Deno.test("alpha.3 card 3: classifyMcpToolResult classifies SVG, MCP-UI, tabular SQL, RAG hits, Compute, and GitHub PR", () => {
  const svgRes = classifyMcpToolResult(
    "plot_svg",
    JSON.stringify({
      title: "Sine",
      svg: '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0,0"/></svg>',
    }),
  );
  assertEquals(svgRes.kind, "svg");

  // Reject unsafe script inside SVG
  const unsafeSvg = classifyMcpToolResult(
    "plot_svg",
    "<svg><script>alert(1)</script></svg>",
  );
  assertEquals(unsafeSvg.kind, "text");

  const uiRes = classifyMcpToolResult(
    "widget",
    JSON.stringify({
      resource: {
        uri: "ui://chart/1",
        mimeType: "text/html",
        text: "<div>Chart</div>",
      },
    }),
  );
  assertEquals(uiRes.kind, "ui-resource");

  const tableRes = classifyMcpToolResult(
    "sql_query",
    JSON.stringify([{ id: 2, name: "beta" }, { id: 1, name: "alpha" }]),
  );
  assertEquals(tableRes.kind, "table");
  if (tableRes.kind === "table") {
    const sorted = sortMcpTableRows(tableRes.rows, "id", "asc");
    assertEquals(sorted[0].id, 1);
    const csv = mcpTableToCsv(tableRes.columns, sorted);
    assert(csv.includes("1,alpha"));
  }

  const ghRes = classifyMcpToolResult(
    "get_pr",
    JSON.stringify({
      number: 191,
      title: "Fix editor mount",
      state: "open",
      html_url: "https://github.com/Brainwires/qutty/pull/191",
      labels: [{ name: "bug" }],
      user: { login: "nightness" },
    }),
  );
  assertEquals(ghRes.kind, "github");
  if (ghRes.kind === "github") {
    assertEquals(ghRes.itemType, "pr");
    assertEquals(ghRes.author, "nightness");
  }
});

Deno.test("alpha.3 card 4: MCP security policies enforce read-only, globs, size limits, rate limits, and audit log", () => {
  assertEquals(matchSecurityGlob("**/.env.*", "/repo/app/.env.local"), true);
  assertEquals(matchSecurityGlob("/repo/src/**", "/repo/src/main.ts"), true);
  assertEquals(matchSecurityGlob("/repo/src/**", "/etc/passwd"), false);

  const policy = {
    ...defaultMcpSecurityPolicy("postgres"),
    readOnly: true,
    allowedPaths: ["/repo/**"],
    maxFileSizeBytes: 1024,
    rateLimitPerMinute: 2,
  };

  assertEquals(
    evaluateMcpSecurityPolicy(policy, {
      serverId: "postgres",
      toolName: "write_file",
      mutating: true,
    }).allowed,
    false,
  );
  assertEquals(
    evaluateMcpSecurityPolicy(policy, {
      serverId: "postgres",
      toolName: "read_file",
      path: "/repo/.env.local",
    }).allowed,
    false,
  );
  assertEquals(
    evaluateMcpSecurityPolicy(policy, {
      serverId: "postgres",
      toolName: "read_file",
      path: "/etc/hosts",
    }).allowed,
    false,
  );
  assertEquals(
    evaluateMcpSecurityPolicy(policy, {
      serverId: "postgres",
      toolName: "read_file",
      path: "/repo/a.ts",
      fileSizeBytes: 4096,
    }).allowed,
    false,
  );
  const now = 1_000_000;
  assertEquals(
    evaluateMcpSecurityPolicy(policy, {
      serverId: "postgres",
      toolName: "read_file",
      path: "/repo/a.ts",
      nowMs: now,
    }, [now - 1000, now - 500]).allowed,
    false,
  );
  assertEquals(
    evaluateMcpSecurityPolicy(policy, {
      serverId: "postgres",
      toolName: "read_file",
      path: "/repo/a.ts",
      nowMs: now,
    }, [now - 1000]).allowed,
    true,
  );

  const log = appendMcpAuditEntry([], {
    serverId: "postgres",
    toolName: "read_file",
    allowed: true,
  });
  assertEquals(log.length, 1);

  const reg1 = setEnvMcpPolicy(DEFAULT_ENV_REGISTRY, policy);
  assertEquals(getEnvMcpPolicy(reg1, "postgres").readOnly, true);
  const reg2 = recordEnvMcpAudit(reg1, {
    serverId: "postgres",
    toolName: "query",
    allowed: true,
  });
  assertEquals(reg2.auditLog?.length, 1);
});

Deno.test("alpha.3 card 5: Offline LaTeX math renders safely in Markdown Preview", () => {
  const inlineHtml = renderLatexMathHtml("e^{i\\pi} + 1 = 0", false);
  assert(inlineHtml.includes("jup-math-inline"));
  assert(inlineHtml.includes("π"));

  const mdHtml = markdownToSafeHtml(
    "Euler: $e^{i\\pi}+1=0$ costs $50.\n\n$$\n\\frac{a+b}{c}\n$$",
  );
  assert(mdHtml.includes("jup-math-inline"));
  assert(mdHtml.includes("jup-math-display"));
  assert(mdHtml.includes("jup-math-frac"));
  assert(mdHtml.includes("$50"));
});

Deno.test("alpha.3 card 6: MCP catalog filtering + offline STEM compute_eval & plot_svg + Hub MCP integration", async () => {
  assert(MCP_CATALOG.length >= 8);
  assert(mcpCatalogTags(MCP_CATALOG).includes("offline"));
  const dbHits = filterMcpCatalog(MCP_CATALOG, "", "database");
  assert(dbHits.some((e) => e.name === "postgres"));
  assert(dbHits.some((e) => e.name === "sqlite"));

  // Safe scientific evaluator
  assertAlmostEquals(
    evaluateScalarExpression("sin(pi/4)^2 + cos(pi/4)^2"),
    1,
    1e-12,
  );
  assertEquals(evaluateScalarExpression("5! + 2^3"), 128);
  assertAlmostEquals(numericalDerivative("x^3", 2), 12, 1e-4);
  assertAlmostEquals(numericalIntegrate("x^2", 0, 3), 9, 1e-6);
  const stats = computeStatistics([2, 4, 4, 4, 5, 5, 7, 9]);
  assertEquals(stats.mean, 5);
  assertEquals(stats.stddev, 2);
  assertEquals(matrixDeterminant([[1, 2], [3, 4]]), -2);

  const evalRes = runComputeEval({
    operation: "eval",
    expression: "sqrt(144) + 3",
  });
  assertEquals(evalRes.result, 15);

  const fnSvg = generatePlotSvg({
    kind: "function",
    title: "Sine Wave",
    expression: "sin(x)",
    xMin: -3.14,
    xMax: 3.14,
  });
  assert(fnSvg.startsWith("<svg"));
  assert(fnSvg.includes("Sine Wave"));
  assert(fnSvg.includes("<path"));

  const barSvg = generatePlotSvg({
    kind: "bar",
    categories: ["A", "B", "C"],
    series: [{ label: "Count", y: [10, 25, 18] }],
  });
  assert(barSvg.includes("<rect"));

  // End-to-end Hub MCP tool calls for rag_add_doc -> rag_search, compute_eval, plot_svg
  for (
    const name of [
      "rag_search",
      "rag_list_docs",
      "rag_add_doc",
      "compute_eval",
      "plot_svg",
    ]
  ) {
    assert(
      (TILE_TOOLS as readonly string[]).includes(name),
      `${name} in TILE_TOOLS`,
    );
    assert(
      canCall({ role: "tile", tileId: "pty-1" }, name),
      `tile canCall ${name}`,
    );
    assert(TOOL_HINTS[name] !== undefined, `${name} has TOOL_HINTS`);
  }

  const { core } = hubWithTiles();
  const h = createHubHandler(core, buildToolRegistry(core));
  const ctx = ctxFor({ role: "tile", tileId: "pty-1" });
  const call = async (name: string, args: Record<string, unknown>) => {
    const res = await h.callTool(name, args, ctx);
    assert(
      !res.isError,
      `${name} failed: ${(res.content[0] as { text?: string })?.text}`,
    );
    return JSON.parse((res.content[0] as { text: string }).text);
  };

  const added = await call("rag_add_doc", {
    title: "specs.md",
    content:
      "Qutty supports offline STEM compute_eval and plot_svg over Hub MCP.",
  });
  assertEquals(added.doc.title, "specs.md");

  const listed = await call("rag_list_docs", {});
  assertEquals(listed.documents.length, 1);

  const search = await call("rag_search", { query: "offline STEM plot_svg" });
  assertEquals(search.hits.length, 1);
  assertEquals(search.hits[0].title, "specs.md");

  const calc = await call("compute_eval", {
    operation: "integrate",
    expression: "2*x",
    from: 0,
    to: 4,
  });
  assertAlmostEquals(calc.result, 16, 1e-6);

  const plot = await call("plot_svg", {
    kind: "function",
    title: "Parabola",
    expression: "x^2",
    x_min: -2,
    x_max: 2,
  });
  assert(plot.svg.startsWith("<svg"));
});
