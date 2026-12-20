import { assert, assertEquals, assertExists } from "@std/assert";
import {
  matchWorktreeInclude,
  parseQuttyProjectConfig,
  parseWorktreeInclude,
  sanitizeRelativeRepoPath,
} from "../lib/scm/worktree-include.ts";
import {
  detectSecrets,
  formatQuotedSelection,
  redactSecretMatches,
} from "../lib/privacy/redact.ts";
import {
  buildMultiRepoAttachment,
  normalizeExtraRepos,
  parseExtraReposMap,
  repoDisplayName,
  updateExtraReposMap,
} from "../lib/agent/multi-repo.ts";
import { formatCheckpointLabel } from "../lib/agent/checkpoints.ts";
import { localCommand, menuCommands } from "../lib/agent/commands.ts";
import { createDemoAgentTools } from "../lib/agent/tools-client.ts";
import { AgentToolsService } from "../desktop/agent-tools.ts";

Deno.test("worktree-include: parses rules, globs, negation & rejects traversal", () => {
  const rules = parseWorktreeInclude(`
    # Local env files
    .env*
    !.env.example
    config/*.local.json
    secrets/
    ../outside
    .git/config
  `);
  assertEquals(rules.length, 4);
  assert(matchWorktreeInclude(".env.local", rules));
  assert(matchWorktreeInclude(".env", rules));
  assert(!matchWorktreeInclude(".env.example", rules));
  assert(matchWorktreeInclude("config/db.local.json", rules));
  assert(!matchWorktreeInclude("config/db.json", rules));
  assert(matchWorktreeInclude("secrets/dev.key", rules));
  assert(!matchWorktreeInclude("../outside", rules));
  assert(!matchWorktreeInclude(".git/config", rules));
  assertEquals(sanitizeRelativeRepoPath("../etc/passwd"), null);
  assertEquals(sanitizeRelativeRepoPath("/etc/passwd"), null);
  assertEquals(sanitizeRelativeRepoPath("./a/b/"), "a/b");
});

Deno.test("qutty.json parser extracts scripts, worktreeSetup, and repos", () => {
  const cfg = parseQuttyProjectConfig(JSON.stringify({
    scripts: { dev: "deno task dev", test: "deno test -A" },
    worktreeSetup: ["deno install", "cp .env.example .env.local"],
    repos: ["/tmp/shared-lib", "/tmp/api-server"],
  }));
  assertEquals(cfg.scripts.length, 2);
  assertEquals(cfg.scripts[0], { name: "dev", command: "deno task dev" });
  assertEquals(cfg.worktreeSetup, [
    "deno install",
    "cp .env.example .env.local",
  ]);
  assertEquals(cfg.repos, ["/tmp/shared-lib", "/tmp/api-server"]);
});

Deno.test("privacy redact: detects common API keys & redacts cleanly", () => {
  const sample = [
    "Use key sk-ant-api03-abcdefghijklmnopqrstuvwxyz123456",
    "and github token ghp_1234567890abcdef1234567890abcdef",
    "and aws AKIAIOSFODNN7EXAMPLE",
    "and placeholder $ANTHROPIC_API_KEY",
  ].join("\n");
  const matches = detectSecrets(sample);
  assertEquals(matches.map((m) => m.kind), ["anthropic", "github", "aws"]);
  const redacted = redactSecretMatches(sample, matches);
  assert(redacted.includes("$ANTHROPIC_API_KEY"));
  assert(redacted.includes("$GITHUB_TOKEN"));
  assert(redacted.includes("$AWS_ACCESS_KEY_ID"));
  assert(!redacted.includes("sk-ant-api03"));
  assert(!redacted.includes("ghp_1234567890"));
  assert(!redacted.includes("AKIAIOSFODNN7EXAMPLE"));
});

Deno.test("formatQuotedSelection formats file range and fenced block", () => {
  const out = formatQuotedSelection({
    path: "src/app.ts",
    startLine: 12,
    endLine: 15,
    code: "const x = 1;\nconsole.log(x);\n",
    language: "typescript",
  });
  assertEquals(
    out,
    "@src/app.ts:12-15\n```typescript\nconst x = 1;\nconsole.log(x);\n```\n",
  );
});

Deno.test("multi-repo helpers deduplicate, exclude primary cwd, and format attachment", () => {
  assertEquals(repoDisplayName("/Users/dev/src/qutty/"), "qutty");
  const norm = normalizeExtraRepos("/repo/main/", [
    "/repo/main",
    "/repo/shared/",
    "/repo/shared",
    "/repo/docs",
  ]);
  assertEquals(norm, ["/repo/shared", "/repo/docs"]);

  const map = updateExtraReposMap(
    parseExtraReposMap("{}"),
    "t1",
    "/repo/main",
    norm,
  );
  assertEquals(map["t1"], ["/repo/shared", "/repo/docs"]);

  const md = buildMultiRepoAttachment("/repo/main", norm);
  assertExists(md);
  assert(md.includes("Primary: /repo/main"));
  assert(md.includes("Linked repo (shared): /repo/shared"));
  assert(md.includes("Linked repo (docs): /repo/docs"));
});

