// `QUTTY_PTY_SELFTEST=notify`: a check, in the running app, that a system notification can be
// posted through the runtime's backend `notify` (the `notifications` capability), as the agents'
// and the downloads' are (desktop/notifier.ts). On Windows that is a toast, which needs an
// AppUserModelID: CI runs it on the source build and on the package (scripts/windows-selftests.ps1)
// so a runtime or packaging change that makes every post fail is caught. Whether the toast is
// seen on screen is for a person; the post must not be refused.
//
// The downloads extension (desktop/downloads.ts) runs it once its host is set up; it logs
// `notify self-test: OK` and the app exits (1 on failure).
//
//   HOME=$(mktemp -d) QUTTY_PTY_SELFTEST=notify DENEXT_DESKTOP_HEADLESS=1 deno task desktop

import type { DesktopExtensionHost } from "denext/desktop";

const TIMEOUT_MS = 20_000;

const log = (m: string) => console.error(`notify self-test: ${m}`);

/** Post one notification through `host.notify`; throws when the runtime refuses it. */
export async function notifySelfTest(
  host: Pick<DesktopExtensionHost, "notify">,
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const posted = await Promise.race([
    host.notify({
      title: "Qutty self-test",
      body: "A notification from the self-test (it can be dismissed).",
      tag: "qutty-selftest-notify",
    }),
    new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`no answer from notify in ${TIMEOUT_MS} ms`)),
        TIMEOUT_MS,
      );
    }),
  ]).finally(() => clearTimeout(timer));
  log(`posted (${posted === undefined ? "no handle" : "a handle"})`);
  try {
    await (posted as { close?: () => unknown } | undefined)?.close?.();
  } catch { /* already gone */ }
  log("OK");
}
