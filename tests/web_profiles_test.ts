// Browser profiles (lib/web/profiles.ts): the list's sanitizing, the partition and storage names,
// per-profile store isolation (lib/web/synced.ts `profileSyncedStore`: Default reads today's
// keys), a deleted profile's data wiped (the page's stores and desktop/profiles.ts's files), the
// workspace snapshot and saved layouts carrying the profile, and the Window menu's
// "New Window: <profile>".

import { assert, assertEquals } from "@std/assert";
import {
  addProfile,
  DEFAULT_PROFILE_ID,
  DEFAULT_WEB_PARTITION,
  emptyProfileStore,
  isProfileId,
  MAX_PROFILES,
  newProfileId,
  profileFilePath,
  profileFromQuery,
  profilePartition,
  profileQuery,
  profileSecretKey,
  profileStorageKey,
  removedProfiles,
  removeProfile,
  sanitizeProfiles,
  updateProfile,
  windowProfileOf,
  wipeProfileStorage,
  withProfileQuery,
} from "../lib/web/profiles.ts";
import {
  profileSyncedStore,
  type SyncEvents,
  type SyncStorage,
} from "../lib/web/synced.ts";
import { WEB_PARTITION } from "../lib/web/native-engine.ts";
import {
  recordVisit,
  sanitizeVisits,
  VISITS_STORAGE_KEY,
} from "../lib/web/visits.ts";
import { ProfileKeeper, PROFILES_FILE } from "../desktop/profiles.ts";
import {
  relaunchSnapshot,
  snapshotBrowserProfile,
  snapshotOf,
} from "../lib/workspace/session.ts";
import { initialState } from "../lib/workspace/store.ts";
import {
  captureArrangement,
  sanitizeArrangement,
} from "../lib/workspace/arrangement.ts";
import {
  menuAction,
  profileWindowItemId,
  windowMenuItems,
} from "../lib/workspace/menus.ts";

/** A localStorage stand-in (with `key` / `length` / `removeItem`, as the wipe needs). */
class MemStorage implements SyncStorage {
  map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  key(i: number) {
    return [...this.map.keys()][i] ?? null;
  }
  getItem(k: string) {
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.map.set(k, v);
  }
  removeItem(k: string) {
    this.map.delete(k);
  }
}

/** A window profile that can be switched. */
function profileRef(start: string) {
  let id = start;
  const fns = new Set<() => void>();
  return {
    get: () => id,
    subscribe(fn: () => void) {
      fns.add(fn);
      return () => void fns.delete(fn);
    },
    set(next: string) {
      id = next;
      for (const fn of [...fns]) fn();
    },
  };
}

const noEvents: SyncEvents = {
  addEventListener() {},
  removeEventListener() {},
};

Deno.test("profiles: the list is sanitized, Default always first", () => {
  assertEquals(sanitizeProfiles(null), emptyProfileStore());
  assertEquals(sanitizeProfiles({ profiles: "nope" }), emptyProfileStore());
  const store = sanitizeProfiles({
    profiles: [
      {
        id: "p-abcd1234",
        name: "  Work\n\tstuff ",
        color: "#4F8CFF",
        createdAt: 5,
      },
      { id: "p-abcd1234", name: "Duplicate", color: "#000000" },
      { id: "../../etc", name: "Escape" },
      { id: "p-ffff0000", name: "", color: "#ff0000" },
      { id: "p-00001111", name: "X".repeat(99), color: "red", icon: "🦊" },
      { id: "default", name: "Mine", color: "#123456", createdAt: 9 },
      "junk",
    ],
  });
  assertEquals(store.profiles.map((p) => p.id), [
    DEFAULT_PROFILE_ID,
    "p-abcd1234",
    "p-00001111",
  ]);
  // Default keeps its rename and colour, never a creation time.
  assertEquals(store.profiles[0], {
    id: "default",
    name: "Mine",
    color: "#123456",
    createdAt: 0,
  });
  assertEquals(store.profiles[1].name, "Work stuff");
  assertEquals(store.profiles[1].color, "#4f8cff");
  assertEquals(store.profiles[2].name.length, 40);
  assertEquals(store.profiles[2].color.startsWith("#"), true);
  assertEquals(store.profiles[2].icon, "🦊");
  // A cap on the list.
  const many = sanitizeProfiles({
    profiles: Array.from({ length: 60 }, (_, i) => ({
      id: `p-${String(i).padStart(4, "0")}`,
      name: `P${i}`,
    })),
  });
  assertEquals(many.profiles.length, MAX_PROFILES);
  assert(isProfileId(newProfileId()));
  assert(!isProfileId("p-UPPER"));
});

