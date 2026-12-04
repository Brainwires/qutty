// desktop/sandbox.ts on Windows: the Docker sandbox stays off for now, and every call answers a
// clear `unavailable` status (Settings shows its message), never an error.

import { assertEquals, assertStringIncludes } from "@std/assert";
import {
  WINDOWS_SANDBOX_MESSAGE,
  windowsSandboxStatus,
} from "../desktop/sandbox.ts";
import { containerName } from "../lib/sandbox/docker.ts";
import { DEFAULT_SANDBOX } from "../lib/sandbox/settings.ts";

Deno.test("sandbox on Windows: unavailable, with why, for the window's container", () => {
  const s = windowsSandboxStatus("main");
  assertEquals(s, {
    phase: "unavailable",
    message: WINDOWS_SANDBOX_MESSAGE,
    container: containerName("main"),
    image: DEFAULT_SANDBOX.image,
  });
  assertStringIncludes(s.message!, "not available on Windows yet");
});
