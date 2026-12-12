// lib/passwords/autofill.ts and hook.ts: Denext's final autofill events and answers, no value
// without a trusted user action, the page's autocomplete hints, the chooser, the save question
// after a submit, private windows, and refused fills.

import { assert, assertEquals, assertFalse, assertThrows } from "@std/assert";
import {
  Autofill,
  type AutofillUi,
  type ChooserAnswer,
  type ChooserRequest,
  fieldRole,
} from "../lib/passwords/autofill.ts";
import {
  type AutofillAnswer,
  autofillEventFromHook,
  type AutofillField,
  autofillRefusalFrom,
  isPrivatePartition,
} from "../lib/passwords/hook.ts";
import type { SaveAnswer } from "../lib/passwords/flow.ts";
import { testStore, wireEvent } from "./passwords_helpers.ts";

const SECRET = "Fixture-Autofill-1";
const ORIGIN = "https://accounts.example.com";

const LOGIN: AutofillField[] = [
  { id: "u", type: "email", autocomplete: "username" },
  { id: "p", type: "password", autocomplete: "current-password" },
];

/** A UI that answers from a script and records what it was asked. */
function scriptedUi(
  choose: ChooserAnswer = "cancel",
  save: SaveAnswer = "not-now",
) {
  const asked: {
    choose: ChooserRequest[];
    save: string[];
    windows: (string | undefined)[];
  } = { choose: [], save: [], windows: [] };
  const ui: AutofillUi = {
    choose(req, window) {
      asked.choose.push(req);
      asked.windows.push(window);
      return Promise.resolve(choose);
    },
    askSave(decision, window) {
      asked.save.push(
        `${decision.kind} ${decision.origin} ${decision.username}`,
      );
      asked.windows.push(window);
      return Promise.resolve(save);
    },
  };
  return { ui, asked };
}

/** A hook event on {@linkcode ORIGIN} in Denext's final wire form. */
const wire = (
  event: Record<string, unknown>,
  frame: Record<string, unknown> = {},
) => wireEvent(ORIGIN, event, frame);

async function setup(opts: { choose?: ChooserAnswer; save?: SaveAnswer } = {}) {
  const t = testStore();
  const saved = await t.store.add({
    origin: ORIGIN,
    username: "ada",
    password: SECRET,
  });
  const { ui, asked } = scriptedUi(opts.choose, opts.save);
  const autofill = new Autofill({
    store: t.store,
    ui,
    generate: () => "Generated-Pass-1",
  });
  /** One event through the hook adapter, as the runtime sends it. */
  const send = (
    event: Record<string, unknown>,
    frame?: Record<string, unknown>,
  ) => autofill.handle(autofillEventFromHook(wire(event, frame)));
  /** A form-found of one form, `form-1`. */
  const found = (
    fields: AutofillField[],
    extra: Record<string, unknown> = {},
  ) =>
    send({
      kind: "form-found",
      forms: [{ formId: "form-1", fields }],
      ...extra,
    });
  return { ...t, saved, autofill, asked, send, found };
}

/** Whether an answer carries `value` anywhere. */
const carries = (answer: AutofillAnswer, value: string) =>
  JSON.stringify(answer).includes(value);

Deno.test("fieldRole: autocomplete tokens first, then the input type", () => {
  const role = (type: string, autocomplete = "") =>
    fieldRole({ id: "x", type, autocomplete });
  assertEquals(role("text", "username"), "username");
  assertEquals(role("text", "section-login username"), "username");
  assertEquals(role("email", "email"), "username");
  assertEquals(role("password", "current-password"), "current-password");
  assertEquals(role("password", "new-password"), "new-password");
  assertEquals(role("text", "one-time-code"), "one-time-code");
  assertEquals(role("password", ""), "current-password");
  assertEquals(role("password", "off"), "current-password");
  assertEquals(role("text"), "username");
  assertEquals(role("checkbox"), "other");
});