Deno.test("profiles: add, rename, recolour, remove", () => {
  let s = emptyProfileStore();
  const made = addProfile(s, { name: " Work " }, 1000, "p-11112222");
  assert(made.profile);
  s = made.store;
  assertEquals(made.profile, {
    id: "p-11112222",
    name: "Work",
    color: "#4f8cff",
    createdAt: 1000,
  });
  // An empty name adds nothing; the next one gets the next colour.
  assertEquals(addProfile(s, { name: "  " }, 1).store, s);
  s = addProfile(s, { name: "Home" }, 2, "p-33334444").store;
  assertEquals(s.profiles[2].color, "#2fb67c");
  s = updateProfile(s, "p-11112222", { name: "Job", color: "#e5534b" });
  assertEquals(s.profiles[1].name, "Job");
  assertEquals(s.profiles[1].color, "#e5534b");
  assertEquals(updateProfile(s, "p-11112222", { name: "" }), s);
  // Default is never removed.
  assertEquals(removeProfile(s, DEFAULT_PROFILE_ID), s);
  const after = removeProfile(s, "p-11112222");
  assertEquals(after.profiles.map((p) => p.id), ["default", "p-33334444"]);
  assertEquals(removedProfiles(s, after), ["p-11112222"]);
});

Deno.test("profiles: partitions, storage keys and queries", () => {
  // Default keeps the partition web tiles always used.
  assertEquals(profilePartition(DEFAULT_PROFILE_ID), DEFAULT_WEB_PARTITION);
  assertEquals(profilePartition(undefined), WEB_PARTITION);
  assertEquals(WEB_PARTITION, "qutty-web");
  assertEquals(profilePartition("p-abcd1234"), "persist:profile-p-abcd1234");
  // Not an id: Default's, never a made-up partition.
  assertEquals(profilePartition("../x"), DEFAULT_WEB_PARTITION);
  // Denext: 1-64 letters, digits, `.`, `_`, `:` or `-`, not `ephemeral…` (persistent).
  const longest = profilePartition(`p-${"a".repeat(24)}`);
  assert(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(longest), longest);
  assert(!longest.startsWith("ephemeral"));

  assertEquals(
    profileStorageKey("default", "qutty.history.v1"),
    "qutty.history.v1",
  );
  assertEquals(
    profileStorageKey("p-abcd1234", "qutty.history.v1"),
    "profiles/p-abcd1234/qutty.history.v1",
  );
  assertEquals(profileSecretKey("default", "password.x"), "password.x");
  assertEquals(
    profileSecretKey("p-abcd1234", "password.x"),
    "profiles/p-abcd1234/password.x",
  );
  assertEquals(
    profileFilePath("p-abcd1234", "passkeys.json"),
    "profiles/p-abcd1234/passkeys.json",
  );

  assertEquals(profileQuery("default"), "");
  assertEquals(profileQuery("p-abcd1234"), "?profile=p-abcd1234");
  assertEquals(profileFromQuery("?profile=p-abcd1234&x=1"), "p-abcd1234");
  assertEquals(profileFromQuery("?profile=../../x"), undefined);
  assertEquals(
    withProfileQuery("?layout=user:a", "p-abcd1234"),
    "?layout=user:a&profile=p-abcd1234",
  );
  assertEquals(withProfileQuery("?layout=user:a", undefined), "?layout=user:a");
  // The query wins; else the saved one; else Default.
  assertEquals(windowProfileOf("p-11110000", "p-22220000"), "p-11110000");
  assertEquals(windowProfileOf(undefined, "p-22220000"), "p-22220000");
  assertEquals(windowProfileOf(undefined, "junk/"), DEFAULT_PROFILE_ID);
});

