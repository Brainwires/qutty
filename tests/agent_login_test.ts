// A Coding tile's login (lib/agent/login.ts): how the login card runs each CLI's login (its argv,
// Qutty's opener as `$BROWSER` where the CLI reads it, nothing that forces a paste-the-code flow),
// where the sign-in page opens by default and with "system browser", the sign-in link found in a
// login tile's output (the fallback), and the card's re-check: a login that exits logged in
// clears it at once, still logged out keeps it, and a focus asks at most every few seconds.

import { assert, assertEquals } from "@std/assert";
import {
  authStatusCommand,
  authUrlIn,
  canLoginInTile,
  defaultLoginBrowser,
  HANDOFF_HOSTS,
  loginBarAt,
  loginHandoff,
  type LoginOs,
  loginPlan,
  RECHECK_GAP_MS,
  recheckVerdict,
  shouldRecheck,
  type SignInProvider,
  signInProvider,
} from "../lib/agent/login.ts";
import { AgentSessions, type AgentUpdate } from "../lib/agent/sessions.ts";
import { DemoAccount, DemoAgentAdapter } from "../lib/agent/demo.ts";
import { waitUntil } from "./hub_helpers.ts";

const OSES: LoginOs[] = ["mac", "linux", "windows"];

/** Flags that would turn a CLI's login into a paste-the-code (or no-browser) flow. */
const PASTE_FLAGS = [
  "--device-auth",
  "--no-browser",
  "--console",
  "--with-api-key",
];

Deno.test("login plan: each CLI's own login, Qutty's opener where it reads $BROWSER", () => {
  for (const os of OSES) {
    const claude = loginPlan(undefined, os)!;
    assertEquals([claude.program, claude.args], ["claude", ["auth", "login"]]);
    assertEquals(claude.browser, "tile");
    // Claude Code reads $BROWSER (macOS and Linux get the opener; Windows has no shell shims).
    assertEquals(claude.opener, os !== "windows", os);
    assertEquals(claude.watch, os === "windows", os);

    const codex = loginPlan("codex", os)!;
    assertEquals([codex.program, codex.args], ["codex", ["login"]]);
    // The `webbrowser` crate reads $BROWSER on Linux only: a web tile there. On macOS and
    // Windows Codex opens the system browser itself, and its callback finishes there: no web
    // tile too (no second tab), nothing watched, still no code.
    assertEquals(codex.browser, os === "linux" ? "tile" : "system", os);
    assertEquals(codex.opener, os === "linux", os);
    assertEquals(codex.watch, false, os);
    // Asking Codex for a web tile where it cannot use one changes nothing.
    assertEquals(
      loginPlan("codex", os, "tile")!.browser,
      os === "linux" ? "tile" : "system",
      os,
    );

    const agy = loginPlan("antigravity", os)!;
    assertEquals([agy.program, agy.args], ["agy", ["acp", "--login"]]);
    // Google only: the system browser, never an embedded one, never the opener.
    assertEquals(agy.browser, "system");
    assertEquals(agy.opener, false);
    assertEquals(agy.watch, true);

    for (const plan of [claude, codex, agy]) {
      for (const flag of PASTE_FLAGS) {
        assert(!plan.args.includes(flag), `${plan.program} ${flag}`);
      }
    }
  }
  // The in-process backends have no CLI login.
  assertEquals(loginPlan("ollama", "mac"), undefined);
  assertEquals(loginPlan("anthropic", "linux"), undefined);
});

Deno.test("login plan: the system browser instead", () => {
  for (const os of OSES) {
    // Claude Code and Codex open the system browser themselves (their localhost callback still
    // finishes the login): no opener, nothing watched.
    for (const agent of [undefined, "codex" as const]) {
      const plan = loginPlan(agent, os, "system")!;
      assertEquals(plan.browser, "system");
      assertEquals(plan.opener, false);
      assertEquals(plan.watch, false);
    }
    // Antigravity cannot be asked for a web tile.
    assertEquals(loginPlan("antigravity", os, "tile")!.browser, "system");
  }
  for (const os of OSES) {
    assertEquals(defaultLoginBrowser(undefined, os), "tile");
    assertEquals(defaultLoginBrowser("antigravity", os), "system");
    assert(canLoginInTile("claude", os));
    assert(!canLoginInTile("antigravity", os));
  }
  // Codex: a web tile (and the card's "Log in with system browser") on Linux only.
  assertEquals(defaultLoginBrowser("codex", "linux"), "tile");
  assertEquals(defaultLoginBrowser("codex", "mac"), "system");
  assertEquals(defaultLoginBrowser("codex", "windows"), "system");
  assert(canLoginInTile("codex", "linux"));
  assert(!canLoginInTile("codex", "mac"));
  assert(!canLoginInTile("codex", "windows"));
});