Deno.test("autofillEventFromHook: the final field names", () => {
  const e = autofillEventFromHook({
    id: 41,
    webviewId: 7,
    windowId: 3,
    partition: null,
    frame: {
      origin: "https://login.example.com",
      topOrigin: ORIGIN,
      sameOriginWithAncestors: false,
    },
    kind: "form-found",
    forms: [{
      formId: "f1",
      fields: [{
        id: "a",
        type: "PASSWORD",
        autocomplete: "new-password",
        minLength: 8,
        maxLength: 20,
        pattern: "[a-z]+",
      }],
    }, { formId: "f2", fields: [] }],
  });
  assertEquals(e, {
    id: 41,
    webviewId: "7",
    windowId: "3",
    origin: "https://login.example.com",
    topOrigin: ORIGIN,
    sameOriginWithAncestors: false,
    kind: "form-found",
    forms: [{
      formId: "f1",
      fields: [{
        id: "a",
        type: "password",
        autocomplete: "new-password",
        minLength: 8,
        maxLength: 20,
        pattern: "[a-z]+",
      }],
    }, { formId: "f2", fields: [] }],
  });
  // A web view's partition; denext's string ids as they are.
  const pick = autofillEventFromHook(wire({
    webviewId: "wv-2",
    windowId: "win-1",
    kind: "pick",
    formId: "f",
    accountId: "generate",
    userActivation: true,
  }));
  assert(pick.kind === "pick");
  assertEquals(
    [pick.webviewId, pick.windowId, pick.partition, pick.accountId],
    ["wv-2", "win-1", "persist:qutty-web", "generate"],
  );
  const submit = autofillEventFromHook(wire({
    kind: "submit",
    formId: "f",
    values: { u: "ada", p: SECRET },
    userActivation: true,
  }));
  assert(submit.kind === "submit");
  assertEquals(submit.values, { u: "ada", p: SECRET });
});

Deno.test("autofillEventFromHook: refuses malformed events", () => {
  for (
    const raw of [
      null,
      [],
      wire({ kind: "nope" }),
      wire({ kind: "focus", formId: "f", fieldId: "x" }, { origin: "" }),
      { ...wire({ kind: "focus", formId: "f", fieldId: "x" }), frame: null },
      { ...wire({ kind: "focus", formId: "f", fieldId: "x" }), id: "1" },
      { ...wire({ kind: "focus", formId: "f", fieldId: "x" }), windowId: -1 },
      { ...wire({ kind: "focus", formId: "f", fieldId: "x" }), partition: 3 },
      wire({ kind: "focus", fieldId: "x" }),
      wire({ kind: "focus", formId: "f" }),
      wire({ kind: "form-found", forms: "x" }),
      wire({ kind: "form-found", forms: [null] }),
      wire({ kind: "form-found", forms: [{ formId: "f", fields: [null] }] }),
      wire({ kind: "pick", formId: "f", userActivation: true }),
      wire({ kind: "submit", formId: "f", values: { p: 5 } }),
      wire({ kind: "submit", formId: "f", values: { p: "p".repeat(5000) } }),
    ]
  ) {
    assertThrows(() => autofillEventFromHook(raw), TypeError);
  }
  // userActivation must be exactly true.
  const e = autofillEventFromHook(wire({
    kind: "key-icon",
    formId: "f",
    fieldId: "x",
    userActivation: "yes",
  }));
  assert(e.kind === "key-icon" && e.userActivation === false);
});

Deno.test("autofillRefusalFrom: the refused event, its kind and the answer's", () => {
  assertEquals(autofillRefusalFrom({ id: 4, kind: "pick", answer: "fill" }), {
    id: 4,
    kind: "pick",
    answer: "fill",
  });
  // As a CustomEvent's detail too.
  assertEquals(
    autofillRefusalFrom({
      detail: { id: 5, kind: "form-found", answer: "offer" },
    }),
    { id: 5, kind: "form-found", answer: "offer" },
  );
  assertEquals(
    autofillRefusalFrom({ id: 4, kind: "x", answer: "fill" }),
    undefined,
  );
  assertEquals(
    autofillRefusalFrom({ kind: "pick", answer: "fill" }),
    undefined,
  );
  assertEquals(autofillRefusalFrom(null), undefined);
});

Deno.test("form-found and focus: the key icon and the accounts' labels, never a value", async () => {
  const { send, found: find, saved } = await setup();
  const found = await find(LOGIN);
  assertEquals(found, {
    kind: "offer",
    fields: ["u", "p"],
    accounts: [{ id: saved.id, label: "ada", site: ORIGIN }],
  });
  assertFalse(carries(found, SECRET));
  const focus = await send({ kind: "focus", formId: "form-1", fieldId: "p" });
  assertEquals(focus.kind, "offer");
  assertFalse(carries(focus, SECRET));
});

