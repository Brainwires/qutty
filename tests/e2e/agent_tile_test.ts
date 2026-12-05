// Agent tiles against the demo backend: its scripted Claude Code (lib/agent/demo.ts) goes through
// the real stream-json parser and the real session layer (lib/agent/sessions.ts). Opening one from
// the + menu (its folder question), a prompt and its streamed rows (text, a run of reads, an edit
// that asks for permission, a command, markdown), Allow / Deny / Allow always, expanding a tool
// row (the diff), interrupting, queueing while it works, the Agents panel's groups (Needs you,
// Working, To review), the model picker, renaming, the tile coming back on its session when
// the window does, the prompt box (its size, ↑/↓ history, the history menu, saved prompts), the
// side rail (top, latest, maximize, read aloud), a reply's link following Settings → Links, the
// permission mode in the header (and a question drawn under its tool call), the Changes tab
// (Open in editor, Revert asked first, Accept), presets from Settings in the + menu, avatars, and
// a resumed session's history read from the demo's "Claude Code transcript file", and (both
// backends) the login card with Log in and Retry (the fake login's sign-in page in a web tile, or
// Antigravity's in the system browser, and the card gone as the login exits), the limits banner,
// retry / compaction notices,
// the context meter, the effort pill and the debug info's unknown events. Coding → Antigravity
// runs the demo's ACP agent (lib/agent/acp-demo.ts) through the real ACP client: its rows, its
// permission question, its plan, its own modes switched in the header, its Sandbox, its login
// card and what the client did not know.
//
// E2E_SCREENSHOTS=<dir> saves a picture of a finished turn there.

import { assert, assertEquals } from "@std/assert";
import { type App, suite, waitFor } from "./harness.ts";
import { tileSel } from "./ssh_helpers.ts";
import { linkCalls } from "./link_helpers.ts";
import { goTo, withPages } from "./web_helpers.ts";
import { openAgent, prompt } from "./agent_helpers.ts";
import { pickInSub } from "./launch_helpers.ts";

/** The tile's row types, top to bottom (tool rows as `tool:<name>`, groups as `group`). */
function rowKinds(app: App, id: string): Promise<string[]> {
  return app.eval((s: string) =>
    [
      ...document.querySelectorAll<HTMLElement>(
        `${s} [data-testid=agent-log] > *`,
      ),
    ].map((el) =>
      el.dataset.testid === "agent-tool"
        ? `tool:${el.dataset.tool}`
        : el.dataset.testid === "agent-row"
        ? el.dataset.type ?? "row"
        : el.dataset.testid?.replace(/^agent-/, "") ?? el.className
    ), tileSel(id));
}

/** Agent tile `id`'s menu → Open in terminal: the new terminal tile (not an agent tile). */
async function openInTerminal(app: App, id: string): Promise<string> {
  const before = (await app.tiles()).map((t) => t.id);
  await app.click(`${tileSel(id)} [data-testid=agent-menu]`);
  await app.click("[data-testid=agent-open-terminal]");
  const term = await waitFor(
    async () => {
      const now = (await app.tiles()).map((t) => t.id);
      return now.find((t) => !before.includes(t)) ?? null;
    },
    3000,
    "the terminal tile",
  );
  assert(!(await app.exists(`${tileSel(term)}[data-agent-tile=true]`)));
  return term;
}

/** The `⎿` summary of agent tile `id`'s Edit row. */
function editSummary(app: App, id: string): Promise<string> {
  return app.eval((s: string) =>
    document.querySelector(
      `${s} [data-testid=agent-tool][data-tool=Edit] [data-testid=agent-tool-summary]`,
    )?.textContent ?? "", tileSel(id));
}

/** Wait for agent tile `id`'s open permission question; its buttons are there. */
function waitForQuestion(app: App, id: string): Promise<unknown> {
  return waitFor(
    () => app.exists(`${tileSel(id)} [data-testid=agent-allow]`),
    5000,
    "a permission question",
  );
}

/** Wait for the `n`-th turn footer in tile `id`; its outcome. */
function waitForFooter(app: App, id: string, n = 1): Promise<string> {
  return waitFor(
    () =>
      app.eval(
        (s: string, k: number) => {
          const all = document.querySelectorAll<HTMLElement>(
            `${s} [data-testid=agent-footer]`,
          );
          return all.length >= k ? all[k - 1].dataset.outcome ?? null : null;
        },
        tileSel(id),
        n,
      ),
    8000,
    `turn ${n} to end`,
  );
}

/** The text of the first `sel` inside agent tile `id` (`""` when there is none). */
function textIn(app: App, id: string, sel: string): Promise<string> {
  return app.eval(
    (s: string) => document.querySelector(s)?.textContent ?? "",
    `${tileSel(id)} ${sel}`,
  );
}

/** The notice rows' topics in agent tile `id`, top to bottom. */
function noticeTopics(app: App, id: string): Promise<string[]> {
  return app.eval(
    (s: string) =>
      [
        ...document.querySelectorAll<HTMLElement>(
          `${s} [data-testid=agent-row][data-type=notice]`,
        ),
      ].map((e) => e.dataset.topic ?? ""),
    tileSel(id),
  );
}

/** A `login` prompt on agent tile `id`: the backend is logged out, its card shows. */
async function showLoginCard(app: App, id: string): Promise<void> {
  await prompt(app, id, "login please");
  await waitFor(
    () => app.exists(`${tileSel(id)} [data-testid=agent-auth]`),
    5000,
    "the login card",
  );
  assertEquals(await waitForFooter(app, id), "failed");
}

/**
 * The login card's Log in on agent tile `id` (a Claude Code tile, logged out): the fake
 * `claude auth login` "opens a URL" ($BROWSER, or its printed link) in a web tile. That web tile
 * (showing the demo's sign-in page) and the login terminal tile.
 */
async function loginInWebTile(
  app: App,
  id: string,
): Promise<{ web: string; term: string }> {
  await showLoginCard(app, id);
  const before = (await app.tiles()).map((t) => t.id);
  await app.click(`${tileSel(id)} [data-testid=agent-login]`);
  const web = await waitFor(
    () =>
      app.eval(() =>
        document.querySelector<HTMLElement>(
          "[data-testid=tile][data-web=true]",
        )?.dataset.id ?? null
      ),
    5000,
    "the sign-in web tile",
  );
  const address = await app.eval(
    (sel: string) => document.querySelector<HTMLInputElement>(sel)!.value,
    `${tileSel(web)} [data-testid=web-address]`,
  );
  assert(address.includes("/demo-login/claude"), address);
  const term = (await app.tiles()).map((t) => t.id).find((t) =>
    !before.includes(t) && t !== web
  );
  assert(term, "the login terminal tile");
  return { web, term };
}

/**
 * The login card's round trip on agent tile `id`: a `login` prompt finds the backend logged out
 * (the card, no error row), Log in opens a terminal tile (the CLI's own login), Retry sends the
 * message again and the card goes. `webTile`: the login opens its sign-in page in a web tile
 * (Claude Code), waited for before Retry so the tiles have settled where the click lands.
 */
async function loginRoundTrip(
  app: App,
  id: string,
  webTile = false,
): Promise<void> {
  await prompt(app, id, "login please");
  await waitFor(
    () => app.exists(`${tileSel(id)} [data-testid=agent-auth]`),
    5000,
    "the login card",
  );
  assertEquals(await waitForFooter(app, id), "failed");
  assert(
    !(await app.exists(
      `${tileSel(id)} [data-testid=agent-row][data-type=error]`,
    )),
  );
  assert(
    (await textIn(app, id, "[data-testid=agent-auth]")).includes(
      "Not logged in",
    ),
  );
  const before = (await app.tiles()).map((t) => t.id);
  await app.click(`${tileSel(id)} [data-testid=agent-login]`);
  const term = await waitFor(
    async () =>
      (await app.tiles()).map((t) => t.id).find((t) => !before.includes(t)) ??
        null,
    3000,
    "the login terminal tile",
  );
  assert(!(await app.exists(`${tileSel(term)}[data-agent-tile=true]`)));
  if (webTile) {
    await waitFor(
      async () =>
        (await app.attr(
          `${tileSel(id)} [data-testid=agent-auth]`,
          "data-login",
        )) ===
          "tile",
      5000,
      "the sign-in web tile",
    );
    await app.settle();
  }
  await app.click(`${tileSel(id)} [data-testid=agent-retry]`);
  assertEquals(await waitForFooter(app, id, 2), "done");
  await waitFor(
    async () => !(await app.exists(`${tileSel(id)} [data-testid=agent-auth]`)),
    3000,
    "the login card gone",
  );
  const users = await app.eval(
    (s: string) =>
      [...document.querySelectorAll(`${s} .agent-user-text`)].map((e) =>
        e.textContent
      ),
    tileSel(id),
  );
  assertEquals(users, ["login please", "login please"]);
}

/**
 * The limits turn on agent tile `id`: the banner (a weekly limit), the retry and compaction
 * notices, the context meter, and the debug info naming the event the adapter did not know.
 */
async function limitsTurn(
  app: App,
  id: string,
  expect: { percent: number; unknown: string; topics: string[] },
): Promise<void> {
  await prompt(app, id, "limits");
  assertEquals(await waitForFooter(app, id), "done");
  const banner = await textIn(app, id, "[data-testid=agent-banner]");
  assert(
    banner.startsWith(`You've used ${expect.percent}% of your weekly limit`),
    banner,
  );
  assert(banner.includes("· resets "), banner);
  assertEquals(
    await app.attr(`${tileSel(id)} [data-testid=agent-banner]`, "data-tone"),
    "warning",
  );
  assertEquals(await noticeTopics(app, id), expect.topics);
  const ctx = await textIn(app, id, "[data-testid=agent-context]");
  assert(/^Context \d+%$/.test(ctx), ctx);
  await app.click(`${tileSel(id)} [data-testid=agent-menu]`);
  await app.click("[data-testid=agent-debug]");
  const unknown = await app.eval(
    () =>
      document.querySelector("[data-testid=agent-debug-unknown]")
        ?.textContent ?? "",
  );
  assert(unknown.includes(`${expect.unknown} ×1`), unknown);
  await app.press("Escape");
}