Deno.test("login status: the CLIs' own status commands (Antigravity has none)", () => {
  assertEquals(authStatusCommand(undefined), {
    program: "claude",
    args: ["auth", "status"],
  });
  assertEquals(authStatusCommand("codex"), {
    program: "codex",
    args: ["login", "status"],
  });
  assertEquals(authStatusCommand("antigravity"), undefined);
});

const CODEX_URL =
  "https://auth.openai.com/oauth/authorize?response_type=code&client_id=app_X&redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback&scope=openid&state=abc";
const CLAUDE_MANUAL =
  "https://claude.ai/oauth/authorize?code=true&client_id=9d1c&response_type=code&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback&state=xyz";
const CLAUDE_AUTO =
  "https://claude.ai/oauth/authorize?code=true&client_id=9d1c&response_type=code&redirect_uri=http%3A%2F%2Flocalhost%3A54545%2Fcallback&state=xyz";
const AGY_URL =
  "https://accounts.google.com/o/oauth2/v2/auth?client_id=x&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&state=s";

Deno.test("sign-in link fallback: a localhost-redirect link, whole, through escapes", () => {
  const codexOut = "Starting local login server on http://localhost:1455.\r\n" +
    "If your browser did not open, navigate to this URL to authenticate:\r\n\r\n" +
    `\x1b[4m${CODEX_URL}\x1b[0m\r\n\r\n` +
    "On a remote or headless machine? Use `codex login --device-auth` instead.\r\n";
  assertEquals(authUrlIn(codexOut, "codex"), CODEX_URL);
  // Cut off mid-link (output comes in chunks): not yet.
  const cut = codexOut.slice(0, codexOut.indexOf(CODEX_URL) + 40);
  assertEquals(authUrlIn(cut, "codex"), undefined);
  // Claude Code prints only its manual link (a code to paste): never opened for it.
  const claudeOut = "Opening browser to sign in…\r\n" +
    `If the browser didn't open, visit: ${CLAUDE_MANUAL}\r\n` +
    "Paste code here if prompted > ";
  assertEquals(authUrlIn(claudeOut, "claude"), undefined);
  assertEquals(authUrlIn(`visit: ${CLAUDE_AUTO}\r\n`, "claude"), CLAUDE_AUTO);
  // Antigravity's out-of-band Google link (for the system browser).
  const agyOut =
    `Open this link in a browser to log in with Google:\r\n  ${AGY_URL}\r\n  Then paste the authorization code`;
  assertEquals(authUrlIn(agyOut, "antigravity"), AGY_URL);
  assertEquals(authUrlIn(agyOut, "codex"), undefined);
  // An http link only when it is this machine's own page; never another scheme.
  const local =
    "http://localhost:9/demo-login/claude?redirect_uri=http%3A%2F%2Flocalhost%3A9%2Fcallback";
  assertEquals(authUrlIn(`${local}\n`, "claude"), local);
  assertEquals(
    authUrlIn(
      "http://evil.example/x?redirect_uri=http%3A%2F%2Flocalhost%3A1%2Fcb\n",
      "claude",
    ),
    undefined,
  );
});

Deno.test("re-check: a finished login always asks, a focus at most every few seconds", () => {
  // No card: never.
  assert(!shouldRecheck(undefined, "login", false, 0));
  assert(!shouldRecheck(undefined, "focus", false, 0));
  // A login exit asks even while a focus check runs.
  assert(shouldRecheck({ inFlight: true, lastAt: 0 }, "login", true, 1));
  // A focus: the first time, not while one runs, not too soon after the last.
  assert(shouldRecheck(undefined, "focus", true, 1000));
  assert(!shouldRecheck({ inFlight: true, lastAt: 1000 }, "focus", true, 9000));
  assert(
    !shouldRecheck({ inFlight: false, lastAt: 1000 }, "focus", true, 2000),
  );
  assert(
    shouldRecheck(
      { inFlight: false, lastAt: 1000 },
      "focus",
      true,
      1000 + RECHECK_GAP_MS,
    ),
  );
  // The verdict: the CLI's answer wins; with none, only a login that exited 0 clears.
  assertEquals(recheckVerdict(true, "focus", false), "clear");
  assertEquals(recheckVerdict(false, "login", true), "keep");
  assertEquals(recheckVerdict(undefined, "login", true), "clear");
  assertEquals(recheckVerdict(undefined, "login", false), "keep");
  assertEquals(recheckVerdict(undefined, "focus", false), "keep");
});

