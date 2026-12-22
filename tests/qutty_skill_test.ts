import { assertEquals, assertStringIncludes } from "@std/assert";
import {
  isQuttySkillCurrent,
  QUTTY_SKILL_MARKER,
  QUTTY_SKILL_VERSION,
  renderQuttySkillMarkdown,
  resolveSkillTargets,
} from "../lib/agent/qutty-skill.ts";
import {
  getQuttySkillStatus,
  installQuttySkill,
  uninstallQuttySkill,
} from "../desktop/qutty-skill.ts";

Deno.test("qutty-skill: renders valid SKILL.md with version marker and CLI docs", () => {
  const md = renderQuttySkillMarkdown();
  assertStringIncludes(md, `version: ${QUTTY_SKILL_VERSION}`);
  assertStringIncludes(md, QUTTY_SKILL_MARKER);
  assertStringIncludes(md, "qutty tile list");
  assertStringIncludes(md, "qutty config check");
  assertStringIncludes(md, "qutty keymap");
  assertEquals(isQuttySkillCurrent(md), true);
  assertEquals(isQuttySkillCurrent("old content"), false);

  const targets = resolveSkillTargets("/Users/alice", false);
  assertEquals(
    targets.find((t) => t.id === "claude")?.skillPath,
    "/Users/alice/.claude/skills/qutty/SKILL.md",
  );
  // Zero Grok/X entries
  assertEquals(targets.some((t) => t.id.includes("grok")), false);
});

Deno.test("qutty-skill: detects harnesses, installs atomically, and uninstalls cleanly in temp HOME", async () => {
  const tmpHome = await Deno.makeTempDir({ prefix: "qutty-skill-test-" });
  try {
    await Deno.mkdir(`${tmpHome}/.claude`, { recursive: true });
    await Deno.mkdir(`${tmpHome}/.gemini`, { recursive: true });

    const before = await getQuttySkillStatus(tmpHome);
    assertEquals(before.installedCount, 0);
    assertEquals(
      before.targets.find((t) => t.id === "claude")?.harnessDetected,
      true,
    );
    assertEquals(
      before.targets.find((t) => t.id === "codex")?.harnessDetected,
      false,
    );

    const installed = await installQuttySkill("detected", tmpHome);
    assertEquals(installed.installedCount, 2);
    assertEquals(
      installed.targets.find((t) => t.id === "claude")?.upToDate,
      true,
    );
    assertEquals(
      installed.targets.find((t) => t.id === "gemini")?.upToDate,
      true,
    );
    assertEquals(
      installed.targets.find((t) => t.id === "codex")?.installed,
      false,
    );

    const afterRemove = await uninstallQuttySkill("claude", tmpHome);
    assertEquals(afterRemove.installedCount, 1);
    assertEquals(
      afterRemove.targets.find((t) => t.id === "claude")?.installed,
      false,
    );
  } finally {
    await Deno.remove(tmpHome, { recursive: true });
  }
});
