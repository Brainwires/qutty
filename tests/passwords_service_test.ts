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
  installAutofill,
  nativePrompter,
  NO_AUTOFILL,
  PasswordService,
  revealQuestion,
  saveQuestion,
  type UserVerifier,
} from "../desktop/passwords.ts";
import { autofillStatus } from "../lib/passwords/client.ts";
import { parseImport } from "../lib/passwords/csv.ts";
import {
  memoryPasswordIo,
  passwordKey,
  PasswordStore,
  secretStoreVault,
  wipeProfilePasswords,
} from "../lib/passwords/store.ts";
import type { SecretStore } from "../lib/secrets/api-keys.ts";
import { fixture, testStore, wireEvent } from "./passwords_helpers.ts";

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

const LOGIN = [
  { id: "u", type: "text", autocomplete: "username" },
  { id: "p", type: "password", autocomplete: "current-password" },
];

Deno.test("handleHook: a malformed event, or one without a user action, fills nothing", async () => {
  const { svc } = await service("Cancel");
  const on = (e: Record<string, unknown>) =>
    wireEvent("https://example.com", e);
  assertEquals(await svc.handleHook({ kind: "key-icon" }), { kind: "none" });
  assertEquals(await svc.handleHook("junk"), { kind: "none" });
  const found = await svc.handleHook(on({
    kind: "form-found",
    forms: [{ formId: "f", fields: LOGIN }],
  }));
  assertEquals(found.kind, "offer");
  assertFalse(JSON.stringify(found).includes(SECRET));
  assertEquals(
    await svc.handleHook(on({ kind: "key-icon", formId: "f", fieldId: "p" })),
    { kind: "none" },
  );
  const filled = await svc.handleHook(on({
    kind: "key-icon",
    formId: "f",
    fieldId: "p",
    userActivation: true,
  }));
  assert(filled.kind === "fill");
  assertEquals(filled.values.p, SECRET);
});

Deno.test("handleHook: the save question is the OS box, in the event's window", async () => {
  const { svc, store, shown } = await service("Save password");
  const on = (e: Record<string, unknown>) =>
    wireEvent("https://shop.example.net", { windowId: "w7", ...e });
  await svc.handleHook(on({
    kind: "form-found",
    forms: [{ formId: "f", fields: LOGIN }],
  }));
  await svc.handleHook(on({
    kind: "submit",
    formId: "f",
    values: { u: "ada", p: "Fixture-Shop" },
    userActivation: true,
  }));
  assertEquals(shown.length, 1);
  assertEquals(shown[0].window, "w7");
  assertEquals(shown[0].message, "Save password for shop.example.net?");
  assert(await store.find("https://shop.example.net", "ada"));
});

/** A fake extension host with Denext's final autofill calls. */
function autofillHost(caps: unknown) {
  const host = {
    handler: undefined as ((e: unknown) => Promise<unknown>) | null | undefined,
    refused: undefined as ((r: unknown) => void) | undefined,
    autofillCapabilities: () => caps,
    setAutofillHandler(h: ((e: unknown) => Promise<unknown>) | null) {
      host.handler = h;
      return true;
    },
    onAutofillRefused(fn: (r: unknown) => void) {
      host.refused = fn;
    },
  };
  return host;
}

const MAC = {
  isolatedWorld: true,
  mainWorld: false,
  sameOriginFrames: true,
  crossOriginFrames: true,
};

Deno.test("installAutofill: only where the hook runs in an isolated world", async () => {
  const { svc } = await service("Cancel");
  for (
    const caps of [
      undefined,
      { ...MAC, isolatedWorld: false, mainWorld: true },
      { isolatedWorld: "yes" },
    ]
  ) {
    const host = autofillHost(caps);
    const got = await installAutofill(host, () => svc);
    assertEquals(got.isolatedWorld, false);
    assertEquals(host.handler, undefined, "not installed");
  }
  // A runtime without the calls at all.
  assertEquals(await installAutofill({}, () => svc), NO_AUTOFILL);
  // WebKitGTK: same-origin frames only.
  const gtk = { ...MAC, crossOriginFrames: false };
  const host = autofillHost(gtk);
  assertEquals(await installAutofill(host, () => svc), gtk);
  assert(host.handler);
});

