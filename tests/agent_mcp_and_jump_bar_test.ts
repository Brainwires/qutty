// Unit tests for MCP Server Registry (lib/agent/mcp-registry.ts) and
// Unread-Prompt Jump Bar (lib/agent/jump-bar.ts).

import { assert, assertEquals } from "@std/assert";
import {
  buildClaudeMcpJson,
  buildCodexMcpToml,
  MCP_TEMPLATES,
  nextMcpServerId,
  parseMcpArgs,
  parseMcpEnv,
  parseMcpServers,
  sanitizeMcpServer,
} from "../lib/agent/mcp-registry.ts";
import {
  collectAttentionTiles,
  nextAttentionTile,
} from "../lib/agent/jump-bar.ts";
import type { AgentSummary } from "../app/use-agents.ts";
import { classifyMcpToolResult } from "../lib/agent/mcp-result-view.ts";

Deno.test("mcp-registry: parses args/env safely (strips QUTTY_*), sanitizes, and exports Claude/Codex configs", () => {
  assertEquals(
    parseMcpArgs('-y "@modelcontextprotocol/server-git" --repo .'),
    ["-y", "@modelcontextprotocol/server-git", "--repo", "."],
  );
  assertEquals(
    parseMcpEnv(
      "GITHUB_TOKEN=abc\nQUTTY_HUB_SECRET=bad\n# comment\nAPI_URL=https://x",
    ),
    { GITHUB_TOKEN: "abc", API_URL: "https://x" },
  );

  // Zero X / Grok templates.
  assert(
    !MCP_TEMPLATES.some((t) => /grok|xai/i.test(`${t.id} ${t.name}`)),
  );

  const s1 = sanitizeMcpServer({
    id: "git",
    name: "Git",
    transport: "stdio",
    command: "uvx",
    args: ["mcp-server-git"],
    env: { FOO: "1", QUTTY_TOKEN: "strip-me" },
    enabled: true,
    harnesses: ["claude", "codex"],
  });
  assert(s1);
  assertEquals(s1.env, { FOO: "1" });
  assertEquals(nextMcpServerId("Git", [s1]), "git-2");

  const s2 = sanitizeMcpServer({
    id: "docs",
    name: "Docs",
    transport: "http",
    url: "https://mcp.example.com/sse",
    enabled: true,
    harnesses: ["claude", "codex", "acp"],
  });
  assert(s2);

  // Invalid HTTP URL rejected.
  assertEquals(
    sanitizeMcpServer({
      id: "bad",
      name: "Bad",
      transport: "http",
      url: "javascript:alert(1)",
    }),
    null,
  );

  const parsed = parseMcpServers(JSON.stringify([s1, s2]));
  assertEquals(parsed.length, 2);

  const claudeJson = JSON.parse(buildClaudeMcpJson(parsed));
  assertEquals(claudeJson.mcpServers.git.command, "uvx");
  assertEquals(claudeJson.mcpServers.docs.url, "https://mcp.example.com/sse");

  const codexToml = buildCodexMcpToml(parsed);
  assert(codexToml.includes("[mcp_servers.git]"));
  assert(codexToml.includes('command = "uvx"'));
  assert(codexToml.includes("[mcp_servers.docs]"));
  assert(codexToml.includes('url = "https://mcp.example.com/sse"'));
});

Deno.test("jump-bar: ranks needs > review and cycles focus", () => {
  const summaries: AgentSummary[] = [
    {
      id: "t1",
      name: "Claude A",
      group: "review",
      detail: "finished",
      harness: "claude",
    },
    {
      id: "t2",
      name: "Codex B",
      group: "needs",
      detail: "asks to run Bash",
      harness: "codex",
    },
    {
      id: "t3",
      name: "Antigravity C",
      group: "working",
      detail: "working",
      harness: "antigravity",
    },
  ];

  const items = collectAttentionTiles(summaries, "t3");
  assertEquals(items.map((i) => [i.id, i.kind]), [
    ["t2", "asking"],
    ["t1", "finished"],
  ]);
  assertEquals(nextAttentionTile(items, "t3")?.id, "t2");
  assertEquals(nextAttentionTile(items, "t2")?.id, "t1");
  assertEquals(nextAttentionTile(items, "t1")?.id, "t2");
});

Deno.test("C2 mcp-result-view: rejects dangerous SVG payloads and non-http(s) GitHub URLs", async () => {
  // Valid standalone SVG is classified as svg.
  const safeSvg =
    '<svg xmlns="http://www.w3.org/2000/svg"><circle r="5"/></svg>';
  assertEquals(classifyMcpToolResult("plot_svg", safeSvg).kind, "svg");

  // Dangerous SVG vectors fall back to plain text.
  const evilSvgs = [
    '<svg><foreignObject><body onload="alert(1)"></body></foreignObject></svg>',
    '<svg><iframe src="https://evil.test"></iframe></svg>',
    "<svg><script>alert(1)</script></svg>",
    '<svg><object data="javascript:alert(1)"></object></svg>',
    '<svg><embed src="https://evil.test/x.swf"></embed></svg>',
    "<svg/onload=alert(1)></svg>",
    '<svg><a xlink:href="javascript:alert(1)"><text>x</text></a></svg>',
    '<svg><image href="data:text/html,<script>alert(1)</script>"/></svg>',
  ];
  for (const payload of evilSvgs) {
    assertEquals(
      classifyMcpToolResult("plot_svg", payload).kind,
      "text",
      `expected plain text fallback for ${payload}`,
    );
    assertEquals(
      classifyMcpToolResult("plot_svg", JSON.stringify({ svg: payload })).kind,
      "text",
      `expected wrapped JSON fallback for ${payload}`,
    );
  }

  // GitHub card URLs: only http: and https: are accepted.
  const ghGood = classifyMcpToolResult(
    "get_pr",
    JSON.stringify({
      number: 42,
      title: "Fix bug",
      state: "open",
      html_url: "https://github.com/org/repo/pull/42",
    }),
  );
  assertEquals(ghGood.kind, "github");
  if (ghGood.kind === "github") {
    assertEquals(ghGood.url, "https://github.com/org/repo/pull/42");
    assertEquals(ghGood.itemType, "pr");
  }

  for (
    const badUrl of [
      "javascript:alert(1)",
      "file:///etc/passwd",
      "data:text/html,<h1>x</h1>",
    ]
  ) {
    const ghBad = classifyMcpToolResult(
      "get_issue",
      JSON.stringify({
        number: 7,
        title: "Evil",
        state: "open",
        html_url: badUrl,
      }),
    );
    assertEquals(ghBad.kind, "github");
    if (ghBad.kind === "github") {
      assertEquals(ghBad.url, undefined, `must drop unsafe URL ${badUrl}`);
    }
  }

  // McpResultCard must never use dangerouslySetInnerHTML for SVG rendering.
  const cardSrc = await Deno.readTextFile(
    new URL("../app/mcp-result-card.tsx", import.meta.url),
  );
  assertEquals(cardSrc.includes("dangerouslySetInnerHTML"), false);
  assert(cardSrc.includes("data:image/svg+xml;charset=utf-8,"));
});