/** The Agents panel's groups: `{ group: [tile ids] }`. */
async function panelGroups(app: App): Promise<Record<string, string[]>> {
  if (!(await app.exists("[data-testid=agents-menu]"))) {
    await app.click("[data-testid=bar-agents]");
  }
  const groups = await app.eval(() => {
    const out: Record<string, string[]> = {};
    for (
      const g of document.querySelectorAll<HTMLElement>(
        "[data-testid=agents-group]",
      )
    ) {
      out[g.dataset.group!] = [
        ...g.querySelectorAll<HTMLElement>("[data-testid=agents-item]"),
      ].map((i) => i.dataset.id!);
    }
    return out;
  });
  await app.press("Escape");
  return groups;
}

suite("agent tile", (test) => {
  test("+ menu → Coding → Antigravity: its ACP session streams rows, asks, applies the change", async (app) => {
    const id = await openAgent(
      app,
      "~/project",
      "launch-agent-chat-antigravity",
    );
    assertEquals(
      await app.attr(`${tileSel(id)} [data-testid=agent-name]`, "value"),
      "antigravity",
    );
    assertEquals(
      await textIn(app, id, "[data-testid=agent-backend]"),
      "Antigravity",
    );
    await prompt(app, id, "change the greeting in notes.md");
    await waitForQuestion(app, id);
    // The question shows the edit's diff, and "Allow always" says what Qutty would remember.
    const preview = await textIn(app, id, ".agent-perm-preview");
    assert(preview.includes("+goodbye from a file"), preview);
    assertEquals(
      await textIn(app, id, "[data-testid=agent-allow-always]"),
      "Always allow edits to notes.md",
    );
    await app.click(`${tileSel(id)} [data-testid=agent-allow]`);
    assertEquals(await waitForFooter(app, id), "done");
    const kinds = await rowKinds(app, id);
    assertEquals(kinds.slice(0, 3), ["user", "thinking", "text"]);
    assert(
      kinds.includes("tool:Read") && kinds.includes("tool:Edit") &&
        kinds.includes("tool:Bash"),
      `${kinds}`,
    );
    const sum = await editSummary(app, id);
    assert(sum.includes("Applied 1-line change"), sum);
    // Its plan: a line when it started, another when it was done.
    assertEquals(await noticeTopics(app, id), ["plan", "plan"]);
    // The model picker lists the session's own models; the context meter shows its usage.
    await app.click(`${tileSel(id)} [data-testid=agent-model]`);
    const models = await app.eval(() =>
      [
        ...document.querySelectorAll<HTMLElement>(
          "[data-testid=agent-models] [data-model]",
        ),
      ].map((b) => b.dataset.model)
    );
    assertEquals(models, ["", "gemini-demo-pro", "gemini-demo-flash"]);
    await app.press("Escape");
    const ctx = await textIn(app, id, "[data-testid=agent-context]");
    assert(/^Context \d+%$/.test(ctx), ctx);
    // Open in terminal: `agy --conversation <id>` in a terminal tile.
    await openInTerminal(app, id);
  });

  test("Antigravity: the agent's own modes in the header switch without a restart; the effort; Sandbox", async (app) => {
    const id = await openAgent(
      app,
      "~/project",
      "launch-agent-chat-antigravity",
    );
    const mode = `${tileSel(id)} [data-testid=agent-mode]`;
    const modes = () =>
      app.eval(() =>
        [
          ...document.querySelectorAll<HTMLElement>(
            "[data-testid=agent-modes] [data-mode]",
          ),
        ].map((b) => b.dataset.mode)
      );
    // Before the agent runs: its usual modes, not Claude Code's.
    assertEquals(await app.attr(mode, "data-mode"), "default");
    await app.click(mode);
    assertEquals(await modes(), ["default", "accept-edits", "plan", "auto"]);
    await app.press("Escape");
    // A turn starts the session: the modes are the ones it listed (its names).
    await prompt(app, id, "hello");
    assertEquals(await waitForFooter(app, id), "done");
    await app.click(mode);
    assertEquals(await modes(), ["default", "accept-edits", "plan", "auto"]);
    await app.click("[data-testid=agent-modes] [data-mode=accept-edits]");
    await waitFor(
      async () => (await app.attr(mode, "data-mode")) === "accept-edits",
      3000,
      "mode: accept-edits",
    );
    assertEquals(
      (await textIn(app, id, "[data-testid=agent-mode]")).trim(),
      "Accept Edits",
    );
    // In accept-edits the agent edits without asking.
    await prompt(app, id, "change the greeting");
    assertEquals(await waitForFooter(app, id, 2), "done");
    assertEquals(
      await app.count(`${tileSel(id)} [data-testid=agent-permission]`),
      0,
    );
    assertEquals(
      await app.attr(
        `${tileSel(id)} [data-testid=agent-tool][data-tool=Edit]`,
        "data-status",
      ),
      "done",
    );
    // The effort pill: the thinking levels the session listed.
    await app.click(`${tileSel(id)} [data-testid=agent-effort]`);
    const efforts = await app.eval(() =>
      [
        ...document.querySelectorAll<HTMLElement>(
          "[data-testid=agent-efforts] [data-effort]",
        ),
      ].map((b) => b.dataset.effort)
    );
    assertEquals(efforts, ["", "low", "medium", "high"]);
    await app.click("[data-testid=agent-efforts] [data-effort=high]");
    await waitFor(
      async () =>
        (await app.attr(
          `${tileSel(id)} [data-testid=agent-effort]`,
          "data-effort",
        )) === "high",
      3000,
      "effort: high",
    );
    // Sandbox in the menu: off, then on (the agent starts over with it), and it keeps its mode.
    const sandbox = "[data-testid=agent-sandbox]";
    await app.click(`${tileSel(id)} [data-testid=agent-menu]`);
    assertEquals(await app.attr(sandbox, "aria-checked"), "false");
    await app.click(sandbox);
    await app.click(`${tileSel(id)} [data-testid=agent-menu]`);
    await waitFor(
      async () => (await app.attr(sandbox, "aria-checked")) === "true",
      3000,
      "Sandbox on",
    );
    await app.press("Escape");
    await prompt(app, id, "hello");
    assertEquals(await waitForFooter(app, id, 3), "done");
    assertEquals(await app.attr(mode, "data-mode"), "accept-edits");
  });

  test("Antigravity not logged in: the same card and Retry", async (app) => {
    const id = await openAgent(
      app,
      "~/project",
      "launch-agent-chat-antigravity",
    );
    await loginRoundTrip(app, id);
  });

  test("Antigravity: what the ACP client did not know, and the slash commands, in the debug info", async (app) => {
    const id = await openAgent(
      app,
      "~/project",
      "launch-agent-chat-antigravity",
    );
    await prompt(app, id, "limits");
    assertEquals(await waitForFooter(app, id), "done");
    await app.click(`${tileSel(id)} [data-testid=agent-menu]`);
    await app.click("[data-testid=agent-debug]");
    const text = (sel: string) =>
      app.eval(
        (s: string) => document.querySelector(s)?.textContent ?? "",
        sel,
      );
    const unknown = await text("[data-testid=agent-debug-unknown]");
    assert(unknown.includes("session/update future_update ×1"), unknown);
    assert(unknown.includes("x/future_request ×1"), unknown);
    const commands = await text("[data-testid=agent-debug-commands]");
    assert(commands.includes("/plan /compact"), commands);
    await app.press("Escape");
  });

  test("+ menu → Coding → Codex: its JSON-RPC session streams rows, asks, applies the change", async (app) => {
    const id = await openAgent(app, "~/project", "launch-agent-chat-codex");
    assertEquals(
      await app.attr(`${tileSel(id)} [data-testid=agent-name]`, "value"),
      "codex",
    );
    await prompt(app, id, "change the greeting in notes.md");
    await waitForQuestion(app, id);
    await app.click(`${tileSel(id)} [data-testid=agent-allow]`);
    assertEquals(await waitForFooter(app, id), "done");
    const kinds = await rowKinds(app, id);
    assertEquals(kinds.slice(0, 3), ["user", "thinking", "text"]);
    assert(
      kinds.includes("tool:Read") && kinds.includes("tool:Edit") &&
        kinds.includes("tool:Bash"),
      `${kinds}`,
    );
    const sum = await editSummary(app, id);
    assert(sum.includes("Applied 1-line change"), sum);
    // The model picker lists Codex's own models (its `model/list`), not Claude Code's aliases.
    await app.click(`${tileSel(id)} [data-testid=agent-model]`);
    const models = await app.eval(() =>
      [
        ...document.querySelectorAll<HTMLElement>(
          "[data-testid=agent-models] [data-model]",
        ),
      ].map((b) => b.dataset.model)
    );
    assertEquals(models, ["", "gpt-demo", "gpt-demo-mini"]);
    await app.press("Escape");
    // Open in terminal: `codex resume <thread>` in a terminal tile.
    await openInTerminal(app, id);
  });

  test("+ menu → a chat tile; a prompt streams rows; Allow applies the edit", async (app) => {
    const id = await openAgent(app);
    assertEquals(
      await app.attr(`${tileSel(id)} [data-testid=agent-name]`, "value"),
      "claude",
    );
    await prompt(app, id, "change the greeting in notes.md");
    // The user's row, then the stream up to the question.
    await waitForQuestion(app, id);
    assertEquals(
      await app.attr(`${tileSel(id)} [data-testid=agent-dot]`, "data-group"),
      "needs",
    );
    // The bar's Agents button counts it.
    assertEquals(await app.attr("[data-testid=bar-agents]", "data-needs"), "1");
    const before = await rowKinds(app, id);
    assertEquals(before.slice(0, 3), ["user", "thinking", "text"]);
    assert(before.includes("group"), `reads grouped: ${before}`);
    await app.click(`${tileSel(id)} [data-testid=agent-allow]`);
    assertEquals(await waitForFooter(app, id), "done");
    const kinds = await rowKinds(app, id);
    assert(
      kinds.includes("tool:Edit") && kinds.includes("tool:Bash"),
      `${kinds}`,
    );
    assertEquals(
      await app.attr(
        `${tileSel(id)} [data-testid=agent-permission]`,
        "data-decision",
      ),
      "allow",
    );
    // The edit's ⎿ summary, and its diff once expanded.
    const sum = await editSummary(app, id);
    assert(sum.includes("Applied 1-line change"), sum);
    await app.click(
      `${
        tileSel(id)
      } [data-testid=agent-tool][data-tool=Edit] [data-testid=agent-tool-head]`,
    );
    const diff = await waitFor(
      () =>
        app.eval(
          (s: string) =>
            [...document.querySelectorAll(
              `${s} [data-testid=agent-diff] .diff-line`,
            )]
              .map((l) => l.className.split(" ")[1]).join(" ") || null,
          tileSel(id),
        ),
      3000,
      "the diff",
    );
    assertEquals(diff, "diff-hunk diff-del diff-add diff-ctx");
    // The answer's markdown: a heading, a list, a highlighted code block, a link.
    const md = await app.eval((s: string) => {
      const last = [...document.querySelectorAll(`${s} .agent-text`)].at(-1)!;
      return {
        h: !!last.querySelector(".md-h"),
        li: last.querySelectorAll(".md-li").length,
        kw: !!last.querySelector(".md-pre .hl-kw"),
        link: last.querySelector(".md-link")?.getAttribute("href") ?? null,
      };
    }, tileSel(id));
    assertEquals(md, {
      h: true,
      li: 2,
      kw: true,
      link: "https://example.com/docs",
    });
    // The footer's speed and time.
    const footer = await app.eval(
      (s: string) =>
        document.querySelector(`${s} [data-testid=agent-footer]`)!.textContent!,
      tileSel(id),
    );
    assert(/^done · [\d,]+ tok\/s · [\d,]+ tok · [\d.]+s/.test(footer), footer);
    // Idle and focused: nothing to review.
    assertEquals(
      await app.attr(`${tileSel(id)} [data-testid=agent-dot]`, "data-group"),
      "idle",
    );
    const shots = Deno.env.get("E2E_SCREENSHOTS");
    if (shots) await app.screenshot(`${shots}/agent-tile-turn.png`);
  });

  test("not logged in: the login card, Log in opens the CLI's login in a terminal tile, Retry", async (app) => {
    const id = await openAgent(app);
    await loginRoundTrip(app, id, true);
  });

  test("Log in: the sign-in page in a web tile; the login exits and the card goes, no message sent", async (app) => {
    const id = await openAgent(app);
    const { web, term } = await loginInWebTile(app, id);
    assert(await app.exists(`${tileSel(web)} [data-testid=web-login]`));
    // While it runs the card offers the system browser instead, not a second login.
    await waitFor(
      () => app.exists(`${tileSel(id)} [data-testid=agent-login-system]`),
      3000,
      "Open in system browser instead",
    );
    assert(!(await app.exists(`${tileSel(id)} [data-testid=agent-login]`)));
    // The browser "finishes": the login exits 0, its web tile closes, the card goes at once.
    await app.typeInTerminal(term, "\n");
    await waitFor(
      async () =>
        !(await app.exists(`${tileSel(id)} [data-testid=agent-auth]`)),
      5000,
      "the login card gone",
    );
    await waitFor(
      async () => !(await app.exists(tileSel(web))),
      3000,
      "the sign-in web tile closed",
    );
    const users = await app.eval(
      (s: string) =>
        [...document.querySelectorAll(`${s} .agent-user-text`)].map((e) =>
          e.textContent
        ),
      tileSel(id),
    );
    assertEquals(users, ["login please"]);
  });

  test("Log in: on Google's sign-in the login bar offers the browser; it opens the original URL", async (app) => {
    const id = await openAgent(app);
    const { web, term } = await loginInWebTile(app, id);
    const bar = `${tileSel(web)} [data-testid=web-login]`;
    // On the CLI's own page: the plain bar, no offer.
    assertEquals(await app.attr(bar, "data-provider"), null);
    assert(
      !(await app.exists(`${tileSel(web)} [data-testid=web-login-handoff]`)),
    );
    // "Continue with Google": the login tile goes to Google's sign-in. (The demo's page cannot
    // navigate itself where the browser engine can see it, so the tile is sent there; the bar
    // reads the tile's URL either way.)
    await goTo(
      app,
      web,
      "https://accounts.google.com/o/oauth2/v2/auth?client_id=demo&redirect_uri=https%3A%2F%2Fclaude.ai%2Fcallback",
    );
    await waitFor(
      async () => (await app.attr(bar, "data-provider")) === "Google",
      3000,
      "the browser offer on Google's sign-in",
    );
    // Offered, never automatic: the tile stays until the button.
    assert(await app.exists(tileSel(web)), "the web tile stays");
    const links = (await linkCalls(app)).length;
    await app.click(`${tileSel(web)} [data-testid=web-login-handoff]`);
    // The login's own sign-in page (its localhost callback) opens in the system browser.
    const opened = await waitFor(
      async () =>
        (await linkCalls(app)).slice(links).find((c) => c.kind === "url") ??
          null,
      5000,
      "the original sign-in page in the system browser",
    );
    const sent = new URL(String(opened.url));
    assertEquals(sent.pathname, "/demo-login/claude");
    assertEquals(
      sent.searchParams.get("redirect_uri"),
      "http://localhost:9/callback",
    );
    // The web tile closes; the login terminal keeps waiting; the card says where it went.
    await waitFor(
      async () => !(await app.exists(tileSel(web))),
      3000,
      "the sign-in web tile closed",
    );
    assert(await app.exists(tileSel(term)), "the login tile still runs");
    await waitFor(
      () => app.exists(`${tileSel(id)} [data-testid=agent-login-handoff]`),
      3000,
      "the handoff notice",
    );
    assertEquals(
      (await textIn(app, id, "[data-testid=agent-login-handoff]")).trim(),
      "Google sign-in continues in your browser",
    );
    // The browser "finishes": the localhost callback ends the login, the card goes.
    await app.typeInTerminal(term, "\n");
    await waitFor(
      async () =>
        !(await app.exists(`${tileSel(id)} [data-testid=agent-auth]`)),
      5000,
      "the login card gone",
    );
  });

  test("Antigravity Log in: the system browser (Google), and the card goes when it exits", async (app) => {
    const id = await openAgent(
      app,
      "~/project",
      "launch-agent-chat-antigravity",
    );
    await showLoginCard(app, id);
    // Google only: no "web tile" choice on the card.
    assert(
      !(await app.exists(`${tileSel(id)} [data-testid=agent-login-system]`)),
    );
    const before = (await app.tiles()).map((t) => t.id);
    await app.click(`${tileSel(id)} [data-testid=agent-login]`);
    const opened = await waitFor(
      async () =>
        (await linkCalls(app)).find((c) =>
          c.kind === "url" &&
          String(c.url).startsWith("https://accounts.google.com/")
        ) ?? null,
      5000,
      "the Google sign-in link in the system browser",
    );
    assert(opened);
    assert(!(await app.exists("[data-testid=tile][data-web=true]")));
    const term = (await app.tiles()).map((t) => t.id).find((t) =>
      !before.includes(t)
    );
    assert(term, "the login terminal tile");
    await app.typeInTerminal(term, "\n");
    await waitFor(
      async () =>
        !(await app.exists(`${tileSel(id)} [data-testid=agent-auth]`)),
      5000,
      "the login card gone",
    );
  });

  test("Codex not logged in: the same card and Retry", async (app) => {
    const id = await openAgent(app, "~/project", "launch-agent-chat-codex");
    await loginRoundTrip(app, id);
  });

  test("limits: the banner, retry and compaction notices, the context meter, the debug info", async (app) => {
    const id = await openAgent(app);
    await limitsTurn(app, id, {
      percent: 90,
      unknown: "future_event",
      topics: ["retry", "compact"],
    });
    // The effort pill: Claude Code's levels; picking one restarts the session with it.
    await app.click(`${tileSel(id)} [data-testid=agent-effort]`);
    const efforts = await app.eval(() =>
      [
        ...document.querySelectorAll<HTMLElement>(
          "[data-testid=agent-efforts] [data-effort]",
        ),
      ].map((b) => b.dataset.effort)
    );
    assertEquals(efforts, ["", "low", "medium", "high", "xhigh", "max"]);
    await app.click("[data-testid=agent-efforts] [data-effort=high]");
    await waitFor(
      async () =>
        (await app.attr(
          `${tileSel(id)} [data-testid=agent-effort]`,
          "data-effort",
        )) === "high",
      3000,
      "effort: high",
    );
  });

  test("Codex limits: the banner, notices, the context meter, the debug info", async (app) => {
    const id = await openAgent(app, "~/project", "launch-agent-chat-codex");
    await limitsTurn(app, id, {
      percent: 91,
      unknown: "thread/futureThing",
      topics: ["retry", "compact", "warning"],
    });
  });

  test("Deny refuses the edit; Allow always is not asked again", async (app) => {
    const id = await openAgent(app);
    await prompt(app, id, "edit the notes");
    await waitForQuestion(app, id);
    // "Allow always" says what it remembers: this file, not every edit.
    assertEquals(
      await textIn(app, id, "[data-testid=agent-allow-always]"),
      "Always allow edits to notes.md",
    );
    await app.click(`${tileSel(id)} [data-testid=agent-deny]`);
    assertEquals(await waitForFooter(app, id), "done");
    assertEquals(
      await app.attr(
        `${tileSel(id)} [data-testid=agent-tool][data-tool=Edit]`,
        "data-status",
      ),
      "denied",
    );
    await prompt(app, id, "try again");
    await waitFor(
      () =>
        app.count(`${tileSel(id)} [data-testid=agent-allow]`).then((n) =>
          n === 1
        ),
      5000,
      "the second question",
    );
    await app.click(`${tileSel(id)} [data-testid=agent-allow-always]`);
    assertEquals(await waitForFooter(app, id, 2), "done");
    await prompt(app, id, "and once more");
    assertEquals(await waitForFooter(app, id, 3), "done");
    // Three turns, two questions: the third edit ran without asking.
    assertEquals(
      await app.count(`${tileSel(id)} [data-testid=agent-permission]`),
      2,
    );
    const edits = await app.eval(
      (s: string) =>
        [...document.querySelectorAll<HTMLElement>(
          `${s} [data-testid=agent-tool][data-tool=Edit]`,
        )].map((e) => e.dataset.status),
      tileSel(id),
    );
    assertEquals(edits, ["denied", "done", "done"]);
  });

  test("Escape interrupts a turn; the queue stays (edited, one removed) until Send now", async (app) => {
    const id = await openAgent(app);
    await prompt(app, id, "slow job");
    await waitFor(
      () => app.exists(`${tileSel(id)} [data-testid=agent-working]`),
      3000,
      "working",
    );
    assertEquals(
      await app.attr(`${tileSel(id)} [data-testid=agent-dot]`, "data-group"),
      "working",
    );
    // Typed while it works: queued, not sent.
    await prompt(app, id, "hello after");
    await prompt(app, id, "hello extra");
    const queue = `${tileSel(id)} [data-testid=agent-queue]`;
    const queued = () =>
      app.eval(
        (s: string) =>
          [...document.querySelectorAll(`${s} .agent-queued-text`)].map((e) =>
            e.textContent
          ),
        queue,
      );
    await waitFor(
      async () => (await queued()).length === 2,
      3000,
      "the queue",
    );
    assert(await app.exists(`${tileSel(id)} [data-testid=agent-stop]`));
    // Edit the first before it goes, remove the second.
    await app.click(`${queue} [data-testid=agent-queued-edit]`);
    await app.eval((s: string) => {
      const el = document.querySelector<HTMLTextAreaElement>(s)!;
      el.value = "hello edited";
      el.dispatchEvent(new Event("input", { bubbles: true }));
    }, `${queue} [data-testid=agent-queued-input]`);
    await app.click(`${queue} [data-testid=agent-queued-save]`);
    await waitFor(
      async () => (await queued())[0] === "hello edited",
      3000,
      "the edited message",
    );
    await app.click(
      `${queue} [data-testid=agent-queued]:nth-child(2) [data-testid=agent-queued-remove]`,
    );
    await waitFor(
      async () => (await queued()).length === 1,
      3000,
      "one message left",
    );
    await app.eval((s: string) => {
      document.querySelector<HTMLTextAreaElement>(s)!.focus();
    }, `${tileSel(id)} [data-testid=agent-input]`);
    await app.press("Escape");
    assertEquals(await waitForFooter(app, id), "interrupted");
    // The interrupt kept the queue, paused: nothing else ran.
    await waitFor(
      async () => (await app.attr(queue, "data-paused")) === "true",
      3000,
      "the paused queue",
    );
    const kinds = await rowKinds(app, id);
    assert(kinds.includes("notice"), `${kinds}`);
    assertEquals(kinds.filter((k) => k === "user").length, 1);
    // Send now: it goes.
    await app.click(`${tileSel(id)} [data-testid=agent-queue-send]`);
    assertEquals(await waitForFooter(app, id, 2), "done");
    assert(!(await app.exists(queue)));
    // A queued message runs once the turn ends on its own.
    await prompt(app, id, "hello one");
    await prompt(app, id, "hello two");
    assertEquals(await waitForFooter(app, id, 4), "done");
    const users = await app.eval(
      (s: string) =>
        [...document.querySelectorAll(`${s} .agent-user-text`)].map((e) =>
          e.textContent
        ),
      tileSel(id),
    );
    assertEquals(users, [
      "slow job",
      "hello edited",
      "hello one",
      "hello two",
    ]);
  });

  test("a question card: an option, a multiple choice with Other, Answer; the agent hears it", async (app) => {
    const id = await openAgent(app);
    await prompt(app, id, "ask me a question");
    const card = `${tileSel(id)} [data-testid=agent-question]`;
    await waitFor(
      () => app.exists(`${card}.is-open`),
      5000,
      "the question card",
    );
    // It waits for the user: Needs you.
    assertEquals(
      await app.attr(`${tileSel(id)} [data-testid=agent-dot]`, "data-group"),
      "needs",
    );
    const q = (n: number) => `${card} fieldset:nth-of-type(${n})`;
    // Answer stays off until every question has an answer.
    await app.click(`${q(1)} [data-label=goodbye]`);
    assert(
      await app.eval(
        (s: string) => document.querySelector<HTMLButtonElement>(s)!.disabled,
        `${card} [data-testid=agent-question-submit]`,
      ),
    );
    await app.click(`${q(2)} [data-label="notes.md"]`);
    await app.click(`${q(2)} [data-testid=agent-question-other]`);
    await app.page.keyboard.type("CHANGELOG.md");
    await app.click(`${card} [data-testid=agent-question-submit]`);
    assertEquals(await waitForFooter(app, id), "done");
    assertEquals(await app.attr(card, "data-decision"), "allow");
    const done = await app.eval(
      (s: string) =>
        [...document.querySelectorAll(`${s} [data-testid=agent-question-done]`)]
          .map((e) => e.textContent?.replace(/^\W+/, "").trim()),
      card,
    );
    assertEquals(done, ["goodbye", "notes.md, CHANGELOG.md"]);
    const reply = await app.eval(
      (s: string) =>
        [...document.querySelectorAll(`${s} .agent-text`)].at(-1)
          ?.textContent ?? "",
      tileSel(id),
    );
    assert(
      reply.includes('"Which files should I touch?"="notes.md, CHANGELOG.md"'),
      reply,
    );
  });

  test("a plan card: the plan as markdown; Approve + accept edits; the header's mode follows", async (app) => {
    const id = await openAgent(app);
    const mode = `${tileSel(id)} [data-testid=agent-mode]`;
    await app.click(mode);
    await app.click(`[data-testid=agent-modes] [data-mode=plan]`);
    await waitFor(
      async () => (await app.attr(mode, "data-mode")) === "plan",
      3000,
      "plan mode",
    );
    await prompt(app, id, "propose a change");
    const card = `${tileSel(id)} [data-testid=agent-plan]`;
    await waitFor(
      () => app.exists(`${card} [data-testid=agent-plan-approve-edits]`),
      5000,
      "the plan card",
    );
    assert(await app.exists(`${card} [data-testid=agent-plan-body] .md-h`));
    assertEquals(
      await app.eval(
        (s: string) => document.querySelectorAll(s).length,
        `${card} [data-testid=agent-plan-body] .md-li`,
      ),
      3,
    );
    await app.click(`${card} [data-testid=agent-plan-approve-edits]`);
    assertEquals(await waitForFooter(app, id), "done");
    assertEquals(await app.attr(card, "data-decision"), "allow");
    assert(
      (await textIn(app, id, "[data-testid=agent-plan-done]")).includes(
        "Approved (accept edits)",
      ),
    );
    // Claude Code left plan mode: the header says so (no restart).
    await waitFor(
      async () => (await app.attr(mode, "data-mode")) === "acceptEdits",
      3000,
      "the header in accept edits",
    );
  });

  test("the checklist: TodoWrite's steps in a sticky panel over the transcript; it collapses", async (app) => {
    const id = await openAgent(app);
    await prompt(app, id, "work through the todo list");
    const panel = `${tileSel(id)} [data-testid=agent-todos]`;
    await waitFor(() => app.exists(panel), 5000, "the checklist");
    assertEquals(await waitForFooter(app, id), "done");
    assertEquals(
      [await app.attr(panel, "data-done"), await app.attr(panel, "data-total")],
      ["3", "3"],
    );
    const marks = await app.eval(
      (s: string) =>
        [...document.querySelectorAll<HTMLElement>(
          `${s} [data-testid=agent-todo]`,
        )]
          .map((e) => e.dataset.status),
      panel,
    );
    assertEquals(marks, ["completed", "completed", "completed"]);
    // Each TodoWrite is a compact row: how far it had got, not raw JSON.
    const rows = await app.eval(
      (s: string) =>
        [
          ...document.querySelectorAll(
            `${s} [data-testid=agent-tool][data-tool=TodoWrite] .agent-tool-arg`,
          ),
        ].map((e) => e.textContent),
      tileSel(id),
    );
    assertEquals(rows, [
      "(0/3 done · Reading notes.md)",
      "(1/3 done · Changing the greeting)",
      "(2/3 done · Checking the diff)",
      "(3/3 done)",
    ]);
    // Collapsed: the count and nothing else.
    await app.click(`${panel} [data-testid=agent-todos-head]`);
    assertEquals(await app.attr(panel, "data-open"), null);
    assert(!(await app.exists(`${panel} [data-testid=agent-todo]`)));
    // The first TodoWrite row expands to the list as it was then.
    const head = `${
      tileSel(id)
    } [data-testid=agent-tool][data-tool=TodoWrite] [data-testid=agent-tool-head]`;
    await app.eval((s: string) => {
      document.querySelector(s)!.scrollIntoView({ block: "center" });
    }, head);
    await app.click(head);
    await waitFor(
      () =>
        app.exists(
          `${
            tileSel(id)
          } [data-testid=agent-tool][data-tool=TodoWrite] [data-testid=agent-todo][data-status=in_progress]`,
        ),
      3000,
      "the first row's snapshot",
    );
  });

  test("a subagent: its work nested under the Task, collapsed to how many tools; expanded", async (app) => {
    const id = await openAgent(app);
    await prompt(app, id, "use a subagent");
    assertEquals(await waitForFooter(app, id), "done");
    const task = `${tileSel(id)} [data-testid=agent-subagent]`;
    assertEquals(await app.attr(task, "data-status"), "done");
    assertEquals(
      (await textIn(app, id, "[data-testid=agent-subagent-progress]"))
        .replace(/^\W+/, "").trim(),
      "1 tool",
    );
    // The subagent's rows are not in the transcript's own list.
    const kinds = await rowKinds(app, id);
    assert(!kinds.includes("tool:Read"), `${kinds}`);
    assert(!(await app.exists(`${task} [data-testid=agent-subagent-log]`)));
    await app.click(`${task} [data-testid=agent-subagent-head]`);
    const log = `${task} [data-testid=agent-subagent-log]`;
    await waitFor(() => app.exists(log), 3000, "the subagent's work");
    assert(await app.exists(`${log} [data-testid=agent-tool][data-tool=Read]`));
    assert(await app.exists(`${log} [data-type=thinking]`));
    const said = await app.eval(
      (s: string) =>
        [...document.querySelectorAll(`${s} .agent-text`)].map((e) =>
          e.textContent?.replace(/^●\s*/, "").trim()
        ),
      log,
    );
    assertEquals(said, ["Reading notes.md.", "notes.md has 2 lines."]);
  });

  test("the Agents panel: Needs you, Working, To review; a click focuses", async (app) => {
    const terminal = (await app.focusedId())!;
    const a = await openAgent(app);
    await prompt(app, a, "edit please");
    await waitForQuestion(app, a);
    const b = await openAgent(app);
    await prompt(app, b, "slow plan");
    await waitFor(
      () => app.exists(`${tileSel(b)} [data-testid=agent-working]`),
      3000,
      "b working",
    );
    let groups = await panelGroups(app);
    assertEquals(groups.needs, [a]);
    assertEquals(groups.working, [b]);
    // b finishes while another tile is focused: to review.
    await app.focusChip(terminal);
    await waitForFooter(app, b);
    groups = await panelGroups(app);
    assertEquals(groups.review, [b]);
    // A click in the panel focuses it, which clears "to review".
    await app.click("[data-testid=bar-agents]");
    await app.click(`[data-testid=agents-item][data-id="${b}"]`);
    await waitFor(async () => (await app.focusedId()) === b, 3000, "b focused");
    await waitFor(
      async () =>
        (await app.attr(
          `${tileSel(b)} [data-testid=agent-dot]`,
          "data-group",
        )) ===
          "idle",
      3000,
      "b no longer to review",
    );
    groups = await panelGroups(app);
    assertEquals(groups.needs, [a]);
    assertEquals(groups.review, undefined);
  });

  test("model picker, rename, and the session back after the window comes back", async (app) => {
    const id = await openAgent(app);
    await app.click(`${tileSel(id)} [data-testid=agent-model]`);
    await app.click(`[data-testid=agent-models] [data-model=sonnet]`);
    await waitFor(
      async () =>
        (await app.eval(
          (s: string) => document.querySelector(s)?.textContent ?? "",
          `${tileSel(id)} [data-testid=agent-model]`,
        ))
          .startsWith("sonnet"),
      3000,
      "the model",
    );
    // Rename: its hub name and its chip.
    await app.click(`${tileSel(id)} [data-testid=agent-name]`);
    await app.eval((s: string) => {
      const el = document.querySelector<HTMLInputElement>(s)!;
      el.value = "builder";
      el.dispatchEvent(new Event("input", { bubbles: true }));
    }, `${tileSel(id)} [data-testid=agent-name]`);
    await app.press("Enter");
    await waitFor(
      () =>
        app.eval((i: string) =>
          document.querySelector(
            `[data-testid=chip][data-id="${i}"] .chip-title`,
          )?.textContent === "builder", id),
      3000,
      "the chip renamed",
    );
    await prompt(app, id, "hello");
    assertEquals(await waitForFooter(app, id), "done");
    // The window closes and opens again: the tile attaches to its session, rows and all.
    await app.eval(() =>
      (globalThis as { __e2eRemount?: () => void }).__e2eRemount!()
    );
    await waitFor(
      () => app.exists(`${tileSel(id)} [data-testid=agent-footer]`),
      5000,
      "the transcript back",
    );
    assertEquals(
      await app.attr(`${tileSel(id)} [data-testid=agent-name]`, "value"),
      "builder",
    );
    await prompt(app, id, "hello again");
    assertEquals(await waitForFooter(app, id, 2), "done");
  });

  test("Open in terminal runs claude --resume in a terminal tile; closing ends the session", async (app) => {
    const id = await openAgent(app);
    await prompt(app, id, "hello");
    await waitForFooter(app, id);
    await openInTerminal(app, id);
    // Closing the agent tile takes its hub tile (badge lookups and the panel) with it.
    await app.click(`${tileSel(id)} [data-testid=agent-menu]`);
    await app.click("[data-testid=agent-close]");
    await waitFor(
      async () => !(await app.exists(tileSel(id))),
      3000,
      "the agent tile gone",
    );
    assert(!(await app.exists("[data-testid=bar-agents]")));
  });

  test("the prompt box: one line that grows, ↑/↓ history, the history menu, saved prompts", async (app) => {
    const id = await openAgent(app);
    const input = `${tileSel(id)} [data-testid=agent-input]`;
    /** The text area's height in lines. */
    const lines = () =>
      app.eval((s: string) => {
        const el = document.querySelector<HTMLTextAreaElement>(s)!;
        return el.clientHeight / parseFloat(getComputedStyle(el).lineHeight);
      }, input);
    // One line tall before anything is typed.
    const empty = await lines();
    assert(empty > 0.9 && empty < 1.5, `one line: ${empty}`);
    // The iframe engine cannot picture a page: no screenshot button.
    assert(
      !(await app.exists(`${tileSel(id)} [data-testid=agent-screenshot]`)),
    );
    await prompt(app, id, "hello first");
    assertEquals(await waitForFooter(app, id), "done");
    await prompt(app, id, "hello second");
    assertEquals(await waitForFooter(app, id, 2), "done");
    const value = () =>
      app.eval(
        (s: string) => document.querySelector<HTMLTextAreaElement>(s)!.value,
        input,
      );
    // ↑ walks back, ↓ forward to the draft.
    await app.press("ArrowUp");
    assertEquals(await value(), "hello second");
    await app.press("ArrowUp");
    assertEquals(await value(), "hello first");
    await app.press("ArrowUp");
    assertEquals(await value(), "hello first", "the oldest stays");
    await app.press("ArrowDown");
    assertEquals(await value(), "hello second");
    await app.press("ArrowDown");
    assertEquals(await value(), "");
    // A typed draft comes back after a walk.
    await app.page.keyboard.type("my draft");
    await app.press("ArrowUp");
    assertEquals(await value(), "hello second");
    await app.press("ArrowDown");
    assertEquals(await value(), "my draft");
    // Shift+Enter is a new line; ↑ at the end of two lines moves the caret, not the history.
    await app.page.keyboard.down("Shift");
    await app.press("Enter");
    await app.page.keyboard.up("Shift");
    await app.page.keyboard.type("line two");
    // It grew to two lines.
    await waitFor(async () => (await lines()) > 1.8, 2000, "two lines tall");
    await app.press("ArrowUp");
    assertEquals(await value(), "my draft\nline two");
    // The history menu: newest first; a click puts it in the box.
    await app.click(`${tileSel(id)} [data-testid=agent-history]`);
    const items = await app.eval(
      (s: string) =>
        [...document.querySelectorAll(`${s} [data-testid=agent-history-item]`)]
          .map((e) => e.textContent),
      tileSel(id),
    );
    assertEquals(items.slice(0, 2), ["hello second", "hello first"]);
    await app.click(`${tileSel(id)} [data-testid=agent-history-item]`);
    assertEquals(await value(), "hello second");
    assert(
      !(await app.exists(`${tileSel(id)} [data-testid=agent-history-menu]`)),
    );
    // Saved prompts: save the current one, insert it at the caret, remove it.
    await app.click(`${tileSel(id)} [data-testid=agent-saved]`);
    await app.click(`${tileSel(id)} [data-testid=agent-saved-add]`);
    await waitFor(
      () => app.exists(`${tileSel(id)} [data-testid=agent-saved-item]`),
      2000,
      "the saved prompt",
    );
    assertEquals(
      await app.eval(() => localStorage.getItem("qutty.agentPrompts.saved.v1")),
      '["hello second"]',
    );
    // Escape closes the menu (and does not reach the tile).
    await app.press("Escape");
    assert(
      !(await app.exists(`${tileSel(id)} [data-testid=agent-saved-menu]`)),
    );
    await app.eval((s: string) => {
      const el = document.querySelector<HTMLTextAreaElement>(s)!;
      el.focus();
      el.setSelectionRange(0, el.value.length);
    }, input);
    await app.press("Backspace");
    await app.page.keyboard.type("please: ");
    await app.click(`${tileSel(id)} [data-testid=agent-saved]`);
    await app.click(`${tileSel(id)} [data-testid=agent-saved-item]`);
    assertEquals(await value(), "please: hello second");
    assert(
      await app.eval(
        (s: string) => document.activeElement === document.querySelector(s),
        input,
      ),
      "the box keeps the keyboard",
    );
    await app.click(`${tileSel(id)} [data-testid=agent-saved]`);
    await app.click(`${tileSel(id)} [data-testid=agent-saved-remove]`);
    assert(
      !(await app.exists(`${tileSel(id)} [data-testid=agent-saved-item]`)),
    );
    assertEquals(
      await app.eval(() => localStorage.getItem("qutty.agentPrompts.saved.v1")),
      "[]",
    );
  });

  test("the side rail: top, latest, maximize / restore, read the last reply aloud", async (app) => {
    const id = await openAgent(app);
    await prompt(app, id, "change the greeting");
    await waitForQuestion(app, id);
    await app.click(`${tileSel(id)} [data-testid=agent-allow]`);
    assertEquals(await waitForFooter(app, id), "done");
    const scroll = () =>
      app.eval((s: string) => {
        const el = document.querySelector<HTMLElement>(s)!;
        return {
          top: el.scrollTop,
          atEnd: el.scrollHeight - el.scrollTop - el.clientHeight < 2,
        };
      }, `${tileSel(id)} [data-testid=agent-scroll]`);
    await app.click(`${tileSel(id)} [data-testid=agent-top]`);
    assertEquals((await scroll()).top, 0);
    await app.click(`${tileSel(id)} [data-testid=agent-latest]`);
    assert((await scroll()).atEnd, "at the latest");
    // Maximize is the tile's own: its header's button reads Restore.
    await app.click(`${tileSel(id)} [data-testid=agent-maximize]`);
    await waitFor(
      () => app.exists(`${tileSel(id)} [data-testid=tile-restore]`),
      3000,
      "maximized",
    );
    assertEquals(
      await app.attr(
        `${tileSel(id)} [data-testid=agent-maximize]`,
        "aria-pressed",
      ),
      "true",
    );
    await app.click(`${tileSel(id)} [data-testid=agent-maximize]`);
    await waitFor(
      () => app.exists(`${tileSel(id)} [data-testid=tile-maximize]`),
      3000,
      "restored",
    );
    // Read aloud: the last reply, as speech (no markdown marks); again stops it.
    const voice = () =>
      app.eval(() =>
        (globalThis as unknown as {
          __e2eVoice: { spoken: string[]; stops: number };
        }).__e2eVoice
      );
    const stopsBefore = (await voice()).stops;
    await app.click(`${tileSel(id)} [data-testid=agent-speak]`);
    const said = await waitFor(
      async () => (await voice()).spoken.at(-1) ?? null,
      3000,
      "the reply spoken",
    );
    assert(said.startsWith("What changed I updated notes.md"), said);
    await waitFor(
      async () =>
        (await app.attr(
          `${tileSel(id)} [data-testid=agent-speak]`,
          "aria-pressed",
        )) === "true",
      3000,
      "speaking",
    );
    await app.click(`${tileSel(id)} [data-testid=agent-speak]`);
    await waitFor(
      async () => (await voice()).stops > stopsBefore,
      3000,
      "stopped",
    );
  });

  test(
    "a wide tile: the column grows, the prompt box lines up under it, Jump to latest sits centred above it, clear of the companion; Chat text size",
    async (app) => {
      const id = await openAgent(app);
      await prompt(app, id, "change the greeting");
      await waitForQuestion(app, id);
      await app.click(`${tileSel(id)} [data-testid=agent-allow]`);
      assertEquals(await waitForFooter(app, id), "done");
      type R = { left: number; right: number; top: number; bottom: number };
      const rects = () =>
        app.eval((s: string) => {
          const box = (q: string) => {
            const el = document.querySelector(q);
            if (!el) return null;
            const r = el.getBoundingClientRect();
            return {
              left: r.left,
              right: r.right,
              top: r.top,
              bottom: r.bottom,
            };
          };
          return {
            log: box(`${s} [data-testid=agent-log]`),
            scroll: box(`${s} [data-testid=agent-scroll]`),
            composer: box(`${s} [data-part=composer]`),
            jump: box(`${s} [data-testid=agent-jump]`),
            companion: box("[data-testid=companion-overlay] .stage"),
          };
        }, tileSel(id)) as Promise<Record<string, R | null>>;
      const mid = (r: R) => (r.left + r.right) / 2;
      const meets = (a: R, b: R) =>
        a.left < b.right && b.left < a.right && a.top < b.bottom &&
        b.top < a.bottom;

      // Beside the first terminal (a ~950px tile): the 720px floor, nearly the whole card.
      const split = await rects();
      const splitW = split.log!.right - split.log!.left;
      assert(splitW >= 690 && splitW <= 721, `split column ${splitW}px`);

      // Maximized, ~1900px of tile: a column of 1120px (not a narrow strip), the composer as
      // wide, both on the card's middle.
      await app.click(`${tileSel(id)} [data-testid=agent-maximize]`);
      await waitFor(
        () => app.exists(`${tileSel(id)} [data-testid=tile-restore]`),
        3000,
        "maximized",
      );
      await app.settle();
      const wide = await rects();
      const logW = wide.log!.right - wide.log!.left;
      assert(logW > 1000 && logW <= 1121, `column ${logW}px`);
      const boxW = wide.composer!.right - wide.composer!.left;
      assert(Math.abs(boxW - logW) < 2, `composer ${boxW}px, column ${logW}px`);
      assert(Math.abs(mid(wide.composer!) - mid(wide.log!)) < 2, "lined up");

      // Scrolled up (the log padded so there is something to scroll): Jump to latest, centred
      // over the transcript's bottom edge, just above the prompt box.
      await app.eval((s: string) => {
        document.querySelector<HTMLElement>(
          `${s} [data-testid=agent-log]`,
        )!.style.paddingTop = "3000px";
        const el = document.querySelector<HTMLElement>(
          `${s} [data-testid=agent-scroll]`,
        )!;
        el.scrollTop = 0;
        el.dispatchEvent(new Event("scroll"));
      }, tileSel(id));
      await waitFor(
        () => app.exists(`${tileSel(id)} [data-testid=agent-jump]`),
        3000,
        "Jump to latest",
      );
      const up = await rects();
      const jump = up.jump!;
      assert(Math.abs(mid(jump) - mid(up.log!)) < 2, "centred on the column");
      assert(jump.bottom <= up.composer!.top, "above the prompt box");
      assert(
        jump.bottom <= up.scroll!.bottom &&
          jump.bottom > up.scroll!.bottom - 40,
        "on the transcript's bottom edge",
      );
      if (up.companion) {
        assert(!meets(jump, up.companion), "clear of companion");
      }

      // A narrow tile: the companion keeps off the pill (it is one of the things it dodges).
      await app.setViewport(420, 640);
      await waitFor(
        async () => {
          const r = await rects();
          return !!r.jump && (!r.companion || !meets(r.jump, r.companion));
        },
        4000,
        "the companion clear of Jump to latest",
      );
      await app.setViewport(1920, 900);

      // Settings → Appearance → Chat text: 15px by default, 17px at Large; the terminal font stays.
      const size = () =>
        app.eval((s: string) =>
          getComputedStyle(
            document.querySelector(
              `${s} [data-testid=agent-row][data-type=user]`,
            )!,
          ).fontSize, tileSel(id));
      assertEquals(await size(), "15px");
      const termSize = (await app.settings()).fontSize;
      await app.openSettings("appearance");
      await app.click(
        "[data-testid=setting-chat-text-size][data-value=large]",
      );
      await app.closeSettings();
      assertEquals(await size(), "17px");
      assertEquals(
        await app.eval(() => document.documentElement.dataset.chatSize),
        "large",
      );
      assertEquals((await app.settings()).chatTextSize, "large");
      assertEquals((await app.settings()).fontSize, termSize);
      // The composer follows it too.
      assertEquals(
        await app.eval((s: string) =>
          getComputedStyle(
            document.querySelector(`${s} [data-part=composer-input]`)!,
          ).fontSize, tileSel(id)),
        "17px",
      );
    },
    { width: 1920, height: 900 },
  );

  test("a link in a reply opens as Settings → Links says (a web tile, or the browser)", async (app) => {
    await withPages(async (pages) => {
      const id = await openAgent(app);
      const url = `${pages.origin}/a`;
      await prompt(app, id, `link ${url}`);
      assertEquals(await waitForFooter(app, id), "done");
      const link = `${tileSel(id)} .agent-text .md-link`;
      // "A Qutty tile" (the default), and the iframe can show a local page: a web tile.
      const before = (await app.tiles()).map((t) => t.id);
      await app.click(link);
      await waitFor(
        async () =>
          (await app.tiles()).some((t) => !before.includes(t.id)) || null,
        3000,
        "a web tile",
      );
      assertEquals(await linkCalls(app), [], "nothing went to the browser");
      // "Default browser": the browser.
      await app.openSettings("links");
      await app.eval(() => {
        const el = document.querySelector<HTMLSelectElement>(
          "[data-testid=setting-links-web]",
        )!;
        el.value = "browser";
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
      });
      await waitFor(
        async () => (await app.settings()).links?.web === "browser",
        2000,
        "the setting saved",
      );
      await app.closeSettings();
      const count = (await app.tiles()).length;
      await app.focusChip(id);
      await app.click(link);
      await waitFor(
        async () => (await linkCalls(app)).length === 1,
        3000,
        "the browser",
      );
      assertEquals(await linkCalls(app), [{ kind: "url", url }]);
      assertEquals((await app.tiles()).length, count, "no new web tile");
    });
  });

  test("the permission mode in the header: plan only looks; bypass asks to confirm; a question sits under its tool call", async (app) => {
    const id = await openAgent(app);
    const mode = `${tileSel(id)} [data-testid=agent-mode]`;
    assertEquals(await app.attr(mode, "data-mode"), "default");
    // A question is drawn inside the tool call it is about.
    await prompt(app, id, "change the greeting");
    await waitForQuestion(app, id);
    assert(
      await app.exists(
        `${
          tileSel(id)
        } [data-testid=agent-tool][data-tool=Edit] [data-testid=agent-permission][data-inline=true]`,
      ),
      "the question under its Edit row",
    );
    assert(
      !(await rowKinds(app, id)).includes("permission"),
      "no question row of its own",
    );
    await app.click(`${tileSel(id)} [data-testid=agent-allow]`);
    assertEquals(await waitForFooter(app, id), "done");
    // Plan: the session restarts (resumed) and only looks.
    await app.click(mode);
    await app.click(`[data-testid=agent-modes] [data-mode=plan]`);
    await waitFor(
      async () => (await app.attr(mode, "data-mode")) === "plan",
      3000,
      "plan mode",
    );
    await prompt(app, id, "change the greeting again");
    assertEquals(await waitForFooter(app, id, 2), "done");
    assertEquals(
      await app.count(
        `${tileSel(id)} [data-testid=agent-tool][data-tool=Edit]`,
      ),
      1,
      "no second edit in plan mode",
    );
    // Bypass asks first; Escape leaves the mode alone.
    await app.click(mode);
    await app.click(`[data-testid=agent-modes] [data-mode=bypassPermissions]`);
    assert(await app.exists("[data-testid=agent-bypass-confirm]"));
    assertEquals(await app.attr(mode, "data-mode"), "plan");
    await app.click("[data-testid=agent-bypass-yes]");
    await waitFor(
      async () => (await app.attr(mode, "data-mode")) === "bypassPermissions",
      3000,
      "bypass mode",
    );
    // Bypass: the edit runs without a question.
    await prompt(app, id, "edit once more");
    assertEquals(await waitForFooter(app, id, 3), "done");
    assertEquals(
      await app.count(`${tileSel(id)} [data-testid=agent-permission]`),
      1,
    );
  });

  test("the Changes tab: one diff per file; Open in editor, Revert (asked first), Accept", async (app) => {
    const id = await openAgent(app);
    // Accept edits: no questions this time.
    await app.click(`${tileSel(id)} [data-testid=agent-mode]`);
    await app.click(`[data-testid=agent-modes] [data-mode=acceptEdits]`);
    await waitFor(
      async () =>
        (await app.attr(
          `${tileSel(id)} [data-testid=agent-mode]`,
          "data-mode",
        )) ===
          "acceptEdits",
      3000,
      "accept edits",
    );
    assert(!(await app.exists(`${tileSel(id)} [data-testid=agent-tabs]`)));
    await prompt(app, id, "edit and write a summary");
    assertEquals(await waitForFooter(app, id), "done");
    assertEquals(
      await app.count(`${tileSel(id)} [data-testid=agent-permission]`),
      0,
    );
    const changesTab = `${tileSel(id)} [data-testid=agent-tab-changes]`;
    await waitFor(() => app.exists(changesTab), 3000, "the Changes tab");
    assertEquals(await app.attr(changesTab, "data-count"), "2");
    await app.click(changesTab);
    const files = () =>
      app.eval((s: string) =>
        [
          ...document.querySelectorAll<HTMLElement>(
            `${s} [data-testid=agent-change-file]`,
          ),
        ].map((f) => f.dataset.path), tileSel(id));
    assertEquals(await files(), [
      "/Users/demo/project/notes.md",
      "/Users/demo/project/summary.md",
    ]);
    const fileSel = (path: string) =>
      `${tileSel(id)} [data-testid=agent-change-file][data-path="${path}"]`;
    const notes = fileSel("/Users/demo/project/notes.md");
    const summary = fileSel("/Users/demo/project/summary.md");
    const diff = await app.eval(
      (s: string) =>
        [...document.querySelectorAll(`${s} .diff-line`)].map((l) =>
          l.className.split(" ")[1]
        ).join(" "),
      notes,
    );
    assertEquals(diff, "diff-hunk diff-del diff-add diff-ctx");
    // Open: the editor Settings → Links picks (the demo's VS Code), at the first changed line.
    await app.click(`${notes} [data-testid=agent-change-open]`);
    await waitFor(
      async () => (await linkCalls(app)).some((c) => c.kind === "edit"),
      3000,
      "the editor",
    );
    const edit = (await linkCalls(app)).find((c) => c.kind === "edit");
    assertEquals([edit.file, edit.line], ["/Users/demo/project/notes.md", 1]);
    // Revert asks first; Cancel leaves everything as it was.
    await app.click(`${summary} [data-testid=agent-change-revert]`);
    assert(
      await app.exists(`${tileSel(id)} [data-testid=agent-revert-confirm]`),
    );
    await app.click(`${tileSel(id)} [data-testid=agent-revert-no]`);
    assert(
      !(await app.exists(`${tileSel(id)} [data-testid=agent-revert-confirm]`)),
    );
    assertEquals((await files()).length, 2);
    // Revert: the new file goes; the list and the transcript say so.
    await app.click(`${summary} [data-testid=agent-change-revert]`);
    await app.click(`${tileSel(id)} [data-testid=agent-revert-yes]`);
    await waitFor(
      async () => (await files()).length === 1,
      3000,
      "summary.md reverted",
    );
    assertEquals(await app.attr(changesTab, "data-count"), "1");
    // Accept: the last file leaves the list.
    await app.click(`${notes} [data-testid=agent-change-accept]`);
    await waitFor(
      () => app.exists(`${tileSel(id)} [data-testid=agent-changes-empty]`),
      3000,
      "nothing left to review",
    );
    await app.click(`${tileSel(id)} [data-testid=agent-tab-log]`);
    const notices = await app.eval(
      (s: string) =>
        [...document.querySelectorAll(`${s} .agent-notice`)].map((n) =>
          n.textContent
        ),
      tileSel(id),
    );
    assert(
      notices.some((n) => n?.includes("Reverted summary.md")),
      `${notices}`,
    );
    // A second turn flips the greeting back and writes the summary again: new changes, listed
    // after what was accepted and reverted.
    await prompt(app, id, "write the summary again");
    assertEquals(await waitForFooter(app, id, 2), "done");
    await app.click(changesTab);
    await waitFor(
      async () => (await files()).includes("/Users/demo/project/summary.md"),
      3000,
      "the new change",
    );
    // Revert all: everything this session changed since what was accepted.
    await app.click(`${tileSel(id)} [data-testid=agent-revert-all]`);
    await app.click(`${tileSel(id)} [data-testid=agent-revert-yes]`);
    await waitFor(
      () => app.exists(`${tileSel(id)} [data-testid=agent-changes-empty]`),
      3000,
      "all reverted",
    );
  });

  test("presets: made in Settings, picked in the + menu, the tile starts with them; avatars", async (app) => {
    await app.openSettings("agents");
    await app.click("[data-testid=agent-preset-add]");
    await waitFor(
      () => app.exists("[data-testid=agent-preset-editor]"),
      3000,
      "the preset editor",
    );
    await app.eval(() => {
      const set = (sel: string, v: string) => {
        const el = document.querySelector<HTMLInputElement>(sel)!;
        el.focus();
        el.value = v;
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.blur();
      };
      set("[data-testid=agent-preset-name]", "Reviewer");
      set("[data-testid=agent-preset-tools]", "Read, Grep, Bash(git diff:*)");
      set("[data-testid=agent-preset-prompt]", "Review only; never edit.");
    });
    await app.choose("[data-testid=agent-preset-mode]", "plan");
    await waitFor(
      async () => {
        const p = (await app.settings()).agentPresets?.[0];
        return p?.name === "Reviewer" && p.mode === "plan" &&
          p.allowedTools?.length === 3 && !!p.systemPrompt;
      },
      3000,
      "the preset saved",
    );
    await app.closeSettings();
    // The + menu lists it under Coding → Claude Code; the folder question has it picked.
    await pickInSub(
      app,
      "coding",
      "[data-testid=launch-agent-preset][data-id=p1]",
    );
    await waitFor(
      () => app.exists("[data-testid=agent-launch-preset]"),
      3000,
      "the folder question",
    );
    assertEquals(
      await app.eval(() =>
        document.querySelector<HTMLSelectElement>(
          "[data-testid=agent-launch-preset]",
        )!.value
      ),
      "p1",
    );
    await app.click("[data-testid=agent-launch-open]");
    const id = await waitFor(
      () =>
        app.eval(() =>
          document.querySelector<HTMLElement>(
            "[data-testid=tile][data-agent-tile=true][data-focused=true]",
          )?.dataset.id ?? null
        ),
      5000,
      "the preset's tile",
    );
    await waitFor(
      async () =>
        (await app.attr(
          `${tileSel(id)} [data-testid=agent-mode]`,
          "data-mode",
        )) ===
          "plan",
      3000,
      "the preset's mode",
    );
    // Plan mode: it only looks.
    await prompt(app, id, "change the greeting");
    assertEquals(await waitForFooter(app, id), "done");
    assertEquals(
      await app.count(
        `${tileSel(id)} [data-testid=agent-tool][data-tool=Edit]`,
      ),
      0,
    );
    // Avatars: in the header and the Agents panel, Claude's colour.
    assertEquals(
      await app.attr(`${tileSel(id)} [data-testid=agent-avatar]`, "data-color"),
      "#d97757",
    );
    await app.click("[data-testid=bar-agents]");
    assert(
      await app.exists(
        `[data-testid=agents-item][data-id="${id}"] [data-testid=agent-avatar]`,
      ),
    );
    await app.press("Escape");
  });

  test("a resumed session's history comes from Claude Code's transcript file", async (app) => {
    const id = await openAgent(app);
    await prompt(app, id, "hello there");
    assertEquals(await waitForFooter(app, id), "done");
    // The session ends as when the app quits (its tile stays, with its Claude Code session id).
    await app.eval(() => {
      const agents = (globalThis as unknown as {
        __e2eAgents: { ids(): string[]; stop(id: string): void };
      }).__e2eAgents;
      for (const a of agents.ids()) agents.stop(a);
    });
    await waitFor(
      () => app.exists(`${tileSel(id)} [data-testid=agent-failed]`),
      3000,
      "the session ended",
    );
    // The window goes (its workspace saved, as when it hides) and comes back: the tile resumes,
    // its rows read from the transcript file.
    await app.eval(() => {
      globalThis.dispatchEvent(new Event("pagehide"));
      (globalThis as { __e2eRemount?: () => void }).__e2eRemount!();
    });
    await waitFor(
      () => app.exists(`${tileSel(id)} [data-testid=agent-footer]`),
      5000,
      "the history back",
    );
    const users = await app.eval(
      (s: string) =>
        [...document.querySelectorAll(`${s} .agent-user-text`)].map((e) =>
          e.textContent
        ),
      tileSel(id),
    );
    assertEquals(users, ["hello there"]);
    const text = await app.eval(
      (s: string) =>
        document.querySelector(`${s} [data-testid=agent-log]`)?.textContent ??
          "",
      tileSel(id),
    );
    assert(text.includes("Hello! I am the demo agent."), text);
    assert(text.includes("Resumed session"), text);
    // It goes on from there.
    await prompt(app, id, "hello again");
    assertEquals(await waitForFooter(app, id, 2), "done");
  });

  test("the / menu: the agent's commands filtered, ↓ and Enter insert one; /model opens the picker", async (app) => {
    const id = await openAgent(app);
    // The first turn's init lists the agent's commands, skills and subagents.
    await prompt(app, id, "hello");
    assertEquals(await waitForFooter(app, id), "done");
    const input = `${tileSel(id)} [data-testid=agent-input]`;
    const menu = `${
      tileSel(id)
    } [data-testid=agent-complete][data-kind=command]`;
    const keys = () =>
      app.eval(
        (s: string) =>
          [...document.querySelectorAll<HTMLElement>(
            `${s} [data-testid=agent-complete-item]`,
          )].map((e) => e.dataset.key ?? ""),
        tileSel(id),
      );
    const value = () =>
      app.eval(
        (s: string) => document.querySelector<HTMLTextAreaElement>(s)!.value,
        input,
      );
    await app.eval((s: string) => {
      document.querySelector<HTMLTextAreaElement>(s)!.focus();
    }, input);
    await app.page.keyboard.type("/");
    await waitFor(() => app.exists(menu), 3000, "the / menu");
    const all = await keys();
    assertEquals(all.slice(0, 3), [
      "local:clear",
      "local:model",
      "local:compact",
    ]);
    assert(all.includes("agent:review"), all.join(" "));
    assert(all.includes("skill:release-notes"), all.join(" "));
    assert(all.includes("subagent:code-reviewer"), all.join(" "));
    // Type to filter: a prefix first, then a word's prefix.
    await app.page.keyboard.type("rev");
    await waitFor(
      async () =>
        (await keys()).join(" ") === "agent:review subagent:code-reviewer",
      3000,
      "the filtered menu",
    );
    await app.press("ArrowDown");
    await app.press("Enter");
    assertEquals(await value(), "@agent-code-reviewer ");
    assert(!(await app.exists(menu)));
    // Escape closes the menu without touching the text; Tab inserts.
    await app.eval((s: string) => {
      const el = document.querySelector<HTMLTextAreaElement>(s)!;
      el.select();
    }, input);
    await app.page.keyboard.type("/rev");
    await waitFor(() => app.exists(menu), 3000, "the menu again");
    await app.press("Escape");
    await waitFor(async () => !(await app.exists(menu)), 2000, "closed");
    assertEquals(await value(), "/rev");
    await app.press("Backspace");
    await app.page.keyboard.type("v");
    await waitFor(() => app.exists(menu), 3000, "open once the word changes");
    await app.press("Tab");
    assertEquals(await value(), "/review ");
    // `/model` is Qutty's: it opens the header's model picker and sends nothing.
    await app.eval((s: string) => {
      document.querySelector<HTMLTextAreaElement>(s)!.select();
    }, input);
    await app.page.keyboard.type("/model");
    await app.press("Escape");
    await app.press("Enter");
    await waitFor(
      () => app.exists("[data-testid=agent-models]"),
      3000,
      "the model picker",
    );
    assertEquals(
      await app.eval(
        (s: string) => document.querySelectorAll(s).length,
        `${tileSel(id)} .agent-user-text`,
      ),
      1,
    );
  });

  test("the @ picker: the folder's files ranked; Enter inserts @path, a path with a space quoted", async (app) => {
    const id = await openAgent(app);
    const input = `${tileSel(id)} [data-testid=agent-input]`;
    const menu = `${tileSel(id)} [data-testid=agent-complete][data-kind=file]`;
    const value = () =>
      app.eval(
        (s: string) => document.querySelector<HTMLTextAreaElement>(s)!.value,
        input,
      );
    await app.eval((s: string) => {
      document.querySelector<HTMLTextAreaElement>(s)!.focus();
    }, input);
    await app.page.keyboard.type("explain @gre");
    await waitFor(() => app.exists(menu), 3000, "the @ picker");
    const first = await waitFor(
      () =>
        app.eval(
          (s: string) =>
            document.querySelector<HTMLElement>(
              `${s} [data-testid=agent-complete-item]`,
            )?.dataset.key ?? null,
          tileSel(id),
        ),
      3000,
      "the files listed",
    );
    assertEquals(first, "src/greet.ts");
    await app.press("Enter");
    assertEquals(await value(), "explain @src/greet.ts ");
    await app.page.keyboard.type("and @started");
    await waitFor(() => app.exists(menu), 3000, "the picker again");
    await app.click(
      `${menu} [data-testid=agent-complete-item][data-key="docs/getting started.md"]`,
    );
    assertEquals(
      await value(),
      'explain @src/greet.ts and @"docs/getting started.md" ',
    );
    // An e-mail address is not a mention.
    await app.page.keyboard.type("me@x");
    assert(!(await app.exists(menu)));
  });

  test("Resume a past session: the launch dialog lists the folder's sessions; the tile opens with its history", async (app) => {
    await pickInSub(app, "coding", "[data-testid=launch-agent-chat]");
    await waitFor(
      () => app.exists("[data-testid=agent-launch-cwd]"),
      3000,
      "the folder question",
    );
    await app.click("[data-testid=agent-launch-past-toggle]");
    const item = "[data-testid=agent-launch-past-item]";
    await waitFor(() => app.exists(item), 5000, "the past sessions");
    const title = await app.eval(
      (s: string) => document.querySelector(s)?.textContent ?? "",
      item,
    );
    assert(title.includes("Summarise notes.md"), title);
    assert(title.includes("messages"), title);
    await app.click(item);
    assertEquals(await app.attr(item, "aria-checked"), "true");
    assertEquals(
      (await app.eval(
        () =>
          document.querySelector("[data-testid=agent-launch-open]")
            ?.textContent ?? "",
      )).trim(),
      "Resume",
    );
    await app.click("[data-testid=agent-launch-open]");
    const id = await waitFor(
      () =>
        app.eval(() =>
          document.querySelector<HTMLElement>(
            "[data-testid=tile][data-agent-tile=true][data-focused=true]",
          )?.dataset.id ?? null
        ),
      5000,
      "the resumed tile",
    );
    await waitFor(
      async () =>
        (await textIn(app, id, "[data-testid=agent-log]")).includes(
          "notes.md has two lines",
        ),
      5000,
      "its history",
    );
    const log = await textIn(app, id, "[data-testid=agent-log]");
    assert(log.includes("Summarise notes.md for me"), log);
    assert(log.includes("Resumed session"), log);

    // Codex: its thread/list, and the thread's turns shown once resumed.
    await pickInSub(app, "coding", "[data-testid=launch-agent-chat-codex]");
    await waitFor(
      () => app.exists("[data-testid=agent-launch-cwd]"),
      3000,
      "Codex's folder question",
    );
    await app.click("[data-testid=agent-launch-past-toggle]");
    await waitFor(() => app.exists(item), 5000, "Codex's past threads");
    await app.click(item);
    await app.click("[data-testid=agent-launch-open]");
    const codex = await waitFor(
      () =>
        app.eval((old: string) => {
          const el = document.querySelector<HTMLElement>(
            "[data-testid=tile][data-agent-tile=true][data-focused=true]",
          );
          return el && el.dataset.id !== old ? el.dataset.id ?? null : null;
        }, id),
      5000,
      "the Codex tile",
    );
    // Its history comes with the session, which starts with the first message.
    await waitFor(
      () =>
        app.eval((s: string) => {
          const el = document.querySelector<HTMLTextAreaElement>(s);
          return !!el && !el.disabled;
        }, `${tileSel(codex)} [data-testid=agent-input]`),
      5000,
      "the Codex tile's session",
    );
    await prompt(app, codex, "hello");
    await waitFor(
      async () =>
        (await textIn(app, codex, "[data-testid=agent-log]")).includes(
          "What does notes.md say?",
        ),
      8000,
      "the thread's turns",
    );
  });

  test("Find: ⌘F / Ctrl+F in the tile, matches highlighted and stepped, a collapsed group opened", async (app) => {
    const id = await openAgent(app);
    await prompt(app, id, "plan please");
    assertEquals(await waitForFooter(app, id), "done");
    await prompt(app, id, "hello");
    assertEquals(await waitForFooter(app, id, 2), "done");
    // The reads are one collapsed group.
    const group = `${tileSel(id)} [data-testid=agent-group]`;
    await waitFor(() => app.exists(group), 3000, "the group of reads");
    assertEquals(await app.attr(group, "data-open"), null);
    await app.eval((s: string) => {
      document.querySelector<HTMLTextAreaElement>(s)!.focus();
    }, `${tileSel(id)} [data-testid=agent-input]`);
    await app.shortcut("KeyF");
    const field = `${tileSel(id)} [data-testid=agent-find-input]`;
    await waitFor(
      () =>
        app.eval(
          (s: string) => document.activeElement === document.querySelector(s),
          field,
        ),
      3000,
      "the Find field to take the keyboard",
    );
    await app.page.keyboard.type("notes.md");
    const count = () => textIn(app, id, "[data-testid=agent-find-count]");
    const first = await waitFor(
      async () => {
        const c = await count();
        return /^1 of \d+$/.test(c) ? c : null;
      },
      3000,
      "the matches",
    );
    const total = Number(first.split(" of ")[1]);
    assert(total >= 2, first);
    // The group holding a match opened; a row is the current match, and the matches are painted.
    await waitFor(
      async () => (await app.attr(group, "data-open")) === "true",
      3000,
      "the group opened",
    );
    assert(await app.exists(`${tileSel(id)} [data-find-current]`));
    const painted = await app.eval(() => {
      const reg =
        (globalThis as { CSS?: { highlights?: Map<string, { size: number }> } })
          .CSS?.highlights;
      return reg ? reg.get("agent-find")?.size ?? 0 : -1;
    });
    assert(painted !== 0, `painted ${painted}`);
    const currentRow = () =>
      app.eval(
        (s: string) =>
          document.querySelector<HTMLElement>(`${s} [data-find-current]`)
            ?.dataset.rowId ?? "",
        tileSel(id),
      );
    const one = await currentRow();
    await app.press("Enter");
    await waitFor(
      async () => (await count()) === `2 of ${total}`,
      2000,
      "next",
    );
    assert((await currentRow()) !== one);
    await app.shortcut("KeyG", { shift: true });
    await waitFor(
      async () => (await count()) === `1 of ${total}`,
      2000,
      "back",
    );
    assertEquals(await currentRow(), one);
    await app.press("ArrowUp"); // in the field: nothing happens to the transcript
    await app.press("Escape");
    await waitFor(
      async () => !(await app.exists(field)),
      2000,
      "the Find bar closed",
    );
    assert(!(await app.exists(`${tileSel(id)} [data-find-current]`)));
    // The header menu's Find… opens it too.
    await app.click(`${tileSel(id)} [data-testid=agent-menu]`);
    await app.click("[data-testid=agent-find-open]");
    await waitFor(() => app.exists(field), 2000, "Find from the menu");
  });

  test("Copy a message, copy and export the conversation as Markdown; the MCP servers in the menu", async (app) => {
    const id = await openAgent(app);
    await prompt(app, id, "hello");
    assertEquals(await waitForFooter(app, id), "done");
    // The clipboard, recorded.
    await app.eval(() => {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: (t: string) => {
            (globalThis as { __copied?: string }).__copied = t;
            return Promise.resolve();
          },
        },
      });
    });
    const copied = () =>
      app.eval(() => (globalThis as { __copied?: string }).__copied ?? "");
    await app.click(
      `${
        tileSel(id)
      } [data-testid=agent-row][data-type=text] [data-testid=agent-copy]`,
    );
    await waitFor(
      async () => (await copied()) === "Hello! I am the demo agent.",
      2000,
      "the reply copied",
    );
    await app.click(`${tileSel(id)} [data-testid=agent-menu]`);
    await app.click("[data-testid=agent-copy-markdown]");
    await waitFor(
      async () => (await copied()).startsWith("# "),
      2000,
      "the conversation copied",
    );
    const md = await copied();
    assert(md.includes("## You\n\nhello"), md);
    assert(md.includes("## Claude Code\n\nHello! I am the demo agent."), md);
    // Export: the save panel (the demo keeps the file in memory).
    await app.click(`${tileSel(id)} [data-testid=agent-menu]`);
    const servers = await app.eval(
      () =>
        [...document.querySelectorAll<HTMLElement>(
          "[data-testid=agent-mcp-server]",
        )].map((e) =>
          `${
            e.querySelector(".agent-mcp-name")?.textContent
          }:${e.dataset.status}`
        ),
    );
    assertEquals(servers, ["qutty:connected", "docs:needs-auth"]);
    await app.click("[data-testid=agent-export]");
    const saved = await waitFor(
      () =>
        app.eval(() =>
          (globalThis as { __e2eSaved?: { name: string; text: string }[] })
            .__e2eSaved?.at(-1) ?? null
        ),
      2000,
      "the export saved",
    );
    assert(/\.md$/.test(saved.name), saved.name);
    assert(saved.text.includes("Hello! I am the demo agent."), saved.text);
  });

  test("/clear on a short conversation starts a new session; /compact goes to the agent", async (app) => {
    const id = await openAgent(app);
    await prompt(app, id, "/compact");
    assertEquals(await waitForFooter(app, id), "done");
    assertEquals(
      (await noticeTopics(app, id)).includes("compact"),
      true,
    );
    await prompt(app, id, "/clear");
    await waitFor(
      async () =>
        (await textIn(app, id, "[data-testid=agent-log]")).includes(
          "New session",
        ),
      3000,
      "the new session",
    );
    assert(
      !(await app.exists(`${tileSel(id)} [data-testid=agent-clear-confirm]`)),
    );
  });
});
