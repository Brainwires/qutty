// lib/passwords/autofill.ts and hook.ts: no value without a trusted user action, the page's
// autocomplete hints, the chooser, the save question after a submit, and private windows.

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
  isPrivatePartition,
} from "../lib/passwords/hook.ts";
import type { SaveAnswer } from "../lib/passwords/flow.ts";
import { testStore } from "./passwords_helpers.ts";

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
  const asked: { choose: ChooserRequest[]; save: string[] } = {
    choose: [],
    save: [],
  };
  const ui: AutofillUi = {
    choose(req) {
      asked.choose.push(req);
      return Promise.resolve(choose);
    },
    askSave(decision) {
      asked.save.push(
        `${decision.kind} ${decision.origin} ${decision.username}`,
      );
      return Promise.resolve(save);
    },
  };
  return { ui, asked };
}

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
  /** One event through the hook adapter, as the extension sends it. */
  const send = (event: Record<string, unknown>) =>
    autofill.handle(autofillEventFromHook({
      origin: ORIGIN,
      sameOriginWithAncestors: true,
      tileId: "tile-1",
      formId: "form-1",
      ...event,
    }));
  return { ...t, saved, autofill, asked, send };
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

Deno.test("form-found and focus: the key icon and the accounts' names, never a value", async () => {
  const { send, saved } = await setup();
  const found = await send({ kind: "form-found", fields: LOGIN });
  assertEquals(found, {
    kind: "offer",
    fieldIds: ["u", "p"],
    accounts: [{ id: saved.id, username: "ada", origin: ORIGIN, exact: true }],
    generate: false,
  });
  assertFalse(carries(found, SECRET));
  const focus = await send({ kind: "focus", fieldId: "p" });
  assertEquals(focus.kind, "offer");
  assertFalse(carries(focus, SECRET));
});

Deno.test("no fill without a user action: key-icon and pick without userActivation fill nothing", async () => {
  const { send, saved, asked } = await setup({ choose: { entryId: "x" } });
  await send({ kind: "form-found", fields: LOGIN });
  assertEquals(await send({ kind: "key-icon", fieldId: "p" }), {
    kind: "none",
  });
  assertEquals(
    await send({ kind: "key-icon", fieldId: "p", userActivation: false }),
    { kind: "none" },
  );
  assertEquals(await send({ kind: "pick", fieldId: "u", choice: saved.id }), {
    kind: "none",
  });
  assertEquals(asked.choose.length, 0, "the chooser was not even asked");
});

Deno.test("the key icon with one exact account fills it, and counts the use", async () => {
  const { send, saved, store } = await setup();
  await send({ kind: "form-found", fields: LOGIN });
  assertEquals(
    await send({ kind: "key-icon", fieldId: "p", userActivation: true }),
    {
      kind: "fill",
      values: [{ fieldId: "u", value: "ada" }, { fieldId: "p", value: SECRET }],
    },
  );
  assertEquals((await store.get(saved.id))!.timesUsed, 1);
});

