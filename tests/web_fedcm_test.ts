import { assertEquals, assertStringIncludes } from "@std/assert";
import type {
  DesktopConfirmOptions,
  DesktopFedcmAnswer,
  DesktopFedcmCancelEvent,
  DesktopFedcmHandler,
  DesktopFedcmRefusedEvent,
  DesktopFedcmRequest,
} from "denext/desktop";
import {
  cleanFedcmText,
  fedcmChooseQuestion,
  fedcmContextVerb,
  FedcmCoordinator,
  fedcmRetryQuestion,
  fedcmSigninNeededQuestion,
  MAX_FEDCM_ACCOUNTS,
  safeFedcmUrl,
} from "../lib/web/fedcm.ts";
import { installFedcm } from "../desktop/fedcm.ts";

function chooseReq(
  overrides: Partial<Extract<DesktopFedcmRequest, { kind: "choose" }>> = {},
): Extract<DesktopFedcmRequest, { kind: "choose" }> {
  return {
    id: 1,
    kind: "choose",
    webviewId: 10,
    windowId: 1,
    partition: "profile:default",
    rp: {
      origin: "https://github.com",
      topOrigin: "https://github.com",
    },
    idp: {
      configURL: "https://accounts.google.com/gsi/fedcm.json",
      origin: "https://accounts.google.com",
      name: "Google",
      termsUrl: "https://github.com/terms",
      privacyUrl: "https://github.com/privacy",
    },
    mode: "active",
    context: "signin",
    window: "main",
    webView: "wv-1",
    respond: () => true,
    accounts: [
      {
        id: "acct-1",
        name: "Alice Example",
        email: "alice@example.com",
        returning: true,
      },
      {
        id: "acct-2",
        name: "Bob Work",
        email: "bob@corp.example",
        returning: false,
      },
    ],
    ...overrides,
  };
}

function signinReq(
  overrides: Partial<Extract<DesktopFedcmRequest, { kind: "signin-needed" }>> =
    {},
): Extract<DesktopFedcmRequest, { kind: "signin-needed" }> {
  return {
    id: 2,
    kind: "signin-needed",
    webviewId: 10,
    windowId: 1,
    partition: "profile:default",
    rp: {
      origin: "https://example.org",
      topOrigin: "https://example.org",
    },
    idp: {
      configURL: "https://accounts.google.com/gsi/fedcm.json",
      origin: "https://accounts.google.com",
      name: "Google",
    },
    mode: "active",
    context: "continue",
    window: "main",
    webView: "wv-1",
    respond: () => true,
    loginUrl: "https://accounts.google.com/ServiceLogin",
    canRetry: true,
    ...overrides,
  };
}

Deno.test("fedcm: cleanFedcmText strips control and bidi override chars", () => {
  assertEquals(
    cleanFedcmText("  Alice\u202e\u0007\nBob\u200f  "),
    "Alice Bob",
  );
  assertEquals(cleanFedcmText(undefined), "");
  assertEquals(cleanFedcmText("a".repeat(20), 10), "aaaaaaaaa…");
});

Deno.test("fedcm: safeFedcmUrl allows https and loopback http only", () => {
  assertEquals(
    safeFedcmUrl("https://accounts.google.com/login"),
    "https://accounts.google.com/login",
  );
  assertEquals(
    safeFedcmUrl("http://127.0.0.1:8080/login"),
    "http://127.0.0.1:8080/login",
  );
  assertEquals(
    safeFedcmUrl("http://localhost:3000/idp"),
    "http://localhost:3000/idp",
  );
  assertEquals(safeFedcmUrl("http://evil.example/login"), null);
  assertEquals(safeFedcmUrl("javascript:alert(1)"), null);
  assertEquals(safeFedcmUrl("data:text/html,hi"), null);
  assertEquals(safeFedcmUrl("not a url"), null);
});

Deno.test("fedcm: context verbs cover all FedCM contexts", () => {
  assertEquals(fedcmContextVerb("signin"), "Sign in to");
  assertEquals(fedcmContextVerb("signup"), "Sign up for");
  assertEquals(fedcmContextVerb("use"), "Use");
  assertEquals(fedcmContextVerb("continue"), "Continue to");
});

Deno.test("fedcm: choose question formats accounts, disclosure, cross-origin iframe, and safe Cancel default", () => {
  const req = chooseReq({
    rp: {
      origin: "https://auth.partner.example",
      topOrigin: "https://app.example.com",
    },
    idp: {
      configURL: "https://accounts.google.com/gsi/fedcm.json",
      origin: "https://accounts.google.com",
      name: "Google",
      termsUrl: "javascript:alert(1)",
      privacyUrl: "https://app.example.com/privacy",
    },
  });
  const q = fedcmChooseQuestion(req)!;
  assertEquals(q.options.window, "main");
  assertEquals(q.options.title, "Sign in with Google");
  assertEquals(
    q.options.message,
    "Sign in to auth.partner.example with Google?",
  );
  assertStringIncludes(
    q.options.detail ?? "",
    "Requested by auth.partner.example inside app.example.com.",
  );
  assertStringIncludes(
    q.options.detail ?? "",
    "Privacy policy: https://app.example.com/privacy",
  );
  assertEquals(
    (q.options.detail ?? "").includes("javascript:"),
    false,
    "unsafe termsUrl must not be displayed",
  );
  assertEquals(q.options.buttons, [
    "Alice Example (alice@example.com)",
    "Bob Work (bob@corp.example)",
    "Cancel",
  ]);
  // Cancel is both defaultId and cancelId.
  assertEquals(q.options.defaultId, 2);
  assertEquals(q.options.cancelId, 2);
  // Returning account omits disclosureTextShown; new account includes disclosureTextShown: true.
  assertEquals(q.answers[0], { accountId: "acct-1" });
  assertEquals(q.answers[1], {
    accountId: "acct-2",
    disclosureTextShown: true,
  });
  assertEquals(q.answers[2], { cancel: true });
});

