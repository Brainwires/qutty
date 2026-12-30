// End-to-end Chromium tests for Enjoy Parity features:
// 1. Multi-Account Quota & Failover modal (add account, toggle Auto-Failover & Wait-and-Resume, simulate failover)
// 2. Branch-Independent Shared Project Docs modal (create, edit/save, search, archive/restore, @doc: mention)
// 3. Scheduled Workflows "Up Next" Queue, Agent/Model/Effort presets & @workflow: chaining + cycle warning
// 4. Remote Device Permission Tiers & one-click Reset All Remote Access kill-switch (epoch increment)
// 5. Keep-Awake & Screen-Recording Privacy Mode toggles in Settings + persistence across reloads

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { type App, suite, waitFor } from "./harness.ts";

/** Set a controlled input/textarea value and fire `input` + `change` events. */
async function setInputValue(
  app: App,
  selector: string,
  value: string,
): Promise<void> {
  const ok = await app.eval(
    (sel: string, val: string) => {
      const el = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(
        sel,
      );
      if (!el) return false;
      const proto = el instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
      if (setter) setter.call(el, val);
      else el.value = val;
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    },
    selector,
    value,
  );
  assert(ok, `setInputValue: element not found: ${selector}`);
}

/** Set a controlled `<select>` value and fire `input` + `change` events. */
async function setSelectValue(
  app: App,
  selector: string,
  value: string,
): Promise<void> {
  const ok = await app.eval(
    (sel: string, val: string) => {
      const el = document.querySelector<HTMLSelectElement>(sel);
      if (!el) return false;
      const setter = Object.getOwnPropertyDescriptor(
        HTMLSelectElement.prototype,
        "value",
      )?.set;
      if (setter) setter.call(el, val);
      else el.value = val;
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    },
    selector,
    value,
  );
  assert(ok, `setSelectValue: element not found: ${selector}`);
}

/** Open the Command Palette, filter by `query`, and click the first matching item. */
async function runPaletteCommand(app: App, query: string): Promise<void> {
  await app.click("[data-testid=bar-palette]");
  await waitFor(
    () => app.exists("[data-testid=command-palette]"),
    3000,
    "command palette open",
  );
  await setInputValue(app, "[data-testid=palette-input]", query);
  await waitFor(
    () => app.exists("[data-testid=palette-item]"),
    3000,
    `palette item for "${query}"`,
  );
  await app.click("[data-testid=palette-item]");
  await waitFor(
    async () => !(await app.exists("[data-testid=command-palette]")),
    3000,
    "command palette closed",
  );
}

const textOf = (app: App, selector: string) =>
  app.eval(
    (s: string) => document.querySelector(s)?.textContent?.trim() ?? "",
    selector,
  );

