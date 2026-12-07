// desktop/passwords.ts: the OS message boxes Qutty asks (Cancel the default where it guards a
// value, site text cleaned), reveal / copy / export only after a confirmation (and verification
// once there is one), the import preview, commit and trash, and the hook adapter's refusals.
// Over the in-memory vault: the real keychain is never touched.

import {
  assert,
  assertEquals,
  assertFalse,
  assertRejects,
  assertStringIncludes,
} from "@std/assert";
import type { DesktopConfirmOptions } from "denext/desktop";
import {
  chooserQuestion,
  cleanLabel,
  exportQuestion,
  nativePrompter,
  PasswordService,
  revealQuestion,
  saveQuestion,
  type UserVerifier,
} from "../desktop/passwords.ts";
import { parseImport } from "../lib/passwords/csv.ts";
import { fixture, testStore } from "./passwords_helpers.ts";

const SECRET = "Fixture-Service-1";

/** A message box that presses `button` (by label; `null` dismisses) and records each box. */
function box(button: string | null) {
  const shown: DesktopConfirmOptions[] = [];
  const confirm = (o: DesktopConfirmOptions) => {
    shown.push(o);
    if (button === null) return Promise.resolve(null);
    const i = o.buttons!.indexOf(button);
    return Promise.resolve(i < 0 ? null : i);
  };
  return { confirm, shown };
}

async function service(
  button: string | null,
  opts: {
    uv?: UserVerifier;
    files?: Record<string, string>;
    trash?: string[];
  } = {},
) {
  const t = testStore();
  const e = await t.store.add({
    origin: "https://example.com",
    username: "ada",
    password: SECRET,
  });
  const b = box(button);
  const trashed: string[] = opts.trash ?? [];
  const svc = new PasswordService({
    store: t.store,
    prompter: nativePrompter(b.confirm),
    uv: opts.uv,
    readFile: (path) => {
      const text = opts.files?.[path];
      return text === undefined
        ? Promise.reject(new Error("ENOENT"))
        : Promise.resolve(text);
    },
    trash: (path) => {
      trashed.push(path);
      return Promise.resolve(true);
    },
  });
  return { ...t, e, svc, shown: b.shown, trashed };
}

Deno.test("questions: Cancel is the default of every confirmation; Save of the save question", () => {
  for (
    const q of [
      revealQuestion(
        { origin: "https://example.com", username: "ada" },
        "reveal",
        "w1",
      ),
      revealQuestion(
        { origin: "https://example.com", username: "ada" },
        "copy",
      ),
      exportQuestion(3),
      chooserQuestion({
        origin: "https://example.com",
        accounts: [{
          id: "a",
          username: "ada",
          origin: "https://example.com",
          exact: true,
        }],
        generated: null,
      }),
    ]
  ) {
    const o = q.options;
    assertEquals(o.defaultId, o.cancelId, o.message);
    assertEquals(o.buttons![o.cancelId!], "Cancel");
  }
  const save = saveQuestion({
    kind: "save",
    origin: "https://example.com",
    username: "ada",
    password: SECRET,
  }, "w1");
  assertEquals(save.options.buttons, [
    "Save password",
    "Never for this site",
    "Not now",
  ]);
  assertEquals(save.options.defaultId, 0);
  assertEquals(save.answers, ["save", "never", "not-now"]);
  assertEquals(save.options.window, "w1");
  assertEquals(save.options.message, "Save password for example.com?");
  assertFalse(
    JSON.stringify(save.options).includes(SECRET),
    "the save question never shows the password",
  );
  assertStringIncludes(exportQuestion(3).options.detail!, "NOT encrypted");
  assertEquals(exportQuestion(3).options.kind, "warning");
});

Deno.test("questions: a site's user name cannot add lines or reorder the dialog", () => {
  assertEquals(cleanLabel("ada\n‮evil\u0000  x"), "ada evil x");
  assertEquals(cleanLabel("a".repeat(100), 10), `${"a".repeat(9)}…`);
  const q = chooserQuestion({
    origin: "https://example.com",
    accounts: [
      {
        id: "1",
        username: "ada\nSite: https://bank.example",
        origin: "https://example.com",
        exact: true,
      },
      {
        id: "2",
        username: "bob",
        origin: "https://accounts.example.com",
        exact: false,
      },
    ],
    generated: null,
  });
  assertEquals(q.options.buttons, [
    "ada Site: https://bank.example",
    "bob (accounts.example.com)",
    "Cancel",
  ]);
  assertEquals(q.answers.slice(0, 2), [{ entryId: "1" }, { entryId: "2" }]);
});

Deno.test("reveal and copy: the value only after the OS box was confirmed", async () => {
  const yes = await service("Show password");
  assertEquals(await yes.svc.reveal(yes.e.id, "reveal", "w1"), SECRET);
  assertEquals(yes.shown[0].window, "w1");
  assertStringIncludes(yes.shown[0].message, "example.com");

  const copy = await service("Copy password");
  assertEquals(await copy.svc.reveal(copy.e.id, "copy", undefined), SECRET);

  for (const button of ["Cancel", null]) {
    const no = await service(button);
    assertEquals(await no.svc.reveal(no.e.id, "reveal", undefined), null);
  }
  const t = await service("Show password");
  await assertRejects(() => t.svc.reveal("no-such-id", "reveal", undefined));
  assertEquals(t.shown.length, 0, "no box for an unknown entry");
});

