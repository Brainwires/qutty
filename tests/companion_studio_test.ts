import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { buildLook } from "../lib/companion/look-build.ts";
import {
  buildStudioLookFiles,
  defaultStudioRecipe,
  renderStudioMoodSvg,
  sanitizeStudioRecipe,
  slugifyLookId,
  STUDIO_GENERATED_MOODS,
  STUDIO_PRESETS,
} from "../lib/companion/studio-generator.ts";
import {
  base64ToBytes,
  bytesToBase64,
  crc32,
  LOOK_PACK_EXT,
  packLookZip,
  STUDIO_RECIPE_FILE,
  unpackLookZip,
} from "../lib/companion/studio-zip.ts";
import { LookStore } from "../desktop/companion-looks.ts";
import { createDemoLooks } from "../lib/companion/looks-demo.ts";

Deno.test("companion studio generator: builds valid zero-script SVGs for every mood & lip-sync frame", () => {
  assertEquals(slugifyLookId("Cutie"), "cutie-custom");
  assertEquals(slugifyLookId("My Cool Brand!!"), "my-cool-brand");

  for (const preset of STUDIO_PRESETS) {
    const files = buildStudioLookFiles(preset.recipe);
    assert(files.has("look.json"));
    assert(files.has("look.css"));
    assert(files.has(STUDIO_RECIPE_FILE));
    for (const mood of STUDIO_GENERATED_MOODS) {
      assert(files.has(`${mood}.svg`), `missing ${mood}.svg for ${preset.id}`);
    }
    const built = buildLook(files);
    assert(
      built.ok,
      `preset ${preset.id} failed buildLook: ${built.ok ? "" : built.error}`,
    );
    assertEquals(built.look.id, preset.recipe.id);
    assertEquals(built.look.name, preset.recipe.name);
    assert(
      built.look.images["speak-3"]?.startsWith("data:image/svg+xml;base64,"),
    );
  }

  const svg = renderStudioMoodSvg(defaultStudioRecipe(), "love");
  assertStringIncludes(svg, "<svg");
  assert(!/<script/i.test(svg));

  const clean = sanitizeStudioRecipe({
    name: "Brand Mascot",
    id: "puppy", // reserved built-in -> must be disambiguated
    silhouette: "bot",
    accessory: "crown",
    palette: { primary: "#123456", glassTint: "not-a-hex" },
  });
  assert(clean !== null);
  assertEquals(clean.id, "brand-mascot");
  assertEquals(clean.silhouette, "bot");
  assertEquals(clean.accessory, "crown");
  assertEquals(clean.palette.primary, "#123456");
});

Deno.test("companion studio zip: round-trip .quttylook archive and reject zip-slip / corrupt archives", async () => {
  assertEquals(crc32(new TextEncoder().encode("123456789")), 0xcbf43926);

  const recipe = {
    ...defaultStudioRecipe(),
    id: "studio-brand",
    name: "Studio Brand",
    author: "Brainwires",
  };
  const files = buildStudioLookFiles(recipe);
  const zipBytes = await packLookZip(files);
  assert(zipBytes.byteLength > 200);
  // PKZIP local header magic
  assertEquals(zipBytes[0], 0x50);
  assertEquals(zipBytes[1], 0x4b);

  const unpacked = await unpackLookZip(zipBytes);
  assert(unpacked.ok, unpacked.ok ? "" : unpacked.error);
  assertEquals(unpacked.files.size, files.size);
  const built = buildLook(unpacked.files);
  assert(built.ok, built.ok ? "" : built.error);
  assertEquals(built.look.id, "studio-brand");
  assertEquals(built.look.author, "Brainwires");

  // Reject non-zip garbage
  const bad = await unpackLookZip(new TextEncoder().encode("not a zip file"));
  assertEquals(bad.ok, false);

  // Reject zip-slip traversal entry (manually crafted local+central header with "../evil.svg")
  const evilName = new TextEncoder().encode("../evil.svg");
  const evilBody = new TextEncoder().encode("<svg></svg>");
  const evilCrc = crc32(evilBody);
  const lh = new Uint8Array(30 + evilName.length);
  const lv = new DataView(lh.buffer);
  lv.setUint32(0, 0x04034b50, true);
  lv.setUint16(4, 20, true);
  lv.setUint32(14, evilCrc, true);
  lv.setUint32(18, evilBody.length, true);
  lv.setUint32(22, evilBody.length, true);
  lv.setUint16(26, evilName.length, true);
  lh.set(evilName, 30);
  const ch = new Uint8Array(46 + evilName.length);
  const cv = new DataView(ch.buffer);
  cv.setUint32(0, 0x02014b50, true);
  cv.setUint16(4, 20, true);
  cv.setUint16(6, 20, true);
  cv.setUint32(16, evilCrc, true);
  cv.setUint32(20, evilBody.length, true);
  cv.setUint32(24, evilBody.length, true);
  cv.setUint16(28, evilName.length, true);
  ch.set(evilName, 46);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, 1, true);
  ev.setUint16(10, 1, true);
  ev.setUint32(12, ch.length, true);
  ev.setUint32(16, lh.length + evilBody.length, true);
  const evilZip = new Uint8Array(
    lh.length + evilBody.length + ch.length + eocd.length,
  );
  evilZip.set(lh, 0);
  evilZip.set(evilBody, lh.length);
  evilZip.set(ch, lh.length + evilBody.length);
  evilZip.set(eocd, lh.length + evilBody.length + ch.length);
  const slip = await unpackLookZip(evilZip);
  assert(!slip.ok);
  assertStringIncludes(slip.error, "Unsafe file path");
});