Deno.test("form-found with several forms offers each form's fields", async () => {
  const { send } = await setup();
  const answer = await send({
    kind: "form-found",
    forms: [
      { formId: "a", fields: [LOGIN[0]] },
      {
        formId: "b",
        fields: [{ id: "q", type: "password", autocomplete: "" }],
      },
    ],
  });
  assert(answer.kind === "offer");
  assertEquals(answer.fields, ["u", "q"]);
  // Each form is remembered by its own id.
  assertEquals(
    (await send({ kind: "focus", formId: "b", fieldId: "q" })).kind,
    "offer",
  );
});

Deno.test("no fill without a user action: key-icon and pick without userActivation fill nothing", async () => {
  const { send, found, saved, asked } = await setup({
    choose: { entryId: "x" },
  });
  await found(LOGIN);
  assertEquals(
    await send({ kind: "key-icon", formId: "form-1", fieldId: "p" }),
    { kind: "none" },
  );
  assertEquals(
    await send({
      kind: "key-icon",
      formId: "form-1",
      fieldId: "p",
      userActivation: false,
    }),
    { kind: "none" },
  );
  assertEquals(
    await send({ kind: "pick", formId: "form-1", accountId: saved.id }),
    { kind: "none" },
  );
  assertEquals(asked.choose.length, 0, "the chooser was not even asked");
});

Deno.test("the key icon with one exact account fills it, and counts the use", async () => {
  const { send, found, saved, store } = await setup();
  await found(LOGIN);
  assertEquals(
    await send({
      kind: "key-icon",
      formId: "form-1",
      fieldId: "p",
      userActivation: true,
    }),
    { kind: "fill", values: { u: "ada", p: SECRET } },
  );
  assertEquals((await store.get(saved.id))!.timesUsed, 1);
});

Deno.test("a cross-origin frame always goes through the chooser, in the event's window", async () => {
  const { send, asked } = await setup({ choose: "cancel" });
  const frame = {
    sameOriginWithAncestors: false,
    topOrigin: "https://news.example.org",
  };
  await send({
    kind: "form-found",
    forms: [{ formId: "form-1", fields: LOGIN }],
  }, frame);
  assertEquals(
    await send({
      kind: "key-icon",
      formId: "form-1",
      fieldId: "p",
      userActivation: true,
    }, frame),
    { kind: "none" },
  );
  assertEquals(asked.choose.length, 1);
  assertEquals(asked.choose[0].origin, ORIGIN);
  assertEquals(asked.windows, ["3"]);
});

Deno.test("several accounts, or a subdomain's, go through the chooser", async () => {
  const { send, found, store, asked } = await setup({ choose: "cancel" });
  const other = await store.add({
    origin: "https://example.com",
    username: "bob",
    password: "Fixture-Bob",
  });
  const offer = await found(LOGIN);
  assert(offer.kind === "offer");
  // The in-page chooser's labels name another site's account by its site.
  assertEquals(offer.accounts.map((a) => a.label), [
    "ada",
    "bob (example.com)",
  ]);
  assertEquals(
    await send({
      kind: "key-icon",
      formId: "form-1",
      fieldId: "u",
      userActivation: true,
    }),
    { kind: "none" },
  );
  assertEquals(asked.choose.length, 1);
  assertEquals(
    asked.choose[0].accounts.map((a) => [a.username, a.exact]),
    [["ada", true], ["bob", false]],
  );
  assertFalse(
    JSON.stringify(asked.choose).includes(SECRET),
    "the chooser gets names only",
  );
  assertEquals(asked.choose[0].accounts[1].id, other.id);
});

Deno.test("the chooser's pick fills that account", async () => {
  const { store } = await setup();
  const bob = await store.add({
    origin: ORIGIN,
    username: "bob",
    password: "Fixture-Bob",
  });
  const { ui } = scriptedUi({ entryId: bob.id });
  const autofill = new Autofill({ store, ui });
  const go = (e: Record<string, unknown>) =>
    autofill.handle(autofillEventFromHook(wire(e)));
  await go({ kind: "form-found", forms: [{ formId: "f", fields: LOGIN }] });
  assertEquals(
    await go({
      kind: "key-icon",
      formId: "f",
      fieldId: "u",
      userActivation: true,
    }),
    { kind: "fill", values: { u: "bob", p: "Fixture-Bob" } },
  );
});

