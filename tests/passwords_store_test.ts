// lib/passwords/store.ts, reuse.ts and flow.ts: values only ever in the vault (the in-memory test
// double, never the real keychain), the metadata file without one, the store's invariants, the
// local reuse check, and the save / update / never flow.

import {
  assert,
  assertEquals,
  assertFalse,
  assertRejects,
  assertStringIncludes,
} from "@std/assert";
import { reusedPasswords } from "../lib/passwords/reuse.ts";
import {
  applySaveAnswer,
  decideSave,
  type SaveContext,
} from "../lib/passwords/flow.ts";
import {
  memoryPasswordIo,
  memoryVault,
  PasswordStore,
  secretStoreVault,
} from "../lib/passwords/store.ts";
import { engine, testStore } from "./passwords_helpers.ts";

const SECRET_A = "Fixture-Secret-A-1";
const SECRET_B = "Fixture-Secret-B-2";

Deno.test("store: a value is in the vault only, never in the metadata file", async () => {
  const { store, vault, io } = testStore();
  const e = await store.add({
    origin: "https://accounts.example.com/login?next=/",
    username: "ada",
    password: SECRET_A,
    note: "work",
  });
  assertEquals(e.origin, "https://accounts.example.com");
  assertEquals(e.signonRealm, "example.com");
  assertEquals(vault.values.get(e.id), SECRET_A);
  assert(io.text !== null);
  assertFalse(io.text!.includes(SECRET_A), "a value in passwords.json");
  await store.update(e.id, { password: SECRET_B });
  assertFalse(io.text!.includes(SECRET_B));
  assertEquals(vault.values.get(e.id), SECRET_B);
  assertEquals(await store.reveal(e.id), SECRET_B);
  // Nothing the store returns as metadata carries one either.
  assertFalse(JSON.stringify(await store.list()).includes(SECRET_B));
});

Deno.test("store: a value smuggled into the file is dropped, never written back", async () => {
  const io = memoryPasswordIo(JSON.stringify({
    version: 1,
    offerToSave: true,
    never: ["https://never.example.com/path", "ftp://x"],
    entries: [{
      id: "abcdefgh12345678",
      origin: "https://example.com",
      username: "ada",
      password: SECRET_A,
      value: SECRET_A,
      createdAt: 5,
      timesUsed: 2,
    }, { id: "bad id!", origin: "https://example.com", username: "x" }],
  }));
  const vault = memoryVault();
  const store = new PasswordStore({ vault, io });
  const [only] = await store.list();
  assertEquals(Object.keys(only).sort(), [
    "createdAt",
    "id",
    "lastUsedAt",
    "origin",
    "signonRealm",
    "timesUsed",
    "updatedAt",
    "username",
  ]);
  assertEquals(await store.neverSites(), ["https://never.example.com"]);
  await store.setOfferToSave(false);
  assertFalse(io.text!.includes(SECRET_A));
});

Deno.test("store: an unreadable file is never replaced by an empty list", async () => {
  const io = memoryPasswordIo("{not json");
  const store = new PasswordStore({ vault: memoryVault(), io });
  await assertRejects(() => store.list(), Error, "could not be read");
  await assertRejects(() =>
    store.add({ origin: "https://a.example", username: "", password: "x" })
  );
  assertEquals(io.text, "{not json");
});

Deno.test("store: one entry per origin and user name; saving again changes the value", async () => {
  const { store, vault } = testStore();
  const a = await store.add({
    origin: "https://example.com",
    username: "ada",
    password: SECRET_A,
  });
  const b = await store.add({
    origin: "https://example.com/other",
    username: "ada",
    password: SECRET_B,
  });
  assertEquals(a.id, b.id);
  assertEquals((await store.list()).length, 1);
  assertEquals(vault.values.get(a.id), SECRET_B);
  await store.add({
    origin: "http://example.com",
    username: "ada",
    password: SECRET_A,
  });
  assertEquals((await store.list()).length, 2, "http is another origin");
});

Deno.test("store: only http(s) sites, and no empty or oversized values", async () => {
  const { store, vault } = testStore();
  await assertRejects(() =>
    store.add({ origin: "ftp://x.example", username: "a", password: "p" })
  );
  await assertRejects(() =>
    store.add({ origin: "https://x.example", username: "a", password: "" })
  );
  await assertRejects(() =>
    store.add({
      origin: "https://x.example",
      username: "a",
      password: "p".repeat(5000),
    })
  );
  assertEquals(vault.values.size, 0);
});

