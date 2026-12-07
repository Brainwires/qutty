// lib/web/private.ts (private windows: the query, the partition, what they record), the native
// engine's partition, lib/web/clear-data.ts's capability gate, and the menus' New Private Window
// and Window → History….

import { assert, assertEquals } from "@std/assert";
import {
  privatePartition,
  privateQuery,
  privateTitle,
  privateWindowId,
  recordIf,
  webRecording,
} from "../lib/web/private.ts";
import { recordVisit, type Visits } from "../lib/web/visits.ts";
import { withFavicon } from "../lib/web/favicon.ts";
import {
  clearDataFn,
  clearDataSupport,
  clearPartitionData,
  NO_CLEAR_DATA,
} from "../lib/web/clear-data.ts";
import {
  ITEM,
  menuAction,
  shellMenu,
  windowMenuItems,
} from "../lib/workspace/menus.ts";
import { workspaceWindow } from "../lib/workspace/windows.ts";

/** A store that counts its writes. */
function store<T>(value: T) {
  let writes = 0;
  return {
    get: () => value,
    set: (next: T) => {
      writes++;
      value = next;
    },
    get writes() {
      return writes;
    },
  };
}

Deno.test("private windows: the query round-trips; anything else is a normal window", () => {
  assertEquals(privateQuery("ws-0a1b2c3d"), "?private=ws-0a1b2c3d");
  assertEquals(privateWindowId("?private=ws-0a1b2c3d"), "ws-0a1b2c3d");
  assertEquals(privateWindowId("?pty=demo&private=ws-1&test=1"), "ws-1");
  assertEquals(privateWindowId(""), undefined);
  assertEquals(privateWindowId("?layout=x"), undefined);
  assertEquals(privateWindowId("?private="), undefined);
  assertEquals(privateWindowId("?private=a%20b"), undefined);
  assertEquals(privateWindowId("?private=../../x"), undefined);
  assertEquals(privateWindowId(`?private=${"a".repeat(60)}`), undefined);
  // The window opens with it.
  assertEquals(
    workspaceWindow("ws-1", true, privateQuery("ws-1")).url,
    "/?private=ws-1",
  );
});

Deno.test("private windows: an in-memory partition of their own (Denext's rules)", () => {
  const p = privatePartition("ws-0a1b2c3d");
  assertEquals(p, "ephemeral:ws-0a1b2c3d");
  assert(p.startsWith("ephemeral:"), "kept in memory only");
  assert(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(p), "a valid partition");
  assert(privatePartition("ws-1") !== privatePartition("ws-2"));
  assertEquals(privatePartition("a".repeat(100)).length, 64);
  assertEquals(privateTitle("Qutty — Main", true), "Qutty — Main — Private");
  assertEquals(privateTitle("Qutty — Main", false), "Qutty — Main");
});

Deno.test("private windows write no records: History, favicons, session, site settings", () => {
  const rec = webRecording(true);
  assertEquals(rec, {
    history: false,
    favicons: false,
    session: false,
    siteSettings: false,
  });
  const visits = store<Visits>({ visits: [] });
  recordIf(
    rec.history,
    visits,
    (h) => recordVisit(h, { url: "https://secret.example/" }, 1),
  );
  assertEquals(visits.writes, 0);
  assertEquals(visits.get().visits, []);
  const icons = store<Record<string, string>>({});
  recordIf(
    rec.favicons,
    icons,
    (i) =>
      withFavicon(i, "https://secret.example", "data:image/png;base64,AA=="),
  );
  assertEquals(icons.writes, 0);

  // A normal window records, and a change that changes nothing is no write.
  const normal = webRecording(false);
  assertEquals(Object.values(normal).every(Boolean), true);
  recordIf(
    normal.history,
    visits,
    (h) => recordVisit(h, { url: "https://deno.com/" }, 1),
  );
  assertEquals(visits.writes, 1);
  assertEquals(visits.get().visits[0].url, "https://deno.com/");
  recordIf(normal.history, visits, (h) => h);
  assertEquals(visits.writes, 1);
});

Deno.test("clear data: off until the runtime has the call; then the partition's", async () => {
  // Denext 4.25.3: no function, whatever the capabilities say.
  assertEquals(clearDataSupport({ supported: true }, {}), NO_CLEAR_DATA);
  assertEquals(clearDataSupport(null, null), NO_CLEAR_DATA);
  assertEquals(clearDataFn({ clearWebViewData: "no" }), undefined);
  const calls: unknown[] = [];
  const runtime = {
    clearWebViewData: (r: unknown) => {
      calls.push(r);
      return Promise.resolve();
    },
  };
  assertEquals(clearDataSupport({ supported: true }, runtime), {
    siteData: true,
    cache: true,
  });
  // A runtime that says it cannot, even with the function.
  assertEquals(clearDataSupport({ clearData: false }, runtime), NO_CLEAR_DATA);
  const request = {
    partition: "qutty-web",
    cookies: true,
    storage: true,
    cache: false,
  };
  assertEquals(await clearPartitionData(clearDataFn(runtime), request), true);
  assertEquals(calls, [request]);
  assertEquals(
    await clearPartitionData(clearDataFn(runtime), {
      ...request,
      cookies: false,
      storage: false,
    }),
    false,
    "nothing asked",
  );
  assertEquals(await clearPartitionData(undefined, request), false);
  assertEquals(calls.length, 1);
});

Deno.test("menus: Shell → New Private Window (⌘⇧N, none on Windows); Window → History…", () => {
  const find = (platform: "mac" | "other" | "win") =>
    shellMenu(platform).items.find((i) =>
      "id" in i && i.id === ITEM.newPrivateWindow
    ) as { label: string; accelerator?: string } | undefined;
  assertEquals(find("mac")?.label, "New Private Window");
  assertEquals(find("mac")?.accelerator, "CmdOrCtrl+Shift+N");
  assertEquals(find("other")?.accelerator, "CmdOrCtrl+Shift+N");
  assertEquals(find("win")?.accelerator, undefined);
  // The backend answers it (as New Window): the page leaves it alone.
  assertEquals(menuAction(ITEM.newPrivateWindow), null);
  assertEquals(menuAction(ITEM.windowHistory), {
    kind: "webDialog",
    dialog: "history",
  });
  const input = {
    view: "tiled" as const,
    pattern: "rows" as const,
    barPosition: "top" as const,
    focusedId: null,
    maximizedId: null,
    broadcast: false,
    tiles: [{ id: "t1", title: "zsh", focused: true, minimized: false }],
  };
  const ids = (webHistory: boolean) =>
    windowMenuItems({ ...input, webHistory }).map((i) => i.id);
  assert(ids(true).includes(ITEM.windowHistory));
  assert(!ids(false).includes(ITEM.windowHistory));
});