Deno.test("companion studio LookStore & demo backend: save locally, export .quttylook, import & delete", async () => {
  const tmp = await Deno.makeTempDir({ prefix: "qutty-studio-test-" });
  try {
    const store = new LookStore(tmp);
    const recipe = {
      ...defaultStudioRecipe(),
      id: "acme-bot",
      name: "Acme Bot",
      author: "Acme",
      silhouette: "bot" as const,
      accessory: "antenna" as const,
    };
    const files = buildStudioLookFiles(recipe);
    const payloads = [...files.entries()].map(([name, bytes]) => ({
      name,
      base64: bytesToBase64(bytes),
    }));

    // 1. Save locally into temp companions folder
    const saved = await store.save({ id: "acme-bot", files: payloads });
    assert("look" in saved, "error" in saved ? saved.error : "");
    assertEquals(saved.look.id, "acme-bot");

    // 2. Read back studio.json recipe
    const rec = await store.readRecipe("acme-bot");
    assert(rec.recipeJson !== null);
    assertEquals(JSON.parse(rec.recipeJson).silhouette, "bot");

    // 3. Export .quttylook zip archive
    const exported = await store.exportPack("acme-bot");
    assert("base64" in exported, "error" in exported ? exported.error : "");
    assertEquals(exported.filename, `acme-bot${LOOK_PACK_EXT}`);
    assert(base64ToBytes(exported.base64).byteLength > 200);

    // 4. Import again without overwrite -> auto-disambiguated to acme-bot-2!
    const imported = await store.importPack({ base64: exported.base64 });
    assert("look" in imported, "error" in imported ? imported.error : "");
    assertEquals(imported.look.id, "acme-bot-2");
    assert(imported.recipeJson !== undefined);
    assertEquals(JSON.parse(imported.recipeJson).id, "acme-bot-2");

    // 5. Refuse built-in deletion, allow local deletion
    const cantDel = await store.remove("cutie");
    assertEquals(cantDel.ok, false);
    const del1 = await store.remove("acme-bot-2");
    assertEquals(del1.ok, true);

    const listed = await store.list();
    assertEquals(listed.looks.map((l) => l.id), ["acme-bot"]);

    // 6. Demo backend parity
    const demo = createDemoLooks();
    const demoImp = await demo.importPack!({ base64: exported.base64 });
    assert("look" in demoImp, "error" in demoImp ? demoImp.error : "");
    assertEquals(demoImp.look.id, "acme-bot");
    const demoExp = await demo.exportPack!("acme-bot");
    assert("filename" in demoExp);
    assertEquals(demoExp.filename, "acme-bot.quttylook");
  } finally {
    await Deno.remove(tmp, { recursive: true });
  }
});
