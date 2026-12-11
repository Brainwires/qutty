// lib/web/default-browser.ts: Settings → Browser → Default browser's words and its button.

import { assert, assertEquals } from "@std/assert";
import type { DefaultBrowserStatus } from "denext/desktop/app";
import {
  canAskToBeDefault,
  defaultBrowserFailure,
  defaultBrowserText,
  setOutcomeText,
} from "../lib/web/default-browser.ts";

const status = (
  o: Partial<DefaultBrowserStatus> = {},
): DefaultBrowserStatus => ({
  isDefault: false,
  canSet: true,
  schemes: { http: false, https: false },
  ...o,
});

Deno.test("default browser: the status in a sentence", () => {
  assertEquals(
    defaultBrowserText(
      status({ isDefault: true, schemes: { http: true, https: true } }),
    ),
    "Qutty is your default browser.",
  );
  assertEquals(
    defaultBrowserText(status()),
    "Another browser is your default browser.",
  );
  assertEquals(
    defaultBrowserText(status({ schemes: { http: false, https: true } })),
    "Qutty opens https links only: another browser opens the others.",
  );
});

Deno.test("default browser: the button shows while Qutty is not, where the OS lets it ask", () => {
  assert(canAskToBeDefault(status(), "mac"));
  assert(!canAskToBeDefault(status({ isDefault: true }), "mac"));
  assert(!canAskToBeDefault(status({ canSet: false }), "other"));
  // Windows: never `canSet`, the call opens Settings → Default apps.
  assert(canAskToBeDefault(status({ canSet: false }), "win"));
});

Deno.test("default browser: what asking came to", () => {
  const after = status({ isDefault: true });
  assertEquals(setOutcomeText({ result: "ok", status: after }), "");
  assertEquals(
    setOutcomeText({ result: "declined", status: status() }),
    "You kept your current default browser.",
  );
  assert(
    setOutcomeText({ result: "settings-opened", status: status() })
      .includes("Default apps"),
  );
  assertEquals(
    setOutcomeText({
      result: "not-supported",
      status: status({ reason: "not an installed package" }),
    }),
    "not an installed package",
  );
  assertEquals(
    setOutcomeText({ result: "failed", status: status({ reason: "xdg" }) }),
    "The system could not change the default browser: xdg",
  );
});

Deno.test("default browser: hidden off the desktop app, a note on an older runtime", () => {
  assertEquals(defaultBrowserFailure({ code: "unavailable" }), {
    kind: "hidden",
  });
  assertEquals(defaultBrowserFailure(new Error("x")), { kind: "hidden" });
  assertEquals(defaultBrowserFailure({ code: "unsupported" }).kind, "note");
});