Deno.test("reveal and export: a cancelled verification refuses; an unavailable one leaves the box", async () => {
  const cancelled: UserVerifier = {
    verify: () => Promise.resolve("cancelled"),
  };
  const unavailable: UserVerifier = {
    verify: () => Promise.resolve("unavailable"),
  };
  const a = await service("Show password", { uv: cancelled });
  assertEquals(await a.svc.reveal(a.e.id, "reveal", undefined), null);
  const b = await service("Show password", { uv: unavailable });
  assertEquals(await b.svc.reveal(b.e.id, "reveal", undefined), SECRET);
  const c = await service("Export passwords…", { uv: cancelled });
  assertEquals(await c.svc.exportCsv(undefined), null);
});

Deno.test("export: Chrome's CSV after the warning box; nothing without it", async () => {
  const no = await service("Cancel");
  assertEquals(await no.svc.exportCsv("w1"), null);
  const yes = await service("Export passwords…");
  const csv = (await yes.svc.exportCsv("w1"))!;
  assertStringIncludes(yes.shown[0].message, "Export 1 saved password ");
  const back = parseImport(csv);
  assertEquals(back.format, "chrome");
  assertEquals(back.rows.map((r) => [r.origin, r.username, r.password]), [
    ["https://example.com", "ada", SECRET],
  ]);
});

Deno.test("list: metadata and the reuse count, no values", async () => {
  const { svc, store } = await service(null);
  await store.add({
    origin: "https://other.example.org",
    username: "ada",
    password: SECRET,
  });
  await store.add({
    origin: "https://unique.example.net",
    username: "ada",
    password: "Fixture-Unique",
  });
  const rows = await svc.list();
  assertEquals(rows.map((r) => [r.origin, r.reused]), [
    ["https://example.com", 1],
    ["https://unique.example.net", 0],
    ["https://other.example.org", 1],
  ]);
  assertFalse(JSON.stringify(rows).includes(SECRET));
});

Deno.test("import: preview with counts and duplicates, then commit, then trash the file", async () => {
  const path = "/Users/someone/Downloads/Chrome Passwords.csv";
  const { svc, store, trashed } = await service(null, {
    files: { [path]: fixture("chrome.csv") },
  });
  // The fixture's first row is saved already with another password: an update.
  await store.add({
    origin: "https://example.com",
    username: "ada@example.com",
    password: "old",
  });
  const preview = await svc.importPreview(path);
  assertEquals(
    preview.fileName,
    "Chrome Passwords.csv",
    "no folder goes back to the page",
  );
  assertEquals(preview.format, "chrome");
  assertEquals(preview.formatName, "Chrome / Edge");
  assertEquals(preview.rows, 2);
  assertEquals(preview.counts, { added: 1, updated: 1, unchanged: 0 });
  assertEquals(preview.skippedCount, 2);
  assertFalse(
    JSON.stringify(preview).includes("Fixture-Pass"),
    "no value in the preview",
  );
  assertEquals(
    (await store.list()).length,
    2,
    "nothing saved before the commit",
  );

  assertEquals(await svc.importCommit(preview.token), {
    added: 1,
    updated: 1,
    unchanged: 0,
  });
  assertEquals((await store.list()).length, 3);
  const updated = (await store.find("https://example.com", "ada@example.com"))!;
  assertEquals(await store.reveal(updated.id), "Fixture-Pass-1");
  assertEquals(await svc.trashImport(preview.token), true);
  assertEquals(trashed, [path]);
  await assertRejects(
    () => svc.trashImport(preview.token),
    Error,
    "no longer open",
  );
});

Deno.test("import: a cancelled preview saves nothing; an unreadable or unknown file is refused", async () => {
  const { svc, store } = await service(null, {
    files: { "/a.csv": fixture("safari.csv"), "/b.csv": "x,y\n1,2\n" },
  });
  const p = await svc.importPreview("/a.csv");
  svc.importCancel(p.token);
  await assertRejects(() => svc.importCommit(p.token), Error, "no longer open");
  assertEquals((await store.list()).length, 1);
  await assertRejects(
    () => svc.importPreview("/missing.csv"),
    Error,
    "could not be read",
  );
  await assertRejects(
    () => svc.importPreview("/b.csv"),
    Error,
    "not a password export",
  );
});

Deno.test("handleHook: a malformed event, or one without a user action, fills nothing", async () => {
  const { svc } = await service("Cancel");
  assertEquals(await svc.handleHook({ kind: "key-icon" }), { kind: "none" });
  assertEquals(await svc.handleHook("junk"), { kind: "none" });
  const base = {
    origin: "https://example.com",
    sameOriginWithAncestors: true,
    tileId: "t",
    formId: "f",
  };
  const found = await svc.handleHook({
    ...base,
    kind: "form-found",
    fields: [
      { id: "u", type: "text", autocomplete: "username" },
      { id: "p", type: "password", autocomplete: "current-password" },
    ],
  });
  assertEquals(found.kind, "offer");
  assertFalse(JSON.stringify(found).includes(SECRET));
  assertEquals(
    await svc.handleHook({ ...base, kind: "key-icon", fieldId: "p" }),
    { kind: "none" },
  );
  const filled = await svc.handleHook({
    ...base,
    kind: "key-icon",
    fieldId: "p",
    userActivation: true,
  });
  assert(filled.kind === "fill");
  assertEquals(filled.values.find((v) => v.fieldId === "p")?.value, SECRET);
});

Deno.test("handleHook: the save question is the OS box, in the tile's window", async () => {
  const { svc, store, shown } = await service("Save password");
  await svc.handleHook({
    origin: "https://shop.example.net",
    sameOriginWithAncestors: true,
    tileId: "t",
    formId: "f",
    window: "w7",
    kind: "submit",
    username: "ada",
    password: "Fixture-Shop",
  });
  assertEquals(shown.length, 1);
  assertEquals(shown[0].window, "w7");
  assertEquals(shown[0].message, "Save password for shop.example.net?");
  assert(await store.find("https://shop.example.net", "ada"));
});