Deno.test("profiles: stores are isolated per profile; Default reads the legacy keys", () => {
  const storage = new MemStorage();
  // An existing install's History, under today's key.
  const legacy = recordVisit(
    { visits: [] },
    { url: "https://old.example/" },
    1,
  );
  storage.setItem(VISITS_STORAGE_KEY, JSON.stringify(legacy));
  const ref = profileRef(DEFAULT_PROFILE_ID);
  const store = profileSyncedStore(
    (p) => profileStorageKey(p, VISITS_STORAGE_KEY),
    sanitizeVisits,
    ref,
    { storage, events: noEvents },
  );
  assertEquals(store.get().visits.map((v) => v.url), ["https://old.example/"]);

  const heard: string[][] = [];
  const off = store.subscribe((v) => heard.push(v.visits.map((x) => x.url)));
  ref.set("p-bbbb0000");
  // Profile B starts empty, and its follower heard the switch.
  assertEquals(store.get().visits, []);
  assertEquals(heard, [[]]);
  store.set(recordVisit(store.get(), { url: "https://b.example/" }, 2));
  assertEquals(
    JSON.parse(storage.getItem("profiles/p-bbbb0000/qutty.history.v1")!).visits
      .length,
    1,
  );
  // Default still has only its own.
  ref.set(DEFAULT_PROFILE_ID);
  assertEquals(store.get().visits.map((v) => v.url), ["https://old.example/"]);
  store.set(recordVisit(store.get(), { url: "https://a.example/" }, 3));
  // A write in Default is invisible in B.
  ref.set("p-bbbb0000");
  assertEquals(store.get().visits.map((v) => v.url), ["https://b.example/"]);
  off();
  // Each switch and each write here was heard.
  assertEquals(heard.length, 5);
});

Deno.test("profiles: deleting a profile wipes its stores, never Default's", () => {
  const storage = new MemStorage();
  storage.setItem("qutty.history.v1", "{}");
  storage.setItem("qutty.bookmarks.v1", "{}");
  storage.setItem("profiles/p-aaaa0000/qutty.history.v1", "{}");
  storage.setItem("profiles/p-aaaa0000/qutty.web-zoom.v1", "{}");
  storage.setItem("profiles/p-bbbb0000/qutty.history.v1", "{}");
  assertEquals(wipeProfileStorage(storage, "p-aaaa0000").sort(), [
    "profiles/p-aaaa0000/qutty.history.v1",
    "profiles/p-aaaa0000/qutty.web-zoom.v1",
  ]);
  assertEquals(wipeProfileStorage(storage, DEFAULT_PROFILE_ID), []);
  assertEquals([...storage.map.keys()].sort(), [
    "profiles/p-bbbb0000/qutty.history.v1",
    "qutty.bookmarks.v1",
    "qutty.history.v1",
  ]);
});