/** A session on the demo's Claude Code, its account shared with `authStatus`. */
function loggedOutSession(status?: (a: DemoAccount) => boolean | undefined) {
  const account = new DemoAccount();
  const updates: AgentUpdate[] = [];
  const sessions = new AgentSessions({
    emit: (u) => updates.push(u),
    createAdapter: () => new DemoAgentAdapter({ account }),
    authStatus: () =>
      Promise.resolve(status ? status(account) : account.status("claude")),
  });
  sessions.start({ cwd: "/Users/demo/project" });
  sessions.send("agent-1", { text: "login please" });
  return { account, sessions, updates };
}

/** Wait for session `agent-1`'s login card (its turn ended). */
function card(sessions: AgentSessions) {
  return waitUntil(
    () => {
      const t = sessions.snapshot("agent-1")?.transcript;
      return t?.auth && !t.running ? t.auth : undefined;
    },
    5000,
    "the login card",
  );
}

Deno.test("re-check: the login exits logged in, the card goes without a message", async () => {
  const { account, sessions, updates } = loggedOutSession();
  await card(sessions);
  // Still logged out (the login failed, or a focus came first): the card stays.
  assertEquals(await sessions.recheckAuth("agent-1", "focus"), false);
  assert(sessions.snapshot("agent-1")!.transcript.auth);
  // The login tile exits 0 and the CLI says logged in: gone, no turn sent.
  account.login("claude");
  const sent = updates.length;
  assertEquals(await sessions.recheckAuth("agent-1", "login", true), true);
  const t = sessions.snapshot("agent-1")!.transcript;
  assertEquals(t.auth, undefined);
  assertEquals(t.running, false);
  assertEquals(
    t.rows.filter((r) => r.type === "user").length,
    1,
    "no message was sent again",
  );
  assert(
    updates.slice(sent).some((u) => "event" in u && u.event.kind === "auth"),
  );
  // The next message works on the new login.
  sessions.send("agent-1", { text: "login please" });
  await waitUntil(
    () => {
      const now = sessions.snapshot("agent-1")!.transcript;
      return !now.running && now.rows.at(-1)?.type === "footer"
        ? now
        : undefined;
    },
    5000,
    "the next turn",
  );
  assertEquals(sessions.snapshot("agent-1")!.transcript.auth, undefined);
  sessions.stopAll();
});

Deno.test("re-check: a login that failed keeps the card; with no status command, its exit decides", async () => {
  {
    const { sessions } = loggedOutSession();
    await card(sessions);
    // The CLI still says logged out, whatever the tile's exit.
    assertEquals(await sessions.recheckAuth("agent-1", "login", true), false);
    assert(sessions.snapshot("agent-1")!.transcript.auth);
    sessions.stopAll();
  }
  {
    // No status command (Antigravity's case): a login that exited 0 clears, a focus keeps.
    const { sessions } = loggedOutSession(() => undefined);
    await card(sessions);
    assertEquals(await sessions.recheckAuth("agent-1", "focus"), false);
    assertEquals(await sessions.recheckAuth("agent-1", "login", false), false);
    assert(sessions.snapshot("agent-1")!.transcript.auth);
    assertEquals(await sessions.recheckAuth("agent-1", "login", true), true);
    assertEquals(sessions.snapshot("agent-1")!.transcript.auth, undefined);
    sessions.stopAll();
  }
});