Deno.test("store: a failed write leaves neither a row nor a value", async () => {
  const vault = memoryVault();
  const io = memoryPasswordIo();
  io.write = () => {
    throw new Error("disk full");
  };
  const store = new PasswordStore({ vault, io });
  await assertRejects(
    () =>
      store.add({
        origin: "https://example.com",
        username: "a",
        password: SECRET_A,
      }),
    Error,
    "disk full",
  );
  assertEquals(vault.values.size, 0);
  assertEquals(await store.list(), []);
});

Deno.test("store: update renames, edits the note, refuses a clash; delete removes the value", async () => {
  const { store, vault, tick } = testStore();
  const a = await store.add({
    origin: "https://example.com",
    username: "ada",
    password: SECRET_A,
  });
  await store.add({
    origin: "https://example.com",
    username: "bob",
    password: SECRET_B,
  });
  tick();
  const renamed = await store.update(a.id, { username: "ada2", note: "n" });
  assertEquals([renamed.username, renamed.note], ["ada2", "n"]);
  assert(renamed.updatedAt > renamed.createdAt);
  assertEquals((await store.update(a.id, { note: "" })).note, undefined);
  await assertRejects(
    () => store.update(a.id, { username: "bob" }),
    Error,
    "saved already",
  );
  assertEquals(await store.delete(a.id), true);
  assertFalse(vault.values.has(a.id));
  assertEquals(await store.delete(a.id), false);
  await assertRejects(() => store.reveal(a.id));
});

Deno.test("store: a value the vault could not delete keeps its row", async () => {
  const { store, vault } = testStore();
  const a = await store.add({
    origin: "https://example.com",
    username: "ada",
    password: SECRET_A,
  });
  vault.delete = () => Promise.reject(new Error("locked"));
  await assertRejects(() => store.delete(a.id), Error, "locked");
  assertEquals((await store.list()).length, 1);
});

Deno.test("store: markUsed counts fills", async () => {
  const { store, tick } = testStore();
  const a = await store.add({
    origin: "https://example.com",
    username: "ada",
    password: SECRET_A,
  });
  tick(500);
  await store.markUsed(a.id);
  await store.markUsed(a.id);
  const e = (await store.get(a.id))!;
  assertEquals(e.timesUsed, 2);
  assertEquals(e.lastUsedAt, 1_000_500);
});

Deno.test("store: import plans, then saves new, updates changed, skips the same and repeats", async () => {
  const { store, vault } = testStore();
  const kept = await store.add({
    origin: "https://example.com",
    username: "ada",
    password: SECRET_A,
  });
  const changed = await store.add({
    origin: "https://git.example.org",
    username: "ada",
    password: "old",
  });
  const items = [
    {
      origin: "https://example.com/login",
      username: "ada",
      password: SECRET_A,
    },
    { origin: "https://git.example.org", username: "ada", password: SECRET_B },
    {
      origin: "https://new.example.net",
      username: "n",
      password: "Fixture-New",
    },
    {
      origin: "https://new.example.net",
      username: "n",
      password: "Fixture-Repeat",
    },
  ];
  const plan = await store.planImport(items);
  assertEquals(plan, { added: 1, updated: 1, unchanged: 2 });
  assertEquals((await store.list()).length, 2, "a plan changes nothing");
  assertEquals(await store.import(items), plan);
  assertEquals((await store.list()).length, 3);
  assertEquals(vault.values.get(kept.id), SECRET_A);
  assertEquals(vault.values.get(changed.id), SECRET_B);
  const added = (await store.find("https://new.example.net", "n"))!;
  assertEquals(vault.values.get(added.id), "Fixture-New");
});

Deno.test("secretStoreVault: values under password.<id> in the extension's store", async () => {
  const backing = new Map<string, string>();
  const vault = secretStoreVault(() => ({
    get: (k) => Promise.resolve(backing.get(k) ?? null),
    set: (k, v) => {
      backing.set(k, v);
      return Promise.resolve();
    },
    delete: (k) => {
      backing.delete(k);
      return Promise.resolve();
    },
  }));
  await vault.set("abc", SECRET_A);
  assertEquals([...backing.keys()], ["password.abc"]);
  assertEquals(await vault.get("abc"), SECRET_A);
  await vault.delete("abc");
  assertEquals(backing.size, 0);
  await assertRejects(
    () => secretStoreVault(() => undefined).get("x"),
    Error,
    "not available",
  );
});

// ---- Reuse ----------------------------------------------------------------------------------

Deno.test("reusedPasswords: across sites only, with how many other sites", () => {
  const out = reusedPasswords([
    { id: "a", signonRealm: "example.com", password: "same" },
    { id: "b", signonRealm: "example.org", password: "same" },
    { id: "c", signonRealm: "example.net", password: "same" },
    { id: "d", signonRealm: "example.com", password: "mine" },
    { id: "e", signonRealm: "example.com", password: "mine" },
    { id: "f", signonRealm: "other.com", password: "unique" },
  ]);
  assertEquals(Object.fromEntries(out), { a: 2, b: 2, c: 2 });
});