Deno.test("several accounts, or a subdomain's, go through the chooser", async () => {
  const { send, store, asked } = await setup({ choose: "cancel" });
  const other = await store.add({
    origin: "https://example.com",
    username: "bob",
    password: "Fixture-Bob",
  });
  await send({ kind: "form-found", fields: LOGIN });
  assertEquals(
    await send({ kind: "key-icon", fieldId: "u", userActivation: true }),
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
  const t = testStore();
  await t.store.add({ origin: ORIGIN, username: "ada", password: SECRET });
  const bob = await t.store.add({
    origin: ORIGIN,
    username: "bob",
    password: "Fixture-Bob",
  });
  const { ui } = scriptedUi({ entryId: bob.id });
  const autofill = new Autofill({ store: t.store, ui });
  const base = {
    origin: ORIGIN,
    sameOriginWithAncestors: true,
    tileId: "t",
    formId: "f",
  };
  await autofill.handle(
    autofillEventFromHook({ ...base, kind: "form-found", fields: LOGIN }),
  );
  assertEquals(
    await autofill.handle(
      autofillEventFromHook({
        ...base,
        kind: "key-icon",
        fieldId: "u",
        userActivation: true,
      }),
    ),
    {
      kind: "fill",
      values: [{ fieldId: "u", value: "bob" }, {
        fieldId: "p",
        value: "Fixture-Bob",
      }],
    },
  );
});

Deno.test("an in-page chooser pick fills the picked account", async () => {
  const { send, store } = await setup();
  const bob = await store.add({
    origin: ORIGIN,
    username: "bob",
    password: "Fixture-Bob",
  });
  await send({ kind: "form-found", fields: LOGIN });
  assertEquals(
    await send({
      kind: "pick",
      fieldId: "u",
      choice: bob.id,
      userActivation: true,
    }),
    {
      kind: "fill",
      values: [{ fieldId: "u", value: "bob" }, {
        fieldId: "p",
        value: "Fixture-Bob",
      }],
    },
  );
});

Deno.test("a pick of an account the origin is not offered fills nothing", async () => {
  const { send, store } = await setup();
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
  await send({ kind: "form-found", fields: LOGIN });
  for (const id of [elsewhere.id, httpOne.id, "no-such-id"]) {
    assertEquals(
      await send({
        kind: "pick",
        fieldId: "u",
        choice: id,
        userActivation: true,
      }),
      { kind: "none" },
    );
  }
});

Deno.test("a form reported by another origin, or never reported, gets nothing", async () => {
  const { autofill, send, saved } = await setup();
  await send({ kind: "form-found", fields: LOGIN });
  const fromElsewhere = await autofill.handle(autofillEventFromHook({
    origin: "https://evil.example.net",
    sameOriginWithAncestors: true,
    tileId: "tile-1",
    formId: "form-1",
    kind: "pick",
    fieldId: "u",
    choice: saved.id,
    userActivation: true,
  }));
  assertEquals(fromElsewhere, { kind: "none" });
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
  const { send, asked } = await setup({ choose: "generate" });
  const signup: AutofillField[] = [
    { id: "u", type: "text", autocomplete: "username" },
    { id: "n1", type: "password", autocomplete: "new-password", minLength: 12 },
    { id: "n2", type: "password", autocomplete: "new-password" },
    { id: "otp", type: "text", autocomplete: "one-time-code" },
  ];
  const found = await send({ kind: "form-found", fields: signup });
  assert(found.kind === "offer");
  assertEquals(found.generate, true);
  assertFalse(found.fieldIds.includes("otp"));
  assertEquals(await send({ kind: "focus", fieldId: "otp" }), { kind: "none" });
  assertEquals(
    await send({ kind: "key-icon", fieldId: "otp", userActivation: true }),
    { kind: "none" },
  );
  assertEquals(
    await send({ kind: "key-icon", fieldId: "n1", userActivation: true }),
    {
      kind: "fill",
      values: [
        { fieldId: "n1", value: "Generated-Pass-1" },
        { fieldId: "n2", value: "Generated-Pass-1" },
      ],
    },
  );
  assertEquals(asked.choose[0].generated, "Generated-Pass-1");
  // "Use a strong password" picked in the in-page chooser; never on a login field.
  assertEquals(
    (await send({
      kind: "pick",
      fieldId: "n2",
      choice: "generate",
      userActivation: true,
    })).kind,
    "fill",
  );
  assertEquals(
    await send({
      kind: "pick",
      fieldId: "u",
      choice: "generate",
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
  const base = {
    origin: ORIGIN,
    sameOriginWithAncestors: true,
    tileId: "t",
    formId: "f",
  };
  await autofill.handle(autofillEventFromHook({
    ...base,
    kind: "form-found",
    fields: [{
      id: "n",
      type: "password",
      autocomplete: "new-password",
      minLength: 8,
      maxLength: 16,
      pattern: "[a-z]+",
    }],
  }));
  await autofill.handle(
    autofillEventFromHook({
      ...base,
      kind: "key-icon",
      fieldId: "n",
      userActivation: true,
    }),
  );
  assertEquals(hints, [{ minLength: 8, maxLength: 16, pattern: "[a-z]+" }]);
});

Deno.test("submit: asks to save a new login, update a changed one, nothing for the same", async () => {
  const { send, asked, store } = await setup({ save: "save" });
  await send({ kind: "submit", username: "ada", password: SECRET });
  assertEquals(asked.save, []);
  await send({ kind: "submit", username: "bob", password: "Fixture-New" });
  assertEquals(asked.save, [`save ${ORIGIN} bob`]);
  assert(await store.find(ORIGIN, "bob"));
  await send({ kind: "submit", username: "ada", password: "Fixture-Changed" });
  assertEquals(asked.save[1], `update ${ORIGIN} ada`);
  assertEquals(
    await store.reveal((await store.find(ORIGIN, "ada"))!.id),
    "Fixture-Changed",
  );
});

Deno.test("submit: Never for this site stops the question; the switch off too", async () => {
  const { send, asked, store } = await setup({ save: "never" });
  await send({ kind: "submit", username: "bob", password: "Fixture-New" });
  assertEquals(asked.save.length, 1);
  assertEquals(await store.neverSites(), [ORIGIN]);
  await send({ kind: "submit", username: "carol", password: "Fixture-New" });
  assertEquals(asked.save.length, 1, "not asked again");
  await store.removeNever(ORIGIN);
  await store.setOfferToSave(false);
  await send({ kind: "submit", username: "carol", password: "Fixture-New" });
  assertEquals(asked.save.length, 1, "the switch is off");
});

Deno.test("private windows: never asked to save, but filling works", async () => {
  const { send, asked, store } = await setup({ save: "save" });
  const priv = { partition: "ephemeral:ws-1a2b" };
  await send({
    ...priv,
    kind: "submit",
    username: "bob",
    password: "Fixture-Private",
  });
  assertEquals(asked.save, []);
  assertEquals(await store.find(ORIGIN, "bob"), undefined);
  await send({ ...priv, kind: "form-found", fields: LOGIN });
  assertEquals(
    (await send({
      ...priv,
      kind: "key-icon",
      fieldId: "p",
      userActivation: true,
    })).kind,
    "fill",
  );
  assert(isPrivatePartition("ephemeral:ws-1"));
  assertFalse(isPrivatePartition("persist:default"));
  assertFalse(isPrivatePartition(undefined));
});

Deno.test("autofillEventFromHook: refuses malformed events", () => {
  const base = {
    origin: ORIGIN,
    sameOriginWithAncestors: true,
    tileId: "t",
    formId: "f",
  };
  for (
    const raw of [
      null,
      [],
      { ...base, kind: "nope" },
      { ...base, origin: "", kind: "focus", fieldId: "x" },
      { ...base, tileId: 3, kind: "focus", fieldId: "x" },
      { ...base, kind: "focus" },
      { ...base, kind: "form-found", fields: "x" },
      { ...base, kind: "form-found", fields: [null] },
      { ...base, kind: "submit", username: "a", password: 5 },
      { ...base, kind: "submit", username: "a", password: "p".repeat(5000) },
    ]
  ) {
    assertThrows(() => autofillEventFromHook(raw), TypeError);
  }
  // userActivation must be exactly true.
  const e = autofillEventFromHook({
    ...base,
    kind: "key-icon",
    fieldId: "x",
    userActivation: "yes",
  });
  assert(e.kind === "key-icon" && e.userActivation === false);
});