Deno.test("profiles: the app process keeps the list and removes a deleted profile's files", async () => {
  const files = new Map<string, string>();
  const removed: string[] = [];
  const keeper = new ProfileKeeper();
  await keeper.start({
    read: (name) => Promise.resolve(files.get(name)),
    write: (name, text) => void files.set(name, text),
    removeFolder: (dir) => {
      removed.push(dir);
      return Promise.resolve(1);
    },
  });
  assertEquals(keeper.store(), emptyProfileStore());
  const told: string[] = [];
  keeper.onDeleted((id) => void told.push(id));
  const made = addProfile(keeper.store(), { name: "Work" }, 1, "p-aaaa0000");
  await keeper.setStore(made.store);
  assertEquals(
    JSON.parse(files.get(PROFILES_FILE)!).profiles.map((p: { id: string }) =>
      p.id
    ),
    ["default", "p-aaaa0000"],
  );
  assertEquals(removed, []);
  // Junk from a page is sanitized, and a profile left out is deleted with its files.
  const kept = await keeper.setStore({ profiles: [{ id: "x/../y" }] });
  assertEquals(kept, emptyProfileStore());
  assertEquals(removed, ["profiles/p-aaaa0000"]);
  assertEquals(told, ["p-aaaa0000"]);

  // A second keeper reads the file back.
  const again = new ProfileKeeper();
  await again.start({
    read: (name) => Promise.resolve(files.get(name)),
    write: () => {},
    removeFolder: () => Promise.resolve(0),
  });
  assertEquals(again.store(), emptyProfileStore());
});

Deno.test("profiles: the workspace snapshot and saved layouts carry the window's profile", () => {
  const state = initialState();
  const snap = snapshotOf(
    state,
    1,
    () => undefined,
    () => [],
    undefined,
    "p-aaaa0000",
  );
  assertEquals(snap.browserProfile, "p-aaaa0000");
  const raw = JSON.parse(JSON.stringify(snap));
  assertEquals(snapshotBrowserProfile(raw), "p-aaaa0000");
  // A relaunch keeps it.
  assertEquals(
    snapshotBrowserProfile(relaunchSnapshot(raw, {
      resumeAgents: true,
      restartPrograms: false,
    })),
    "p-aaaa0000",
  );
  // Default is saved as nothing (an existing snapshot reads as Default).
  const def = snapshotOf(
    state,
    1,
    () => undefined,
    () => [],
    undefined,
    "default",
  );
  assertEquals("browserProfile" in def, false);
  assertEquals(
    snapshotBrowserProfile({ v: 1, browserProfile: "../x" }),
    undefined,
  );

  const bounds = { x: 0, y: 0, w: 1000, h: 800 };
  const layout = captureArrangement({
    id: "user:prof1",
    name: "Work browsing",
    window: { maximized: true },
    tiles: [{
      spec: { kind: "web", url: "https://example.com/" },
      rect: bounds,
    }],
    bounds,
    gap: 0,
    browserProfile: "p-aaaa0000",
  })!;
  assertEquals(layout.browserProfile, "p-aaaa0000");
  assertEquals(
    sanitizeArrangement(JSON.parse(JSON.stringify(layout)))?.browserProfile,
    "p-aaaa0000",
  );
  assertEquals(
    "browserProfile" in
      sanitizeArrangement({ ...layout, browserProfile: "default" })!,
    false,
  );
});

Deno.test("profiles: Window → New Window: <profile>", () => {
  const input = {
    view: "tiled" as const,
    pattern: "rows" as const,
    barPosition: "top" as const,
    focusedId: null,
    maximizedId: null,
    broadcast: false,
    tiles: [{ id: "t1", title: "zsh", focused: true, minimized: false }],
  };
  const two = [
    { id: "default", name: "Default" },
    { id: "p-aaaa0000", name: "Work" },
  ];
  const labels = (profiles?: { id: string; name: string }[]) =>
    windowMenuItems(input, undefined, "mac", undefined, profiles).map((i) =>
      i.label
    );
  assert(labels(two).includes("New Window: Work"));
  assert(labels(two).includes("New Window: Default"));
  // Default alone: nothing to choose.
  assert(!labels([two[0]]).some((l) => l?.startsWith("New Window:")));
  assertEquals(menuAction(profileWindowItemId("p-aaaa0000")), {
    kind: "newProfileWindow",
    id: "p-aaaa0000",
  });
});
