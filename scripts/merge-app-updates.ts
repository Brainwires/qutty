#!/usr/bin/env -S deno run --allow-read --allow-write --allow-env
/**
 * Merge per-platform signed `app-update.json` files produced by parallel CI release jobs into one
 * multi-platform signed `app-update.json` for `https://updates.qutty.org/app-update.json`.
 *
 * Usage:
 *   DENEXT_OTA_SIGNING_KEY="..." deno run --allow-read --allow-write --allow-env \
 *     scripts/merge-app-updates.ts --out <out.json> [--previous <prev.json>] [--notes-file <md>] \
 *     [--expires-in 90] <partial1.json> <partial2.json> ...
 */

import {
  type AppUpdatePayload,
  mergeAndSignAppUpdates,
  QUTTY_UPDATE_PUBLIC_KEY,
  verifyAppUpdateEnvelope,
} from "../lib/updates/config.ts";

let outPath = "";
let prevPath = "";
let notesFile = "";
let expiresInDays = 90;
const inputs: string[] = [];

for (let i = 0; i < Deno.args.length; i++) {
  const a = Deno.args[i];
  if (a === "--out") outPath = Deno.args[++i] ?? "";
  else if (a === "--previous") prevPath = Deno.args[++i] ?? "";
  else if (a === "--notes-file") notesFile = Deno.args[++i] ?? "";
  else if (a === "--expires-in") {
    expiresInDays = Number.parseInt(Deno.args[++i] ?? "90", 10) || 90;
  } else inputs.push(a);
}

if (!outPath || inputs.length === 0) {
  console.error(
    "Usage: merge-app-updates.ts --out <out.json> [--previous <prev.json>] [--notes-file <md>] <partial.json...>",
  );
  Deno.exit(2);
}

const privateKeyPem = Deno.env.get("DENEXT_OTA_SIGNING_KEY")?.trim();
if (!privateKeyPem) {
  console.error("DENEXT_OTA_SIGNING_KEY environment variable is required");
  Deno.exit(1);
}

const partials: AppUpdatePayload[] = [];
for (const file of inputs) {
  const raw = JSON.parse(await Deno.readTextFile(file));
  partials.push(await verifyAppUpdateEnvelope(raw, QUTTY_UPDATE_PUBLIC_KEY));
}

let previousSequence = 0;
if (prevPath) {
  try {
    const prevRaw = JSON.parse(await Deno.readTextFile(prevPath));
    const prev = await verifyAppUpdateEnvelope(
      prevRaw,
      QUTTY_UPDATE_PUBLIC_KEY,
    );
    previousSequence = prev.sequence;
  } catch {
    // No valid previous manifest (first release): start fresh.
  }
}

let releaseNotes: string | undefined;
if (notesFile) {
  try {
    const text = (await Deno.readTextFile(notesFile)).trim();
    if (text) releaseNotes = text.slice(0, 2000);
  } catch {
    // Optional notes file.
  }
}

const { envelope, payload } = await mergeAndSignAppUpdates({
  partials,
  privateKeyPem,
  previousSequence,
  releaseNotes,
  expiresInDays,
});

await Deno.writeTextFile(outPath, JSON.stringify(envelope, null, 2) + "\n");
console.log(
  `Merged ${payload.app} ${payload.version} (${
    Object.keys(payload.platforms).sort().join(", ")
  }) seq=${payload.sequence} expires=${payload.expiresAt} -> ${outPath}`,
);
