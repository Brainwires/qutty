// Shared pieces of the saved-password tests: the engine's origin as the hook would report it, a
// store over the test-double vault (never the real keychain) and an in-memory file.

import { EngineOrigin } from "../lib/passkeys/engine-origin.ts";
import {
  memoryPasswordIo,
  memoryVault,
  PasswordStore,
} from "../lib/passwords/store.ts";

/** What the engine would report for a top-level frame on `origin`. */
export const engine = (origin: string) =>
  EngineOrigin.fromHook({ origin, sameOriginWithAncestors: true });

/** A store over the in-memory vault and file, with a clock the test moves. */
export function testStore(start = 1_000_000) {
  const vault = memoryVault();
  const io = memoryPasswordIo();
  let now = start;
  const store = new PasswordStore({ vault, io, now: () => now });
  return {
    store,
    vault,
    io,
    tick(ms = 1000) {
      now += ms;
    },
  };
}

/** A fixture file's text. */
export function fixture(name: string): string {
  return Deno.readTextFileSync(
    new URL(`./fixtures/passwords/${name}`, import.meta.url),
  );
}

let nextEventId = 1;

/**
 * An autofill hook event in Denext's final wire form (`id`, the denext ids of the web view and
 * window, the partition, the engine's frame) on `origin`, with `event`'s kind and fields.
 */
export function wireEvent(
  origin: string,
  event: Record<string, unknown>,
  frame: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: nextEventId++,
    webviewId: 7,
    windowId: 3,
    partition: "persist:qutty-web",
    frame: {
      origin,
      topOrigin: origin,
      sameOriginWithAncestors: true,
      ...frame,
    },
    ...event,
  };
}