Deno.test("installAutofill: each event goes to its window's profile; own pages and unknown windows get none", async () => {
  const work = await service("Cancel");
  const home = await service("Cancel");
  await home.store.add({
    origin: "https://example.com",
    username: "home-user",
    password: "Fixture-Home",
  });
  const windows = new Map([["3", work.svc], ["4", home.svc]]);
  const host = autofillHost(MAC);
  await installAutofill(host, (w) => windows.get(w));
  const on = (windowId: unknown, e: Record<string, unknown>) =>
    wireEvent("https://example.com", { windowId, ...e });
  const form = { kind: "form-found", forms: [{ formId: "f", fields: LOGIN }] };
  const labels = async (windowId: unknown) => {
    const offer = await host.handler!(on(windowId, form)) as {
      accounts: { label: string }[];
    };
    return offer.accounts.map((a) => a.label).sort();
  };
  assertEquals(await labels(3), ["ada"]);
  assertEquals(await labels(4), ["ada", "home-user"]);
  // A window whose profile is not known, a window's own page (no partition), a malformed event.
  assertEquals(await host.handler!(on(9, form)), undefined);
  assertEquals(
    await host.handler!(on(3, { ...form, partition: null })),
    undefined,
  );
  assertEquals(await host.handler!({ kind: "focus" }), undefined);
  // A submit takes no answer.
  assertEquals(
    await host.handler!(on(3, {
      kind: "submit",
      formId: "f",
      values: { u: "x", p: "y" },
      userActivation: true,
    })),
    undefined,
  );
});

Deno.test("installAutofill: a refused fill is logged by name only, and that event is not filled again", async () => {
  const { svc } = await service("Cancel");
  const host = autofillHost(MAC);
  await installAutofill(host, () => svc);
  const on = (e: Record<string, unknown>) =>
    wireEvent("https://example.com", e);
  await host.handler!(on({
    kind: "form-found",
    forms: [{ formId: "f", fields: LOGIN }],
  }));
  const click = on({
    kind: "key-icon",
    formId: "f",
    fieldId: "p",
    userActivation: true,
  });
  const first = await host.handler!(click) as { kind: string };
  assertEquals(first.kind, "fill");
  const warned: string[] = [];
  const warn = console.warn;
  console.warn = (...args: unknown[]) => void warned.push(args.join(" "));
  try {
    host.refused!({
      detail: { id: click.id, kind: "key-icon", answer: "fill" },
    });
    host.refused!({ junk: true });
  } finally {
    console.warn = warn;
  }
  assertEquals(warned.length, 1);
  assertStringIncludes(warned[0], `fill answer to key-icon event ${click.id}`);
  assertFalse(warned[0].includes(SECRET));
  // Answered again (the refusal did not consume it): no blind second fill.
  assertEquals(await host.handler!(click), { kind: "none" });
});

Deno.test("profiles: each profile's values under its own keys, wiped when it is deleted", async () => {
  const secrets = new Map<string, string>();
  const store: SecretStore = {
    get: (k) => Promise.resolve(secrets.get(k) ?? null),
    set: (k, v) => {
      secrets.set(k, v);
      return Promise.resolve();
    },
    delete: (k) => {
      secrets.delete(k);
      return Promise.resolve();
    },
  };
  const storeOf = (profile: string) =>
    new PasswordStore({
      vault: secretStoreVault(() => store, profile),
      io: memoryPasswordIo(),
    });
  const home = storeOf("default");
  const work = storeOf("p-0000abcd");
  const a = await home.add({
    origin: "https://example.com",
    username: "ada",
    password: "Fixture-Home",
  });
  const b = await work.add({
    origin: "https://example.com",
    username: "ada",
    password: "Fixture-Work",
  });
  const c = await work.add({
    origin: "https://example.org",
    username: "bob",
    password: "Fixture-Work-2",
  });
  // Default keeps the keys Qutty always used; another profile's are under profiles/<id>/.
  assertEquals(passwordKey("default", a.id), `password.${a.id}`);
  assertEquals(secrets.get(passwordKey("default", a.id)), "Fixture-Home");
  assertEquals(
    passwordKey("p-0000abcd", b.id),
    `profiles/p-0000abcd/password.${b.id}`,
  );
  assertEquals(secrets.get(passwordKey("p-0000abcd", b.id)), "Fixture-Work");
  // One profile cannot read another's value by its id.
  assertEquals(
    await secretStoreVault(() => store, "p-0000abcd").get(a.id),
    null,
  );
  await work.delete(c.id);
  assertEquals(secrets.has(passwordKey("p-0000abcd", c.id)), false);
  // Deleting the profile wipes its values (and its index), never Default's.
  assertEquals(await wipeProfilePasswords(store, "p-0000abcd"), 1);
  assertEquals(
    [...secrets.keys()].filter((k) => k.startsWith("profiles/p-0000abcd/")),
    [],
  );
  assertEquals(await wipeProfilePasswords(store, "default"), 0);
  // Not a profile id: it names Default's keys, so nothing is wiped.
  assertEquals(await wipeProfilePasswords(store, "../x"), 0);
  assertEquals(secrets.get(passwordKey("default", a.id)), "Fixture-Home");
});

Deno.test("autofillStatus: what Settings says of autofill", () => {
  assertStringIncludes(autofillStatus(null), "Windows comes later");
  assertStringIncludes(autofillStatus(NO_AUTOFILL), "runtime's autofill hook");
  assertStringIncludes(autofillStatus(MAC), "each by its own site");
  assertStringIncludes(
    autofillStatus({ ...MAC, crossOriginFrames: false }),
    "same-site frames",
  );
});