Deno.test("commands: /fork is registered as a local command", () => {
  assertEquals(localCommand("/fork"), "fork");
  const cmds = menuCommands("claude", []);
  assert(cmds.some((c) => c.name === "fork" && c.source === "local"));
});

Deno.test("demo agentTools supports scripts, checkpoints & keep-awake", async () => {
  const tools = createDemoAgentTools();
  const found = await tools.discover("/workspace/demo");
  assert((found.scripts?.length ?? 0) >= 3);
  const cp = await tools.checkpointCapture?.({
    hubId: "h1",
    cwd: "/workspace/demo",
    turnRowId: "u1",
    turnIndex: 1,
    promptPreview: "Refactor parser",
  });
  assertExists(cp);
  assert(formatCheckpointLabel(cp).includes("#1"));
  const list = await tools.checkpointList?.("h1");
  assertEquals(list?.length, 1);
  const res = await tools.checkpointRestore?.({
    hubId: "h1",
    cwd: "/workspace/demo",
    checkpointId: cp.id,
  });
  assert(res?.ok);
  assertExists(res?.safetyCheckpointId);
  const awake = await tools.setKeepAwake?.(true);
  assertEquals(awake, { ok: true, active: true });
});

Deno.test("AgentToolsService real git checkpoint capture, rewind, and undo-rewind", async () => {
  const tmp = await Deno.makeTempDir({ prefix: "qutty-cp-test-" });
  const git = async (args: string[]) => {
    const out = await new Deno.Command("git", {
      args,
      cwd: tmp,
      stdin: "null",
      stdout: "piped",
      stderr: "piped",
    }).output();
    if (!out.success) {
      throw new Error(
        `git ${args.join(" ")} failed: ${new TextDecoder().decode(out.stderr)}`,
      );
    }
    return new TextDecoder().decode(out.stdout);
  };

  try {
    await git(["init", "-q"]);
    await git(["config", "core.autocrlf", "false"]);
    await git(["config", "user.email", "test@qutty.local"]);
    await git(["config", "user.name", "Qutty Test"]);
    await Deno.writeTextFile(`${tmp}/hello.txt`, "version-1\n");
    await git(["add", "hello.txt"]);
    await git(["commit", "-q", "-m", "initial"]);

    const svc = new AgentToolsService();
    // Capture checkpoint before agent turn #1
    const cp1 = await svc.checkpointCapture({
      hubId: "tile-1",
      cwd: tmp,
      turnRowId: "u1",
      turnIndex: 1,
      promptPreview: "Modify hello and add extra file",
    });
    assertExists(cp1);
    assertEquals(svc.checkpointList("tile-1").length, 1);

    // Simulate agent turn #1 mutating hello.txt and creating a brand-new untracked file
    await Deno.writeTextFile(`${tmp}/hello.txt`, "version-2-mutated\n");
    await Deno.writeTextFile(`${tmp}/added-by-agent.txt`, "temp file\n");

    // Rewind to pre-turn #1
    const restored = await svc.checkpointRestore({
      hubId: "tile-1",
      cwd: tmp,
      checkpointId: cp1.id,
    });
    assert(restored.ok, restored.error);
    assertExists(restored.safetyCheckpointId);

    // Verify tracked file restored & newly added file removed
    assertEquals(
      (await Deno.readTextFile(`${tmp}/hello.txt`)).replace(/\r\n/g, "\n"),
      "version-1\n",
    );
    let exists = true;
    try {
      await Deno.stat(`${tmp}/added-by-agent.txt`);
    } catch {
      exists = false;
    }
    assertEquals(exists, false);

    // Verify git stash list was NEVER touched
    assertEquals((await git(["stash", "list"])).trim(), "");

    // Verify Undo Rewind via safety checkpoint restores version-2!
    const undone = await svc.checkpointRestore({
      hubId: "tile-1",
      cwd: tmp,
      checkpointId: restored.safetyCheckpointId!,
    });
    assert(undone.ok, undone.error);
    assertEquals(
      (await Deno.readTextFile(`${tmp}/hello.txt`)).replace(/\r\n/g, "\n"),
      "version-2-mutated\n",
    );
    assertEquals(
      (await Deno.readTextFile(`${tmp}/added-by-agent.txt`)).replace(
        /\r\n/g,
        "\n",
      ),
      "temp file\n",
    );
  } finally {
    await Deno.remove(tmp, { recursive: true }).catch(() => {});
  }
});
