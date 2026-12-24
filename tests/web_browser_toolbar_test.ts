import { assertEquals } from "@std/assert";
import { selectActiveBrowserTileId } from "../lib/web/browser-toolbar.ts";

Deno.test("selectActiveBrowserTileId returns null when no web tiles are visible", () => {
  const terminals = [
    { id: "t1", lastUsedAt: 10 },
    {
      id: "w1",
      web: { url: "https://example.com" },
      minimized: true,
      lastUsedAt: 20,
    },
    { id: "w2", web: { url: "https://youtube.com" }, lastUsedAt: 30 },
  ];
  assertEquals(
    selectActiveBrowserTileId(terminals, "t1", new Set(["t1", "w1"]), "w2"),
    null,
  );
});

Deno.test("selectActiveBrowserTileId prefers focused visible web tile", () => {
  const terminals = [
    { id: "w1", web: { url: "https://a.test" }, lastUsedAt: 10 },
    { id: "w2", web: { url: "https://b.test" }, lastUsedAt: 50 },
  ];
  assertEquals(
    selectActiveBrowserTileId(terminals, "w1", new Set(["w1", "w2"]), "w2"),
    "w1",
  );
});

Deno.test("selectActiveBrowserTileId keeps lastActiveWebId when focus moves to a terminal", () => {
  const terminals = [
    { id: "t1", lastUsedAt: 100 },
    { id: "w1", web: { url: "https://a.test" }, lastUsedAt: 40 },
    { id: "w2", web: { url: "https://b.test" }, lastUsedAt: 80 },
  ];
  // User was using w1, then focused terminal t1 -> toolbar stays bound to w1 without jumping.
  assertEquals(
    selectActiveBrowserTileId(
      terminals,
      "t1",
      new Set(["t1", "w1", "w2"]),
      "w1",
    ),
    "w1",
  );
});

Deno.test("selectActiveBrowserTileId falls back to freshest visible web tile when lastActive is minimized or hidden", () => {
  const terminals = [
    { id: "t1", lastUsedAt: 100 },
    { id: "w1", web: { url: "https://a.test" }, lastUsedAt: 40 },
    {
      id: "w2",
      web: { url: "https://b.test" },
      minimized: true,
      lastUsedAt: 90,
    },
    { id: "w3", web: { url: "https://c.test" }, lastUsedAt: 60 },
  ];
  assertEquals(
    selectActiveBrowserTileId(
      terminals,
      "t1",
      new Set(["t1", "w1", "w3"]),
      "w2",
    ),
    "w3",
  );
});