Deno.test("an in-page chooser pick fills the picked account", async () => {
  const { send, found, store } = await setup();
  const bob = await store.add({
    origin: ORIGIN,
    username: "bob",
    password: "Fixture-Bob",
  });
  await found(LOGIN);
  assertEquals(
    await send({
      kind: "pick",
      formId: "form-1",
      accountId: bob.id,
      userActivation: true,
    }),
    { kind: "fill", values: { u: "bob", p: "Fixture-Bob" } },
  );
});

Deno.test("a pick of an account the origin is not offered fills nothing", async () => {
  const { send, found, store } = await setup();
  const elsewhere = await store.add({
    origin: "https://evil.example.net",
    username: "x",
    password: "Fixture-X",
  });
  const httpOne = await store.add({
    origin: "http://accounts.example.com",
    username: "y",
    password: "Fixture-Y",
  });
  await found(LOGIN);
  for (const id of [elsewhere.id, httpOne.id, "no-such-id"]) {
    assertEquals(
      await send({
        kind: "pick",
        formId: "form-1",
        accountId: id,
        userActivation: true,
      }),
      { kind: "none" },
    );
  }
});

Deno.test("a form reported by another origin or web view, or never reported, gets nothing", async () => {
  const { send, found, saved } = await setup();
  await found(LOGIN);
  const pick = {
    kind: "pick",
    formId: "form-1",
    accountId: saved.id,
    userActivation: true,
  };
  assertEquals(await send(pick, { origin: "https://evil.example.net" }), {
    kind: "none",
  });
  assertEquals(await send({ ...pick, webviewId: 8 }), { kind: "none" });
  assertEquals(
    await send({
      kind: "key-icon",
      formId: "unknown",
      fieldId: "p",
      userActivation: true,
    }),
    { kind: "none" },
  );
});

Deno.test("autocomplete hints: new-password offers the generator, one-time-code is left alone", async () => {
  const { send, found: find, asked } = await setup({ choose: "generate" });
  const signup: AutofillField[] = [
    { id: "u", type: "text", autocomplete: "username" },
    { id: "n1", type: "password", autocomplete: "new-password", minLength: 12 },
    { id: "n2", type: "password", autocomplete: "new-password" },
    { id: "otp", type: "text", autocomplete: "one-time-code" },
  ];
  const found = await find(signup);
  assert(found.kind === "offer");
  assertEquals(found.generate, true);
  assertFalse(found.fields.includes("otp"));
  assertEquals(
    await send({ kind: "focus", formId: "form-1", fieldId: "otp" }),
    { kind: "none" },
  );
  assertEquals(
    await send({
      kind: "key-icon",
      formId: "form-1",
      fieldId: "otp",
      userActivation: true,
    }),
    { kind: "none" },
  );
  assertEquals(
    await send({
      kind: "key-icon",
      formId: "form-1",
      fieldId: "n1",
      userActivation: true,
    }),
    {
      kind: "fill",
      values: { n1: "Generated-Pass-1", n2: "Generated-Pass-1" },
    },
  );
  assertEquals(asked.choose[0].generated, "Generated-Pass-1");
  // "Suggest a strong password" picked in the in-page chooser; never on a login form.
  assertEquals(
    (await send({
      kind: "pick",
      formId: "form-1",
      accountId: "generate",
      userActivation: true,
    })).kind,
    "fill",
  );
  await send({
    kind: "form-found",
    forms: [{ formId: "login", fields: LOGIN }],
  });
  assertEquals(
    await send({
      kind: "pick",
      formId: "login",
      accountId: "generate",
      userActivation: true,
    }),
    { kind: "none" },
  );
});

Deno.test("the generator gets the field's minlength, maxlength and pattern", async () => {
  const t = testStore();
  const hints: unknown[] = [];
  const { ui } = scriptedUi("generate");
  const autofill = new Autofill({
    store: t.store,
    ui,
    generate: (h) => {
      hints.push(h);
      return "x";
    },
  });
  await autofill.handle(autofillEventFromHook(wire({
    kind: "form-found",
    forms: [{
      formId: "f",
      fields: [{
        id: "n",
        type: "password",
        autocomplete: "new-password",
        minLength: 8,
        maxLength: 16,
        pattern: "[a-z]+",
      }],
    }],
  })));
  await autofill.handle(autofillEventFromHook(wire({
    kind: "key-icon",
    formId: "f",
    fieldId: "n",
    userActivation: true,
  })));
  assertEquals(hints, [{ minLength: 8, maxLength: 16, pattern: "[a-z]+" }]);
});