Deno.test("handoff hosts: Google, Apple and Microsoft sign-in pages, only those, http(s) only", () => {
  const cases: [string, SignInProvider | undefined][] = [
    // Google: its account pages, any path; its OAuth endpoints on any google.com host.
    ["https://accounts.google.com/", "Google"],
    ["https://accounts.google.com/v3/signin/identifier?flowName=x", "Google"],
    ["https://accounts.google.com/o/oauth2/v2/auth?client_id=x", "Google"],
    ["https://ACCOUNTS.GOOGLE.COM./signin", "Google"],
    ["https://accounts.youtube.com/accounts/SetSID", "Google"],
    ["https://www.google.com/o/oauth2/auth?x=1", "Google"],
    ["https://google.com/signin/oauth/consent", "Google"],
    ["https://oauth2.google.com/o/oauth2/token", "Google"],
    ["http://accounts.google.com/", "Google"],
    // Apple, Microsoft.
    ["https://appleid.apple.com/auth/authorize?client_id=x", "Apple"],
    [
      "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
      "Microsoft",
    ],
    ["https://login.live.com/oauth20_authorize.srf", "Microsoft"],
    // Ordinary Google, Apple and Microsoft pages: not a sign-in.
    ["https://www.google.com/", undefined],
    ["https://www.google.com/search?q=accounts.google.com", undefined],
    ["https://mail.google.com/mail/", undefined],
    ["https://www.apple.com/", undefined],
    ["https://www.microsoft.com/", undefined],
    // Look-alikes.
    ["https://accounts.google.com.evil.example/o/oauth2/auth", undefined],
    ["https://evilgoogle.com/o/oauth2/auth", undefined],
    ["https://google.com.evil.example/o/oauth2/auth", undefined],
    ["https://xaccounts.google.com/", undefined],
    ["https://appleid.apple.com.evil.example/", undefined],
    ["https://login.live.com.evil.example/", undefined],
    ["https://evil.example/?next=https://accounts.google.com/", undefined],
    ["https://evil.example/accounts.google.com/o/oauth2/auth", undefined],
    ["https://accounts.google.com@evil.example/", undefined],
    // http(s) only.
    ["javascript:location='https://accounts.google.com/'", undefined],
    ["ftp://accounts.google.com/", undefined],
    ["data:text/html,accounts.google.com", undefined],
    ["accounts.google.com", undefined],
    ["", undefined],
    // The CLIs' own sign-in pages stay in the tile.
    [
      "https://claude.ai/oauth/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A54545%2Fcallback",
      undefined,
    ],
    [
      "https://auth.openai.com/oauth/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback",
      undefined,
    ],
  ];
  for (const [url, want] of cases) {
    assertEquals(signInProvider(url), want, url);
  }
  // A small table, every row a lower-case host and a provider.
  assert(HANDOFF_HOSTS.length > 0 && HANDOFF_HOSTS.length <= 12);
  for (const row of HANDOFF_HOSTS) {
    assertEquals(row.host, row.host.toLowerCase());
    assert(["Google", "Apple", "Microsoft"].includes(row.provider));
  }
});

Deno.test("handoff decision: a login tile only; ordinary web tiles show Google as any site", () => {
  const google = "https://accounts.google.com/o/oauth2/v2/auth?client_id=x";
  assertEquals(loginHandoff(true, google), "Google");
  assertEquals(loginHandoff(false, google), undefined);
  assertEquals(
    loginHandoff(true, "https://appleid.apple.com/auth/authorize"),
    "Apple",
  );
  assertEquals(
    loginHandoff(false, "https://login.microsoftonline.com/common"),
    undefined,
  );
  // A login tile's own page (the CLI's) and any other page stay in the tile.
  assertEquals(
    loginHandoff(
      true,
      "https://claude.ai/oauth/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A9%2Fcallback",
    ),
    undefined,
  );
  assertEquals(loginHandoff(true, "https://www.google.com/"), undefined);
});

Deno.test("login bar: the browser offer only on a login tile at a Google, Apple or Microsoft sign-in", () => {
  const login = { label: "Claude Code login" };
  const google = "https://accounts.google.com/v3/signin/identifier";
  // An ordinary web tile has no bar at all, Google or not.
  assertEquals(loginBarAt(undefined, google), undefined);
  // A login tile on the CLI's own page: the plain bar.
  assertEquals(
    loginBarAt(login, "https://claude.ai/oauth/authorize")?.provider,
    undefined,
  );
  // On a provider's sign-in page: the offer, with the login kept.
  const bar = loginBarAt(login, google)!;
  assertEquals(bar.provider, "Google");
  assertEquals(bar.label, "Claude Code login");
  assertEquals(
    loginBarAt(login, "https://appleid.apple.com/auth/authorize")?.provider,
    "Apple",
  );
  assertEquals(
    loginBarAt(login, "https://login.live.com/oauth20_authorize.srf")?.provider,
    "Microsoft",
  );
  // A look-alike gets the plain bar.
  assertEquals(
    loginBarAt(login, "https://accounts.google.com.evil.example/")?.provider,
    undefined,
  );
});