Deno.test("fedcm: choose question prioritizes returning accounts when > MAX_FEDCM_ACCOUNTS", () => {
  const accounts = [
    { id: "new-1", name: "New 1", returning: false },
    { id: "new-2", name: "New 2", returning: false },
    { id: "new-3", name: "New 3", returning: false },
    { id: "new-4", name: "New 4", returning: false },
    { id: "ret-1", name: "Returning 1", returning: true },
  ];
  const q = fedcmChooseQuestion(chooseReq({ accounts }))!;
  assertEquals(q.answers.length, MAX_FEDCM_ACCOUNTS + 1);
  assertEquals(q.answers[0], { accountId: "ret-1" });
  assertStringIncludes(q.options.detail ?? "", "1 more account not shown");
});

Deno.test("fedcm: coordinator handles choose, cancel, empty accounts, and mid-dialog page abort", async () => {
  const seen: DesktopConfirmOptions[] = [];
  let nextReply: () => Promise<number | null> = () => Promise.resolve(0);
  const coord = new FedcmCoordinator({
    confirm: (opts) => {
      seen.push(opts);
      return nextReply();
    },
    openLoginUrl: () => {},
  });

  // Pick returning account 0.
  assertEquals(await coord.handle(chooseReq()), { accountId: "acct-1" });
  assertEquals(seen.length, 1);

  // Pick new account 1 -> includes disclosureTextShown: true.
  nextReply = () => Promise.resolve(1);
  assertEquals(await coord.handle(chooseReq()), {
    accountId: "acct-2",
    disclosureTextShown: true,
  });

  // Dismissed (null) -> cancel.
  nextReply = () => Promise.resolve(null);
  assertEquals(await coord.handle(chooseReq()), { cancel: true });

  // Empty accounts -> immediate cancel without showing a dialog.
  const beforeEmpty = seen.length;
  assertEquals(await coord.handle(chooseReq({ accounts: [] })), {
    cancel: true,
  });
  assertEquals(seen.length, beforeEmpty);

  // Mid-dialog cancellation by the page drops the answer (returns undefined).
  let resolveDialog!: (v: number | null) => void;
  nextReply = () =>
    new Promise<number | null>((r) => {
      resolveDialog = r;
    });
  const pending = coord.handle(chooseReq({ id: 99 }));
  coord.cancel(99);
  resolveDialog(0);
  assertEquals(await pending, undefined);
});

Deno.test("fedcm: signin-needed opens loginUrl in requesting window then retries", async () => {
  const opened: Array<{ windowId: string; url: string }> = [];
  const replies = [0, 0]; // "Open Sign-In Page", then "Continue Sign-In"
  const coord = new FedcmCoordinator({
    confirm: () => Promise.resolve(replies.shift() ?? null),
    openLoginUrl: (windowId, url) => opened.push({ windowId, url }),
  });

  const q1 = fedcmSigninNeededQuestion(signinReq());
  assertEquals(q1.options.defaultId, 1);
  const q2 = fedcmRetryQuestion(signinReq());
  assertEquals(q2.options.defaultId, 1);

  const ans = await coord.handle(signinReq());
  assertEquals(ans, { retry: true });
  assertEquals(opened, [{
    windowId: "main",
    url: "https://accounts.google.com/ServiceLogin",
  }]);
});

Deno.test("fedcm: signin-needed rejects canRetry=false and unsafe loginUrl", async () => {
  let asked = 0;
  const coord = new FedcmCoordinator({
    confirm: () => {
      asked++;
      return Promise.resolve(0);
    },
    openLoginUrl: () => {},
  });

  assertEquals(await coord.handle(signinReq({ canRetry: false })), {
    cancel: true,
  });
  assertEquals(
    await coord.handle(signinReq({ loginUrl: "javascript:alert(1)" })),
    { cancel: true },
  );
  assertEquals(asked, 0);
});

Deno.test("fedcm: installFedcm wires host handler, cancel, refused, and teardown", async () => {
  let activeHandler: DesktopFedcmHandler | null = null;
  let cancelFn: ((e: DesktopFedcmCancelEvent) => void) | null = null;
  let refusedFn: ((e: DesktopFedcmRefusedEvent) => void) | null = null;
  const opened: string[] = [];

  const host = {
    confirm: () => Promise.resolve(0),
    setFedcmHandler: (h: DesktopFedcmHandler | null) => {
      activeHandler = h;
      return true;
    },
    onFedcmCancel: (fn: (e: DesktopFedcmCancelEvent) => void) => {
      cancelFn = fn;
      return () => {
        cancelFn = null;
      };
    },
    onFedcmRefused: (fn: (e: DesktopFedcmRefusedEvent) => void) => {
      refusedFn = fn;
      return () => {
        refusedFn = null;
      };
    },
  };

  // Incapable runtime: no-op.
  const noopDispose = installFedcm(host, { capable: false });
  assertEquals(activeHandler, null);
  noopDispose();

  // Capable runtime: installs handler and handles request.
  const dispose = installFedcm(host, {
    capable: true,
    openLoginUrl: (_w, u) => opened.push(u),
  });
  assertEquals(typeof activeHandler, "function");
  assertEquals(typeof cancelFn, "function");
  assertEquals(typeof refusedFn, "function");

  const ans: DesktopFedcmAnswer | undefined | void = await activeHandler!(
    chooseReq(),
  );
  assertEquals(ans, { accountId: "acct-1" });

  dispose();
  assertEquals(activeHandler, null);
  assertEquals(cancelFn, null);
  assertEquals(refusedFn, null);
});
