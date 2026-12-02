// Shared helpers for the companion's looks (Settings → Companion → Look,
// app/companion/look-settings.tsx): the built-in looks and the user looks (not a test module itself).

import { type App, waitFor } from "./harness.ts";

/** A choice in the Look picker (its `data-value` is the look's id). */
export const CHOICE = "[data-testid=setting-companion-look]";

/** Pick look `id` in Settings → Companion → Look. */
export async function pickLook(app: App, id: string): Promise<void> {
  await app.openSettings("companion");
  const sel = `${CHOICE}[data-value="${id}"]`;
  await waitFor(() => app.exists(sel), 3000, `the ${id} choice`);
  await app.click(sel);
  await waitFor(
    () =>
      app.eval(
        (s: string) =>
          document.querySelector(s)?.getAttribute("aria-checked") === "true",
        sel,
      ),
    2000,
    `${id} picked`,
  );
  await app.closeSettings();
}