suite("enjoy parity", (test) => {
  test("multi-account quota & failover modal: add account, toggle policies, simulate failover", async (app) => {
    // Open via Settings -> Agents -> Multi-Account Quota Manager.
    await app.openSettings("agents");
    await waitFor(
      () => app.exists("[data-testid=setting-open-accounts]"),
      3000,
      "open accounts button in Settings -> Agents",
    );
    await app.click("[data-testid=setting-open-accounts]");
    await waitFor(
      () => app.exists("[data-testid=agent-accounts-modal]"),
      3000,
      "agent accounts modal open",
    );

    // Demo backend seeds 2 accounts (Claude Work Pro + Codex Personal Plus).
    await waitFor(
      async () => (await app.count("[data-testid=account-card]")) >= 2,
      3000,
      "seeded demo accounts rendered",
    );
    const initialCount = await app.count("[data-testid=account-card]");

    // Add a second Claude account so failover has an alternate usable target.
    await app.click("[data-testid=accounts-add-btn]");
    await waitFor(
      () => app.exists("[data-testid=accounts-add-form]"),
      2000,
      "add account form",
    );
    await setInputValue(
      app,
      "[data-testid=accounts-new-label]",
      "Claude Backup",
    );
    await setSelectValue(app, "[data-testid=accounts-new-harness]", "claude");
    await setInputValue(
      app,
      "[data-testid=accounts-new-email]",
      "backup@brainwires.studio",
    );
    await setInputValue(app, "[data-testid=accounts-new-usage]", "12");
    await app.click("[data-testid=accounts-new-save]");

    await waitFor(
      async () =>
        (await app.count("[data-testid=account-card]")) === initialCount + 1,
      3000,
      "new account added to pool",
    );

    // Toggle Auto-Failover off and back on, and toggle Wait-and-Resume.
    await app.click("[data-testid=accounts-auto-failover]");
    await waitFor(
      () =>
        app.eval(() =>
          !document.querySelector<HTMLInputElement>(
            "[data-testid=accounts-auto-failover]",
          )!.checked
        ),
      2000,
      "auto-failover unchecked",
    );
    await app.click("[data-testid=accounts-auto-failover]");
    await waitFor(
      () =>
        app.eval(() =>
          document.querySelector<HTMLInputElement>(
            "[data-testid=accounts-auto-failover]",
          )!.checked
        ),
      2000,
      "auto-failover re-checked",
    );

    await app.click("[data-testid=accounts-wait-resume]");
    await waitFor(
      () =>
        app.eval(() =>
          !document.querySelector<HTMLInputElement>(
            "[data-testid=accounts-wait-resume]",
          )!.checked
        ),
      2000,
      "wait-and-resume unchecked",
    );
    await app.click("[data-testid=accounts-wait-resume]");

    // Trigger simulated rate-limit failover and verify failover banner reports Claude Backup.
    await app.click("[data-testid=accounts-test-failover]");
    await waitFor(
      () => app.exists("[data-testid=accounts-failover-result]"),
      3000,
      "failover result banner",
    );
    const resultText = await textOf(
      app,
      "[data-testid=accounts-failover-result]",
    );
    assertStringIncludes(resultText, "failed over to");
    assertStringIncludes(resultText, "Claude Backup");

    await app.click("[data-testid=accounts-close-btn]");
    await waitFor(
      async () => !(await app.exists("[data-testid=agent-accounts-modal]")),
      2000,
      "accounts modal closed",
    );
  });

  test("branch-independent shared project docs: create, edit, search, archive/restore, @doc: mention", async (app) => {
    await runPaletteCommand(app, "Shared Project Docs");
    await waitFor(
      () => app.exists("[data-testid=shared-docs-modal]"),
      3000,
      "shared docs modal open",
    );

    // Create a new shared project doc.
    await setInputValue(
      app,
      "[data-testid=shared-docs-title]",
      "Architecture Plan",
    );
    await setInputValue(app, "[data-testid=shared-docs-tags]", "arch, roadmap");
    await setInputValue(
      app,
      "[data-testid=shared-docs-content]",
      "# Architecture\nBranch-independent specs live here.",
    );
    await app.click("[data-testid=shared-docs-save]");

    await waitFor(
      () =>
        app.exists(
          '[data-testid=shared-docs-item][data-slug="architecture-plan"]',
        ),
      3000,
      "created shared doc in list",
    );
    assertStringIncludes(
      await textOf(app, "[data-testid=shared-docs-status]"),
      "rev 1",
    );

    // Edit & save again -> revision increments to rev 2.
    await setInputValue(
      app,
      "[data-testid=shared-docs-content]",
      "# Architecture v2\nUpdated checklist after review.",
    );
    await app.click("[data-testid=shared-docs-save]");
    await waitFor(
      async () =>
        (await textOf(app, "[data-testid=shared-docs-status]")).includes(
          "rev 2",
        ),
      3000,
      "revision incremented to rev 2",
    );

    // Search filters matching docs and hides non-matching ones.
    await setInputValue(app, "[data-testid=shared-docs-search]", "roadmap");
    await waitFor(
      () =>
        app.exists(
          '[data-testid=shared-docs-item][data-slug="architecture-plan"]',
        ),
      2000,
      "doc matched by tag search",
    );
    await setInputValue(
      app,
      "[data-testid=shared-docs-search]",
      "zzz-nonexistent-term",
    );
    await waitFor(
      () => app.exists("[data-testid=shared-docs-empty]"),
      2000,
      "empty search results",
    );
    await setInputValue(app, "[data-testid=shared-docs-search]", "");
    await waitFor(
      () =>
        app.exists(
          '[data-testid=shared-docs-item][data-slug="architecture-plan"]',
        ),
      2000,
      "doc list restored after clearing search",
    );

    // Copy / insert @doc: mention button is enabled with the slug.
    assertStringIncludes(
      await textOf(app, "[data-testid=shared-docs-mention]"),
      "@doc:architecture-plan",
    );
    await app.click("[data-testid=shared-docs-mention]");

    // Archive, toggle Show Archived, and Restore.
    await app.click("[data-testid=shared-docs-archive]");
    await waitFor(
      async () =>
        !(await app.exists(
          '[data-testid=shared-docs-item][data-slug="architecture-plan"]',
        )),
      3000,
      "archived doc hidden from active list",
    );

    await app.click("[data-testid=shared-docs-show-archived]");
    await waitFor(
      () =>
        app.exists(
          '[data-testid=shared-docs-item][data-slug="architecture-plan"][data-archived="true"]',
        ),
      3000,
      "archived doc shown when Show Archived enabled",
    );

    await app.click(
      '[data-testid=shared-docs-item][data-slug="architecture-plan"]',
    );
    await app.click("[data-testid=shared-docs-archive]");
    await waitFor(
      async () =>
        (await textOf(app, "[data-testid=shared-docs-status]")).includes(
          "Restored @doc:architecture-plan",
        ),
      3000,
      "doc restored",
    );

    await app.click("[data-testid=shared-docs-close]");
    await waitFor(
      async () => !(await app.exists("[data-testid=shared-docs-modal]")),
      2000,
      "shared docs modal closed",
    );
  });

  test("workflows modal: Up Next queue, Agent/Model/Effort presets, and @workflow: chaining", async (app) => {
    await runPaletteCommand(app, "Scheduled Tasks & Declarative Workflows");
    await waitFor(
      () => app.exists("[data-testid=workflows-modal]"),
      3000,
      "workflows modal open",
    );
    assert(
      await app.exists("[data-testid=workflows-up-next]"),
      "Up Next queue section rendered",
    );

    // Add a recurring scheduled task and verify it populates the Up Next queue.
    await setInputValue(
      app,
      "[data-testid=schedule-name-input]",
      "Morning CI Triage",
    );
    await setInputValue(app, "[data-testid=schedule-cron-input]", "0 9 * * *");
    await setInputValue(
      app,
      "[data-testid=schedule-prompt-input]",
      "Summarize failing checks and open issues.",
    );
    await app.click("[data-testid=schedule-add-btn]");

    await waitFor(
      () => app.exists("[data-testid=workflows-up-next-item]"),
      3000,
      "Up Next queue item populated",
    );
    assertStringIncludes(
      await textOf(app, "[data-testid=workflows-up-next]"),
      "Morning CI Triage",
    );

    // Switch to Workflows tab and create two chained workflows with presets.
    await app.click("[data-testid=workflows-tab-workflows]");
    await waitFor(
      () => app.exists("[data-testid=workflows-declarative]"),
      2000,
      "workflows tab active",
    );

    // Workflow 1: lint-pass with Codex + gpt-5 + high effort preset.
    await setInputValue(app, "[data-testid=workflow-name-input]", "Lint Pass");
    await setSelectValue(app, "[data-testid=workflow-preset-agent]", "codex");
    await setInputValue(app, "[data-testid=workflow-preset-model]", "gpt-5");
    await setSelectValue(app, "[data-testid=workflow-preset-effort]", "high");
    await setInputValue(
      app,
      "[data-testid=workflow-steps-input]",
      "Fix lint warnings | deno lint",
    );
    await app.click("[data-testid=workflow-save-btn]");

    await waitFor(
      async () => (await app.count("[data-testid=workflow-row]")) === 1,
      3000,
      "first workflow saved",
    );

    // Workflow 2: chains @workflow:lint-pass and verifies live & saved chain preview.
    await setInputValue(
      app,
      "[data-testid=workflow-name-input]",
      "Ship Pipeline",
    );
    await setInputValue(
      app,
      "[data-testid=workflow-steps-input]",
      "Run @workflow:lint-pass then verify release notes",
    );
    await waitFor(
      () => app.exists("[data-testid=workflow-composer-chain]"),
      2000,
      "live composer chain preview",
    );
    assertStringIncludes(
      await textOf(app, "[data-testid=workflow-composer-chain]"),
      "Lint Pass",
    );
    await app.click("[data-testid=workflow-save-btn]");

    await waitFor(
      () => app.exists("[data-testid=workflow-chain-preview]"),
      3000,
      "saved workflow chain preview",
    );
    assertStringIncludes(
      await textOf(app, "[data-testid=workflow-chain-preview]"),
      "Ship Pipeline",
    );
    assertStringIncludes(
      await textOf(app, "[data-testid=workflow-chain-preview]"),
      "Lint Pass",
    );

    // Self-referential @workflow: mention triggers cycle warning in composer preview.
    await setInputValue(
      app,
      "[data-testid=workflow-name-input]",
      "Cycle Guard",
    );
    await setInputValue(
      app,
      "[data-testid=workflow-steps-input]",
      "Loop into @workflow:cycle-guard forever",
    );
    await waitFor(
      () => app.exists("[data-testid=workflow-composer-chain-warning]"),
      2000,
      "cycle warning shown",
    );
    assertStringIncludes(
      await textOf(app, "[data-testid=workflow-composer-chain-warning]"),
      "cycle",
    );
  });

  test("remote modal: device permission tiers (full -> limited), revoke, and Reset All kill-switch", async (app) => {
    await runPaletteCommand(app, "Qutty Remote: Mobile PWA");
    await waitFor(
      () => app.exists("[data-testid=remote-modal]"),
      3000,
      "remote modal open",
    );

    // Switch to Mobile PWA & Pairing tab if Process Takeover opened first.
    await app.click("[data-testid=remote-tab-host]");
    await waitFor(
      () => app.exists("[data-testid=remote-device-tiers]"),
      3000,
      "remote device tiers section",
    );

    // Demo backend seeds 2 paired devices with accessEpoch = 1.
    await waitFor(
      async () => (await app.count("[data-testid=remote-device-row]")) >= 2,
      3000,
      "paired devices loaded",
    );
    assertEquals(
      await textOf(app, "[data-testid=remote-access-epoch]"),
      "Epoch #1",
    );

    // Toggle first device from full -> limited.
    const firstRowSel = "[data-testid=remote-device-row]";
    assertEquals(await app.attr(firstRowSel, "data-tier"), "full");
    await setSelectValue(
      app,
      `${firstRowSel} [data-testid=remote-device-tier-select]`,
      "limited",
    );
    await waitFor(
      async () => (await app.attr(firstRowSel, "data-tier")) === "limited",
      3000,
      "first device tier changed to limited",
    );

    // Revoke first device.
    await app.click(`${firstRowSel} [data-testid=remote-device-revoke]`);
    await waitFor(
      async () => (await app.attr(firstRowSel, "data-revoked")) === "true",
      3000,
      "first device revoked",
    );
    assert(
      await app.exists(
        `${firstRowSel} [data-testid=remote-device-revoked-badge]`,
      ),
      "revoked badge shown",
    );

    // Trigger one-click Reset All Remote Access kill-switch -> clears devices & increments epoch.
    await app.click("[data-testid=remote-reset-all]");
    await waitFor(
      () => app.exists("[data-testid=remote-devices-empty]"),
      3000,
      "all devices cleared after reset",
    );
    assertEquals(
      await textOf(app, "[data-testid=remote-access-epoch]"),
      "Epoch #2",
    );
  });

  test("settings: Keep-Awake & Screen-Recording Privacy Mode toggles and persistence", async (app) => {
    // Initially Keep-Awake is on, Stream Privacy Mode is off.
    assertEquals((await app.settings()).keepAwake, true);
    assertEquals((await app.settings()).streamPrivacy.enabled, false);
    assertEquals(
      await app.attr("[data-testid=app]", "data-stream-privacy"),
      null,
    );
    assertEquals(await app.exists("[data-testid=bar-stream-privacy]"), false);

    await app.openSettings("general");
    await waitFor(
      () => app.exists("[data-testid=setting-keep-awake]"),
      3000,
      "Keep-Awake setting checkbox",
    );

    // Toggle Keep-Awake off and back on.
    await app.click("[data-testid=setting-keep-awake]");
    await waitFor(
      async () => (await app.settings()).keepAwake === false,
      2000,
      "keepAwake persisted false",
    );
    await app.click("[data-testid=setting-keep-awake]");
    await waitFor(
      async () => (await app.settings()).keepAwake === true,
      2000,
      "keepAwake persisted true",
    );

    // Enable Screen-Recording Privacy Mode -> attribute & bar pill appear immediately.
    await app.click("[data-testid=setting-stream-privacy]");
    await waitFor(
      async () =>
        (await app.attr("[data-testid=app]", "data-stream-privacy")) === "true",
      2000,
      "data-stream-privacy=true on .app",
    );
    await waitFor(
      () => app.exists("[data-testid=bar-stream-privacy]"),
      2000,
      "bar-stream-privacy pill visible",
    );
    assertEquals((await app.settings()).streamPrivacy.enabled, true);

    await app.closeSettings();

    // Reload the page and verify Stream Privacy Mode persists across reloads.
    await app.reload();
    await waitFor(
      async () =>
        (await app.attr("[data-testid=app]", "data-stream-privacy")) === "true",
      3000,
      "data-stream-privacy persisted after reload",
    );
    assert(
      await app.exists("[data-testid=bar-stream-privacy]"),
      "bar-stream-privacy pill persisted after reload",
    );
    assertEquals((await app.settings()).streamPrivacy.enabled, true);
  });
});
