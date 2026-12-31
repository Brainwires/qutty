// Companion Swarms end-to-end tests against the live demo backend in Chromium:
// - Launching the Companion Swarm Command Center from the + menu
// - Loading a mixed-harness company org chart template (Claude, Codex, Gemini, Antigravity)
// - "Hey <Name>" voice/text routing, individual conversation, and cross-harness Company Feed
// - Member Editor with all 25 human face archetypes, trait/color customization, and 25 voices
// - Single-Leader explicit-consent Governance, hiring/dismissing companions, and Audit Log
// - Settings -> Companion -> Voice Studio (25 built-in + custom voice CRUD + OpenAI TTS option)
// - Companion Studio -> Human Face (25) creator tab

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { type App, suite, waitFor } from "./harness.ts";

/** Set a controlled input/textarea value and fire an `input` event. */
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

/** Set a controlled `<select>` value and fire a `change` event. */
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

/** Launch the Companion Swarm tile via the `+` menu. */
async function openSwarmTile(app: App): Promise<void> {
  await app.click("[data-testid=bar-new-menu]");
  await waitFor(
    () => app.exists("[data-testid=launch-swarm]"),
    3000,
    "launch-swarm menu item",
  );
  await app.click("[data-testid=launch-swarm]");
  await waitFor(
    () => app.exists("[data-testid=swarm-tile]"),
    4000,
    "Companion Swarm tile",
  );
}