// ---- The save flow --------------------------------------------------------------------------

const ctx = (over: Partial<SaveContext> = {}): SaveContext => ({
  isPrivate: false,
  offerToSave: true,
  never: [],
  saved: [],
  ...over,
});

const page = engine("https://example.com");

Deno.test("decideSave: nothing in a private window, when off, or for a Never site", () => {
  const sub = { username: "ada", password: SECRET_A };
  assertEquals(decideSave(page, sub, ctx({ isPrivate: true })), {
    kind: "none",
    reason: "private",
  });
  assertEquals(decideSave(page, sub, ctx({ offerToSave: false })), {
    kind: "none",
    reason: "off",
  });
  assertEquals(
    decideSave(page, sub, ctx({ never: ["https://example.com"] })),
    { kind: "none", reason: "never" },
  );
  assertEquals(
    decideSave(page, { username: "ada", password: "" }, ctx()),
    { kind: "none", reason: "no-password" },
  );
  assertEquals(
    decideSave(engine("file:///x"), sub, ctx()),
    { kind: "none", reason: "not-web" },
  );
});

Deno.test("decideSave: save new, update changed, nothing when already saved", async () => {
  const { store } = testStore();
  const e = await store.add({
    origin: "https://example.com",
    username: "ada",
    password: SECRET_A,
  });
  const saved = [{ entry: e, password: SECRET_A }];
  assertEquals(
    decideSave(page, { username: "bob", password: SECRET_B }, ctx({ saved })),
    {
      kind: "save",
      origin: "https://example.com",
      username: "bob",
      password: SECRET_B,
    },
  );
  assertEquals(
    decideSave(page, { username: "ada", password: SECRET_B }, ctx({ saved })),
    {
      kind: "update",
      origin: "https://example.com",
      entryId: e.id,
      username: "ada",
      password: SECRET_B,
    },
  );
  assertEquals(
    decideSave(page, { username: "ada", password: SECRET_A }, ctx({ saved })),
    { kind: "none", reason: "saved" },
  );
  // A change-password form without a user name: the entry whose current password it had.
  assertEquals(
    decideSave(page, {
      username: "",
      password: SECRET_A,
      newPassword: SECRET_B,
    }, ctx({ saved })),
    {
      kind: "update",
      origin: "https://example.com",
      entryId: e.id,
      username: "ada",
      password: SECRET_B,
    },
  );
});

Deno.test("applySaveAnswer: Save stores, Never lists the site, Not now does nothing", async () => {
  const { store, vault } = testStore();
  const decision = decideSave(
    page,
    { username: "ada", password: SECRET_A },
    ctx(),
  );
  assertEquals(decision.kind, "save");

  await applySaveAnswer(store, decision, "not-now");
  assertEquals(await store.list(), []);
  assertEquals(await store.neverSites(), []);

  await applySaveAnswer(store, decision, "save");
  const [e] = await store.list();
  assertEquals(vault.values.get(e.id), SECRET_A);

  const update = decideSave(
    page,
    { username: "ada", password: SECRET_B },
    ctx({
      saved: [{ entry: e, password: SECRET_A }],
    }),
  );
  await applySaveAnswer(store, update, "save");
  assertEquals(vault.values.get(e.id), SECRET_B);

  await applySaveAnswer(store, update, "never");
  assertEquals(await store.neverSites(), ["https://example.com"]);
  assertEquals(
    decideSave(
      page,
      { username: "x", password: "y" },
      ctx({ never: await store.neverSites() }),
    ).kind,
    "none",
  );
  await store.removeNever("https://example.com");
  assertEquals(await store.neverSites(), []);
  assertStringIncludes(JSON.stringify(await store.list()), "ada");
});

Deno.test("store: an import whose file write fails takes its values back", async () => {
  const { store, vault, io } = testStore();
  const e = await store.add({
    origin: "https://example.com",
    username: "ada",
    password: SECRET_A,
  });
  io.write = () => {
    throw new Error("disk full");
  };
  await assertRejects(
    () =>
      store.import([
        { origin: "https://example.com", username: "ada", password: SECRET_B },
        { origin: "https://new.example.net", username: "n", password: "x" },
      ]),
    Error,
    "disk full",
  );
  assertEquals([...vault.values.entries()], [[e.id, SECRET_A]]);
  assertEquals((await store.list()).length, 1);
});