/** Report the login form, then submit it with `values`. */
async function submitLogin(
  s: Awaited<ReturnType<typeof setup>>,
  values: Record<string, string>,
  extra: Record<string, unknown> = {},
) {
  await s.found(LOGIN, extra);
  return await s.send({
    kind: "submit",
    formId: "form-1",
    values,
    userActivation: true,
    ...extra,
  });
}

Deno.test("submit: asks to save a new login, update a changed one, nothing for the same", async () => {
  const s = await setup({ save: "save" });
  const { asked, store } = s;
  // A submit takes no answer.
  assertEquals(await submitLogin(s, { u: "ada", p: SECRET }), { kind: "none" });
  assertEquals(asked.save, []);
  await submitLogin(s, { u: "bob", p: "Fixture-New" });
  assertEquals(asked.save, [`save ${ORIGIN} bob`]);
  assertEquals(asked.windows, ["3"]);
  assert(await store.find(ORIGIN, "bob"));
  await submitLogin(s, { u: "ada", p: "Fixture-Changed" });
  assertEquals(asked.save[1], `update ${ORIGIN} ada`);
  assertEquals(
    await store.reveal((await store.find(ORIGIN, "ada"))!.id),
    "Fixture-Changed",
  );
  // A form never reported: its roles are unknown, nothing is asked.
  await s.send({
    kind: "submit",
    formId: "never-seen",
    values: { u: "carol", p: "Fixture-C" },
    userActivation: true,
  });
  assertEquals(asked.save.length, 2);
});

Deno.test("submit: Never for this site stops the question; the switch off too", async () => {
  const s = await setup({ save: "never" });
  const { asked, store } = s;
  await submitLogin(s, { u: "bob", p: "Fixture-New" });
  assertEquals(asked.save.length, 1);
  assertEquals(await store.neverSites(), [ORIGIN]);
  await submitLogin(s, { u: "carol", p: "Fixture-New" });
  assertEquals(asked.save.length, 1, "not asked again");
  await store.removeNever(ORIGIN);
  await store.setOfferToSave(false);
  await submitLogin(s, { u: "carol", p: "Fixture-New" });
  assertEquals(asked.save.length, 1, "the switch is off");
});

Deno.test("private windows: never asked to save, but filling works", async () => {
  const s = await setup({ save: "save" });
  const { send, asked, store } = s;
  const priv = { partition: "ephemeral:ws-1a2b" };
  await submitLogin(s, { u: "bob", p: "Fixture-Private" }, priv);
  assertEquals(asked.save, []);
  assertEquals(await store.find(ORIGIN, "bob"), undefined);
  await s.found(LOGIN, priv);
  assertEquals(
    (await send({
      ...priv,
      kind: "key-icon",
      formId: "form-1",
      fieldId: "p",
      userActivation: true,
    })).kind,
    "fill",
  );
  assert(isPrivatePartition("ephemeral:ws-1"));
  assertFalse(isPrivatePartition("persist:default"));
  assertFalse(isPrivatePartition(undefined));
});

Deno.test("a refused fill is not retried for that event, and the password is not read again", async () => {
  const { autofill, found, store, saved } = await setup();
  await found(LOGIN);
  let reads = 0;
  const reveal = store.reveal.bind(store);
  store.reveal = (id: string) => {
    reads++;
    return reveal(id);
  };
  const raw = wire({
    kind: "key-icon",
    formId: "form-1",
    fieldId: "p",
    userActivation: true,
  });
  const event = autofillEventFromHook(raw);
  assertEquals((await autofill.handle(event)).kind, "fill");
  assertEquals(reads, 1);
  // The runtime refused it (not consumed: the event could be answered again) ...
  autofill.refused({ id: event.id, kind: "key-icon", answer: "fill" });
  // ... but the same event gets no second, blind fill, and nothing is read.
  assertEquals(await autofill.handle(event), { kind: "none" });
  assertEquals(
    await autofill.handle(autofillEventFromHook({
      ...raw,
      kind: "pick",
      accountId: saved.id,
    })),
    { kind: "none" },
  );
  assertEquals(reads, 1);
  // A refused offer changes nothing; a new click is a new event, and fills.
  autofill.refused({ id: 999, kind: "form-found", answer: "offer" });
  const again = autofillEventFromHook(wire({
    kind: "key-icon",
    formId: "form-1",
    fieldId: "p",
    userActivation: true,
  }));
  assertEquals((await autofill.handle(again)).kind, "fill");
  assertEquals(reads, 2);
});
