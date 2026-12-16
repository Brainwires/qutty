import { assertEquals, assertMatch } from "@std/assert";
import {
  detectVerifyGates,
  formatVerifyFailurePrompt,
} from "../lib/agent/verify-gates.ts";
import {
  buildCatalogItem,
  catalogToAgentCommands,
  expandCommandTemplate,
  parseMarkdownFrontmatter,
} from "../lib/agent/skills-catalog.ts";
import { createDemoAgentTools } from "../lib/agent/tools-client.ts";
import { AgentToolsService } from "../desktop/agent-tools.ts";

Deno.test("verify-gates: detects gates from .qutty.json, deno.json, package.json, Cargo.toml, pyproject.toml", () => {
  const custom = detectVerifyGates({
    quttyJson: JSON.stringify({
      verify: [
        { name: "Check", command: "deno task check" },
        "deno test -A",
      ],
    }),
    denoJson: JSON.stringify({ tasks: { check: "deno check" } }),
  });
  assertEquals(custom.length, 2);
  assertEquals(custom[0].label, "Check");
  assertEquals(custom[0].program, "deno");
  assertEquals(custom[0].args, ["task", "check"]);
  assertEquals(custom[1].source, "qutty.json");

  const deno = detectVerifyGates({
    denoJson: JSON.stringify({
      tasks: { check: "deno check .", test: "deno test" },
    }),
  });
  assertEquals(deno.map((g) => g.id), [
    "deno-fmt",
    "deno-lint",
    "deno-check",
    "deno-test",
  ]);
  assertEquals(deno[3].enabledByDefault, false);

  const node = detectVerifyGates({
    packageJson: JSON.stringify({
      scripts: { lint: "eslint .", typecheck: "tsc --noEmit" },
    }),
  });
  assertEquals(node.map((g) => g.id), ["npm-lint", "npm-typecheck"]);

  const rust = detectVerifyGates({ hasCargoToml: true });
  assertEquals(rust.map((g) => g.id), ["cargo-check", "cargo-test"]);

  const py = detectVerifyGates({ hasPyproject: true });
  assertEquals(py.map((g) => g.id), ["ruff-check", "pytest"]);
});

Deno.test("verify-gates: formatVerifyFailurePrompt includes only failing gates and bounds output", () => {
  const prompt = formatVerifyFailurePrompt([
    {
      id: "fmt",
      label: "Format check",
      ok: true,
      code: 0,
      durationMs: 40,
      output: "ok",
      ranAt: 1,
    },
    {
      id: "lint",
      label: "Lint",
      ok: false,
      code: 1,
      durationMs: 120,
      output: "error: unused variable `x` at foo.ts:4",
      ranAt: 2,
    },
  ]);
  assertMatch(prompt, /Lint \(exit 1\)/);
  assertMatch(prompt, /unused variable/);
  assertEquals(prompt.includes("Format check"), false);

  assertEquals(
    formatVerifyFailurePrompt([
      {
        id: "fmt",
        label: "Format check",
        ok: true,
        code: 0,
        durationMs: 10,
        output: "",
        ranAt: 1,
      },
    ]),
    "",
  );
});

Deno.test("skills-catalog: parses frontmatter, expands $ARGUMENTS, and maps to AgentCommandInfo", () => {
  const parsed = parseMarkdownFrontmatter(
    '---\ndescription: "Audit API routes"\nargument-hint: [route]\n---\nCheck $ARGUMENTS for auth bugs.',
  );
  assertEquals(parsed.fields.description, "Audit API routes");
  assertEquals(parsed.fields["argument-hint"], "[route]");
  assertEquals(parsed.body, "Check $ARGUMENTS for auth bugs.");

  const item = buildCatalogItem({
    kind: "command",
    path: "/repo/.claude/commands/audit-api.md",
    relPath: ".claude/commands/audit-api.md",
    fallbackName: "audit-api",
    content:
      "---\ndescription: Audit API routes\nargument-hint: [route]\n---\nCheck $ARGUMENTS for auth bugs.",
  });
  assertEquals(item.name, "audit-api");
  assertEquals(item.hint, "[route]");
  assertEquals(
    expandCommandTemplate(item, "/api/users"),
    "Check /api/users for auth bugs.",
  );

  const cmds = catalogToAgentCommands({
    commands: [item],
    skills: [
      buildCatalogItem({
        kind: "skill",
        path: "/repo/.claude/skills/deploy/SKILL.md",
        relPath: ".claude/skills/deploy/SKILL.md",
        fallbackName: "deploy",
        content: "# Deploy\nSteps to deploy cleanly.",
      }),
    ],
    rules: [],
  });
  assertEquals(cmds.length, 2);
  assertEquals(cmds[0], {
    name: "audit-api",
    description: "Audit API routes",
    hint: "[route]",
  });
  assertEquals(cmds[1].kind, "skill");
});

Deno.test("AgentToolsService: discovers commands, skills, rules, and gates on disk and runs a gate", async () => {
  const dir = await Deno.makeTempDir({ prefix: "qutty-agent-tools-" });
  try {
    await Deno.mkdir(`${dir}/.claude/commands`, { recursive: true });
    await Deno.mkdir(`${dir}/.claude/skills/ship`, { recursive: true });
    await Deno.writeTextFile(
      `${dir}/deno.json`,
      JSON.stringify({ tasks: { check: "deno check" } }),
    );
    await Deno.writeTextFile(
      `${dir}/.claude/commands/fix-lint.md`,
      "---\ndescription: Fix lint errors\n---\nRun deno lint and fix issues.",
    );
    await Deno.writeTextFile(
      `${dir}/.claude/skills/ship/SKILL.md`,
      "---\nname: ship\ndescription: Ship release\n---\nRelease checklist.",
    );
    await Deno.writeTextFile(`${dir}/AGENTS.md`, "# Rules\nAlways test.\n");

    const svc = new AgentToolsService();
    const discovered = await svc.discover(dir);
    assertEquals(discovered.gates.map((g) => g.id), [
      "deno-fmt",
      "deno-lint",
      "deno-check",
    ]);
    assertEquals(discovered.catalog.commands.map((c) => c.name), ["fix-lint"]);
    assertEquals(discovered.catalog.skills.map((s) => s.name), ["ship"]);
    assertEquals(discovered.catalog.rules.map((r) => r.relPath), ["AGENTS.md"]);

    const run = await svc.runGate({
      cwd: dir,
      id: "version",
      label: "Deno version",
      program: "deno",
      args: ["--version"],
    });
    assertEquals(run.ok, true);
    assertEquals(run.code, 0);
    assertMatch(run.output, /deno/i);

    const demo = createDemoAgentTools();
    const demoDisc = await demo.discover("/workspace");
    assertEquals(demoDisc.catalog.commands.length, 1);
    const demoRun = await demo.runGate({
      cwd: "/workspace",
      id: "deno-lint",
      label: "Lint",
      program: "deno",
      args: ["lint"],
    });
    assertEquals(demoRun.ok, true);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});