suite("companion swarms", (test) => {
  test("launches Companion Swarm tile, loads mixed-harness org chart, routes 'Hey <Name>' & cross-harness feed", async (app) => {
    await openSwarmTile(app);
    await waitFor(
      () => app.exists("[data-testid=swarm-empty-org]"),
      3000,
      "empty org state",
    );

    // Load the Startup Executive Team template (4 mixed-harness roles).
    await app.click("[data-testid=swarm-quick-template-startup-exec]");
    await waitFor(
      () =>
        app.eval(
          () =>
            document.querySelectorAll("[data-testid=swarm-member-card]")
              .length === 4,
        ),
      4000,
      "4 startup-exec swarm members rendered",
    );

    // Verify all 4 members have distinct mixed CLI harnesses and animated HumanFace SVGs.
    const roster = await app.eval(() =>
      [...document.querySelectorAll<HTMLElement>(
        "[data-testid=swarm-member-card]",
      )].map((card) => ({
        id: card.dataset.memberId,
        engine: card.dataset.engine,
        name: card.querySelector(".swarm-member-name")?.textContent?.trim(),
        role: card.querySelector(".swarm-role-badge")?.textContent?.trim(),
        hasSvg: Boolean(card.querySelector("svg.companion-avatar")),
      }))
    );
    assertEquals(roster.length, 4);
    assertEquals(
      roster.map((r) => r.engine).sort(),
      ["antigravity", "claude", "codex", "gemini"],
    );
    assert(
      roster.every((r) => r.hasSvg),
      "every companion renders an animated SVG face",
    );

    // Regression guard: member card avatars & talk banner avatar must stay inside their boxes
    // (never inheriting `.companion-overlay` absolute 260px / 93x111px floating geometry) and
    // header controls must remain within the tile width.
    const layout = await app.eval(() => {
      const tile = document.querySelector("[data-testid=swarm-tile]")!
        .getBoundingClientRect();
      const firstCard = document.querySelector(
        "[data-testid=swarm-member-card]",
      )!;
      const cardAv = firstCard.querySelector(".swarm-member-avatar")!
        .getBoundingClientRect();
      const cardSvg = firstCard.querySelector(
        ".swarm-member-avatar svg.companion-avatar",
      )!.getBoundingClientRect();
      const cardInfo = firstCard.querySelector(".swarm-member-info")!
        .getBoundingClientRect();
      const talkAv = document.querySelector(".swarm-talk-avatar")!
        .getBoundingClientRect();
      const talkSvg = document.querySelector(
        ".swarm-talk-avatar svg.companion-avatar",
      )!.getBoundingClientRect();
      const talkMeta = document.querySelector(".swarm-talk-meta")!
        .getBoundingClientRect();
      const govBtn = document.querySelector(
        "[data-testid=swarm-governance-btn]",
      )!.getBoundingClientRect();
      return {
        cardAvatarFits: cardSvg.width <= 52 &&
          cardAv.right <= cardInfo.left + 2,
        talkAvatarFits: talkSvg.width <= 70 &&
          talkAv.right <= talkMeta.left + 2,
        headerFits: govBtn.right <= tile.right + 2,
      };
    });
    assertEquals(layout, {
      cardAvatarFits: true,
      talkAvatarFits: true,
      headerFits: true,
    });

    // Send a "Hey Marcus, ..." message from the bar: auto-routes to Marcus (CTO)
    // and triggers a cross-harness reply in the Company Feed.
    await setInputValue(
      app,
      "[data-testid=swarm-chat-input]",
      "Hey Marcus, check with Elena on the beta launch checklist",
    );
    await app.click("[data-testid=swarm-send-btn]");

    await waitFor(
      () =>
        app.eval(() => {
          const active = document.querySelector<HTMLElement>(
            '[data-testid=swarm-member-card][data-active="true"]',
          );
          const msgs = document.querySelectorAll("[data-testid=swarm-message]");
          return active?.querySelector(".swarm-member-name")?.textContent
                ?.trim() === "Marcus" && msgs.length >= 2;
        }),
      5000,
      "Marcus auto-routed and replied",
    );

    // Switch to Company Feed and verify cross-harness messages are recorded.
    await app.click("[data-testid=swarm-tab-feed]");
    await waitFor(
      () =>
        app.eval(
          () =>
            document.querySelectorAll("[data-testid=swarm-feed-item]")
              .length >= 2,
        ),
      3000,
      "Company Feed items rendered",
    );

    // Test Broadcast to Swarm.
    await setInputValue(
      app,
      "[data-testid=swarm-chat-input]",
      "All hands: ship v1.0.0-beta.26 today!",
    );
    await app.click("[data-testid=swarm-broadcast-btn]");
    await waitFor(
      () =>
        app.eval(() => {
          const items = [...document.querySelectorAll(
            "[data-testid=swarm-feed-item]",
          )];
          return items.some((el) =>
            el.textContent?.includes("ship v1.0.0-beta.26 today")
          );
        }),
      4000,
      "Broadcast message appears in Company Feed",
    );
  });

  test("customizes companion visual appearance (25 human faces, glasses, hat, shapes) and 25+ voices", async (app) => {
    await openSwarmTile(app);
    await app.click("[data-testid=swarm-quick-template-startup-exec]");
    await waitFor(
      () =>
        app.eval(
          () =>
            document.querySelectorAll("[data-testid=swarm-member-card]")
              .length === 4,
        ),
      4000,
      "4 members rendered",
    );

    // Open Member Editor on the first member (Elena).
    await app.click("[data-testid=swarm-member-edit]");
    await waitFor(
      () => app.exists("[data-testid=swarm-member-editor]"),
      3000,
      "member editor open",
    );

    // Verify all 25 human archetypes and 25+ voice options are present.
    const counts = await app.eval(() => ({
      archetypes:
        document.querySelectorAll("[data-testid=human-archetype-card]")
          .length,
      voices: document.querySelectorAll("[data-testid=swarm-edit-voice] option")
        .length,
    }));
    assertEquals(counts.archetypes, 25);
    assert(counts.voices >= 25, `expected >=25 voices, got ${counts.voices}`);

    // Pick archetype human-12, customize head shape, nose shape, glasses, hat, and voice.
    await app.click(
      '[data-testid=human-archetype-card][data-archetype-id="human-12"]',
    );
    await app.click("[data-testid=human-trait-headShape-square]");
    await app.click("[data-testid=human-trait-noseShape-aquiline]");
    await app.click("[data-testid=human-trait-glasses-aviator]");
    await app.click("[data-testid=human-trait-hat-fedora]");
    await setSelectValue(app, "[data-testid=swarm-edit-voice]", "voice-14");
    await app.click("[data-testid=swarm-edit-save]");

    await waitFor(
      async () => !(await app.exists("[data-testid=swarm-member-editor]")),
      3000,
      "member editor closed after save",
    );

    // Verify notice confirms update and card reflects the new voice badge.
    const updated = await app.eval(() => ({
      notice: document.querySelector("[data-testid=swarm-notice]")?.textContent,
      firstVoice: document.querySelector(
        "[data-testid=swarm-member-card] .swarm-voice-badge",
      )?.textContent,
    }));
    assertStringIncludes(updated.notice ?? "", "Updated");
    assert(Boolean(updated.firstVoice), "voice badge rendered");
  });

  test("enforces single-Leader explicit consent, supports hiring/dismissing, and logs governance audit", async (app) => {
    await openSwarmTile(app);
    await app.click("[data-testid=swarm-quick-template-startup-exec]");
    await waitFor(
      () =>
        app.eval(
          () =>
            document.querySelectorAll("[data-testid=swarm-member-card]")
              .length === 4,
        ),
      4000,
      "4 members rendered",
    );

    // Switch to Governance & Audit tab.
    await app.click("[data-testid=swarm-tab-governance]");
    await waitFor(
      () => app.exists("[data-testid=swarm-governance-pane]"),
      3000,
      "governance pane",
    );

    // Verify consent defaults strictly to OFF.
    const initialConsent = await app.eval(() => {
      const cb = document.querySelector<HTMLInputElement>(
        "[data-testid=swarm-consent-checkbox]",
      );
      return cb?.checked ?? null;
    });
    assertEquals(initialConsent, false);

    // Grant explicit roster consent to the designated Leader.
    await app.click("[data-testid=swarm-consent-checkbox]");
    await waitFor(
      () =>
        app.eval(() =>
          document.querySelector<HTMLInputElement>(
            "[data-testid=swarm-consent-checkbox]",
          )?.checked === true
        ),
      3000,
      "leader consent enabled",
    );

    // Hire a new companion (COO on OpenCode) via "+ Add Companion".
    await app.click("[data-testid=swarm-add-member]");
    await waitFor(
      () => app.exists("[data-testid=swarm-member-editor]"),
      3000,
      "hire editor open",
    );
    await app.click('[data-testid=swarm-role-preset][data-preset-id="coo"]');
    await setInputValue(app, "[data-testid=swarm-edit-name]", "Soren");
    await setSelectValue(app, "[data-testid=swarm-edit-engine]", "opencode");
    await app.click("[data-testid=swarm-edit-save]");

    await waitFor(
      () =>
        app.eval(
          () =>
            document.querySelectorAll("[data-testid=swarm-member-card]")
              .length === 5,
        ),
      4000,
      "5 members after hiring Soren",
    );

    // Dismiss the newly hired companion and confirm roster drops back to 4.
    await app.eval(() => {
      const cards = [...document.querySelectorAll<HTMLElement>(
        "[data-testid=swarm-member-card]",
      )];
      const soren = cards.find((c) =>
        c.querySelector(".swarm-member-name")?.textContent?.trim() === "Soren"
      );
      soren?.querySelector<HTMLElement>("[data-testid=swarm-member-dismiss]")
        ?.click();
    });
    await waitFor(
      () =>
        app.eval(
          () =>
            document.querySelectorAll("[data-testid=swarm-member-card]")
              .length === 4,
        ),
      4000,
      "4 members after dismissing Soren",
    );

    // Verify Governance Audit Log captured template, consent, hire, and dismiss events.
    await app.click("[data-testid=swarm-tab-governance]");
    await waitFor(
      () => app.exists("[data-testid=swarm-audit-log]"),
      3000,
      "audit log visible",
    );
    const actions = await app.eval(() =>
      [...document.querySelectorAll("[data-testid=swarm-audit-row] code")].map(
        (el) => el.textContent?.trim(),
      )
    );
    assert(actions.includes("hire"), `expected hire in ${actions}`);
    assert(actions.includes("dismiss"), `expected dismiss in ${actions}`);
    assert(
      actions.includes("consent-change"),
      `expected consent-change in ${actions}`,
    );
  });

  test("Voice Studio exposes 25 built-in voices, OpenAI TTS, custom voice creation, and Studio Human Face (25) tab", async (app) => {
    await app.openSettings("voice");
    await waitFor(
      () => app.exists("[data-testid=voice-studio]"),
      4000,
      "Voice Studio section in Voice settings",
    );

    // Verify all 25 built-in voices and OpenAI TTS engine option.
    const voiceInfo = await app.eval(() => ({
      builtins: document.querySelectorAll(
        '[data-testid=voice-profile-card][data-builtin="true"]',
      ).length,
      hasOpenAi: Boolean(
        document.querySelector(
          '[data-testid=setting-voice-tts] option[value="openai"]',
        ),
      ),
    }));
    assertEquals(voiceInfo.builtins, 25);
    assert(voiceInfo.hasOpenAi, "OpenAI TTS option present in TTS engine list");

    // Add a custom voice profile and verify it appears and can be deleted.
    await app.click("[data-testid=voice-add-custom-btn]");
    await waitFor(
      () => app.exists("[data-testid=voice-custom-form]"),
      3000,
      "custom voice form open",
    );
    await setInputValue(
      app,
      "[data-testid=custom-voice-name]",
      "Executive Narrator",
    );
    await setSelectValue(app, "[data-testid=custom-voice-provider]", "openai");
    await waitFor(
      () => app.exists("[data-testid=custom-voice-instructions]"),
      3000,
      "OpenAI style instructions field rendered",
    );
    await setInputValue(
      app,
      "[data-testid=custom-voice-instructions]",
      "Calm, composed executive cadence.",
    );
    await app.click("[data-testid=custom-voice-save]");

    await waitFor(
      () =>
        app.eval(() =>
          document.querySelectorAll(
            '[data-testid=voice-profile-card][data-builtin="false"]',
          ).length === 1
        ),
      3000,
      "custom voice card saved",
    );

    // Delete the custom voice cleanly.
    await app.click("[data-testid=voice-profile-delete]");
    await waitFor(
      () =>
        app.eval(() =>
          document.querySelectorAll(
            '[data-testid=voice-profile-card][data-builtin="false"]',
          ).length === 0
        ),
      3000,
      "custom voice removed",
    );

    // Switch to Companion tab, open Companion Studio, and check the "Human Face (25)" creator tab.
    await app.closeSettings();
    await app.openSettings("companion");
    await app.click("[data-testid=companion-studio-open]");
    await waitFor(
      () => app.exists("[data-testid=companion-studio]"),
      3000,
      "Companion Studio open",
    );
    await app.click("[data-testid=cs-tab-human]");
    await waitFor(
      () =>
        app.eval(
          () =>
            document.querySelectorAll(
              "[data-testid=companion-studio] [data-testid=human-archetype-card]",
            ).length === 25,
        ),
      3000,
      "25 human archetypes rendered inside Companion Studio",
    );
    await app.click("[data-testid=cs-close]");
    await app.closeSettings();
  });

  test("enforces org-chart responsibilities, chain-of-command headcount approval, resource semaphores, and Jev boundary checks", async (app) => {
    await openSwarmTile(app);
    await waitFor(
      () => app.exists("[data-testid=swarm-empty-org]"),
      3000,
      "empty org state",
    );

    // Load the denext-engineering template (Elena, Viktor, Priya, Marcus).
    await app.click("[data-testid=swarm-quick-template-denext-engineering]");
    await waitFor(
      () =>
        app.eval(
          () =>
            document.querySelectorAll("[data-testid=swarm-member-card]")
              .length === 4,
        ),
      4000,
      "4 denext-engineering members rendered",
    );

    const roster = await app.eval(() =>
      [...document.querySelectorAll<HTMLElement>(
        "[data-testid=swarm-member-card]",
      )].map((card) => ({
        id: card.dataset.memberId,
        name: card.querySelector(".swarm-member-name")?.textContent?.trim(),
        scopes: [...card.querySelectorAll("[data-testid=swarm-scope-pill]")]
          .map((el) => el.textContent?.trim() ?? ""),
      }))
    );
    assertEquals(
      roster.map((r) => r.name),
      ["Elena", "Viktor", "Priya", "Marcus"],
    );
    const allScopes = roster.flatMap((r) => r.scopes).join(" ");
    assertStringIncludes(allScopes, "Brainwires/denext");
    assertStringIncludes(allScopes, "Brainwires/deno");

    // Select Marcus (Deno Runtime Lead) and run Policy & Boundary Simulator with `deno task test`.
    await app.click(
      '[data-testid=swarm-member-card][data-member-id="runtime-lead"]',
    );
    await app.click("[data-testid=swarm-tab-governance]");
    await waitFor(
      () => app.exists("[data-testid=swarm-jev-card]"),
      3000,
      "Jev & policy simulator card visible",
    );

    await setInputValue(
      app,
      "[data-testid=swarm-policy-test-cmd]",
      "deno task test",
    );
    await app.click("[data-testid=swarm-policy-test-run]");
    await waitFor(
      () => app.exists("[data-testid=swarm-policy-test-result]"),
      4000,
      "policy simulator result rendered",
    );

    const simRes = await app.eval(() => {
      const el = document.querySelector<HTMLElement>(
        "[data-testid=swarm-policy-test-result]",
      );
      return {
        decision: el?.dataset.decision ?? "",
        text: el?.textContent ?? "",
      };
    });
    assertEquals(simRes.decision, "deny");
    assertStringIncludes(simRes.text, "Viktor");
    assertStringIncludes(simRes.text, "Denext Project Manager");

    // Company Resource Semaphores: acquire `full-test-suite` lease for Viktor (1 / 1) and release (0 / 1).
    await app.click(
      '[data-testid=swarm-member-card][data-member-id="denext-pm"]',
    );
    await app.click("[data-testid=swarm-resource-acquire-full-test-suite]");
    await waitFor(
      () =>
        app.eval(() => {
          const pool = document.querySelector<HTMLElement>(
            '[data-testid=swarm-resource-pool][data-pool-id="full-test-suite"]',
          );
          const count = pool?.querySelector(
            "[data-testid=swarm-pool-count-full-test-suite]",
          )?.textContent?.trim();
          const leases = pool?.querySelectorAll(
            "[data-testid=swarm-resource-lease]",
          ).length ?? 0;
          return count === "1 / 1" && leases === 1;
        }),
      4000,
      "full-test-suite lease acquired (1 / 1)",
    );

    const leaseText = await app.eval(() =>
      document.querySelector(
        '[data-testid=swarm-resource-pool][data-pool-id="full-test-suite"] [data-testid=swarm-resource-lease]',
      )?.textContent ?? ""
    );
    assertStringIncludes(leaseText, "Viktor");

    await app.click(
      '[data-testid=swarm-resource-pool][data-pool-id="full-test-suite"] [data-testid=swarm-lease-release]',
    );
    await waitFor(
      () =>
        app.eval(() => {
          const pool = document.querySelector<HTMLElement>(
            '[data-testid=swarm-resource-pool][data-pool-id="full-test-suite"]',
          );
          const count = pool?.querySelector(
            "[data-testid=swarm-pool-count-full-test-suite]",
          )?.textContent?.trim();
          const leases = pool?.querySelectorAll(
            "[data-testid=swarm-resource-lease]",
          ).length ?? 0;
          return count === "0 / 1" && leases === 0;
        }),
      4000,
      "full-test-suite lease released (0 / 1)",
    );

    // Chain-of-Command Headcount Request: submit from Viktor -> Approve & Hire -> roster grows 4 -> 5.
    await app.click("[data-testid=swarm-headcount-new]");
    await waitFor(
      () => app.exists("[data-testid=swarm-headcount-form]"),
      3000,
      "headcount request form open",
    );
    await setSelectValue(app, "[data-testid=swarm-hc-requester]", "denext-pm");
    await setInputValue(app, "[data-testid=swarm-hc-name]", "Devon");
    await setInputValue(
      app,
      "[data-testid=swarm-hc-role]",
      "Deno FFI Specialist",
    );
    await setInputValue(app, "[data-testid=swarm-hc-repos]", "Brainwires/deno");
    await setInputValue(
      app,
      "[data-testid=swarm-hc-justification]",
      "Need dedicated FFI binding specialist for Brainwires/deno",
    );
    await app.click("[data-testid=swarm-hc-submit]");

    await waitFor(
      () =>
        app.exists(
          '[data-testid=swarm-headcount-item][data-status="pending"]',
        ),
      4000,
      "pending headcount request rendered",
    );

    await app.click(
      '[data-testid=swarm-headcount-item][data-status="pending"] [data-testid=swarm-headcount-approve]',
    );
    await waitFor(
      () =>
        app.eval(
          () =>
            document.querySelectorAll("[data-testid=swarm-member-card]")
              .length === 5,
        ),
      4000,
      "roster grows from 4 to 5 after headcount approval",
    );

    const auditActions = await app.eval(() =>
      [...document.querySelectorAll("[data-testid=swarm-audit-row] code")].map(
        (el) => el.textContent?.trim(),
      )
    );
    assert(
      auditActions.includes("headcount-approve"),
      `expected headcount-approve in audit log: ${auditActions}`,
    );

    // Enable Jev System One Semantic Guard toggle and verify it persists cleanly.
    const jevBefore = await app.eval(() =>
      document.querySelector<HTMLInputElement>("[data-testid=swarm-jev-enable]")
        ?.checked ?? null
    );
    assertEquals(jevBefore, false);

    await app.click("[data-testid=swarm-jev-enable]");
    await waitFor(
      () =>
        app.eval(() =>
          document.querySelector<HTMLInputElement>(
            "[data-testid=swarm-jev-enable]",
          )?.checked === true
        ),
      3000,
      "Jev guard enabled",
    );

    // Switch tabs and return to verify persistence.
    await app.click("[data-testid=swarm-tab-feed]");
    await app.click("[data-testid=swarm-tab-governance]");
    await waitFor(
      () =>
        app.eval(() =>
          document.querySelector<HTMLInputElement>(
            "[data-testid=swarm-jev-enable]",
          )?.checked === true
        ),
      3000,
      "Jev guard remains enabled after tab switch",
    );
  });

  test("supports creating, switching, duplicating, renaming, and deleting isolated swarm profiles", async (app) => {
    await openSwarmTile(app);
    await setSelectValue(
      app,
      "[data-testid=swarm-template-select]",
      "startup-exec",
    );
    await app.click("[data-testid=swarm-template-apply]");
    await waitFor(
      () =>
        app.eval(
          () =>
            document.querySelectorAll("[data-testid=swarm-member-card]")
              .length === 4,
        ),
      4000,
      "startup-exec loaded in default profile",
    );

    // Open Swarm Profiles modal and create a second profile from Engineering Organization.
    await app.click("[data-testid=swarm-profiles-btn]");
    await waitFor(
      () => app.exists("[data-testid=swarm-profiles-modal]"),
      3000,
      "profiles modal opened",
    );
    await setInputValue(app, "[data-testid=swarm-new-profile-name]", "Eng Lab");
    await setSelectValue(
      app,
      "[data-testid=swarm-new-profile-source]",
      "template:engineering-org",
    );
    await app.click("[data-testid=swarm-create-profile-submit]");
    await waitFor(
      () =>
        app.eval(
          () =>
            document.querySelectorAll("[data-testid=swarm-member-card]")
              .length === 5,
        ),
      4000,
      "switched to Eng Lab profile (5 members)",
    );

    // Switch back to default profile via header dropdown -> 4 members preserved.
    await setSelectValue(app, "[data-testid=swarm-profile-select]", "default");
    await waitFor(
      () =>
        app.eval(
          () =>
            document.querySelectorAll("[data-testid=swarm-member-card]")
              .length === 4,
        ),
      4000,
      "switched back to default profile (4 members preserved)",
    );

    // Open Profiles modal, rename & delete Eng Lab.
    await app.click("[data-testid=swarm-profiles-btn]");
    await waitFor(
      () => app.exists("[data-testid=swarm-profile-rename-eng-lab]"),
      3000,
      "eng-lab profile row present",
    );
    await app.click("[data-testid=swarm-profile-rename-eng-lab]");
    await setInputValue(
      app,
      "[data-testid=swarm-profile-rename-input]",
      "Eng Lab Renamed",
    );
    await app.click("[data-testid=swarm-profile-rename-save]");
    await waitFor(
      () =>
        app.eval(() =>
          document.querySelector("[data-testid=swarm-profile-row-eng-lab]")
            ?.textContent?.includes("Eng Lab Renamed") ?? false
        ),
      3000,
      "profile renamed",
    );

    await app.click("[data-testid=swarm-profile-delete-eng-lab]");
    await waitFor(
      () =>
        app.eval(() =>
          !document.querySelector("[data-testid=swarm-profile-row-eng-lab]")
        ),
      3000,
      "profile deleted",
    );
  });
});
