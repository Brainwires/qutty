#!/usr/bin/env -S deno run -A
/**
 * Static export wrapper for Qutty (`deno task export`).
 *
 * Runs `denext export .` (forwarding `DENEXT_PLATFORM` and CLI arguments) and, whenever
 * `DENEXT_OTA_SIGNING_KEY` is present (release builds & packaging dry-runs), immediately stamps a
 * signed `out/_denext/ota.json` with a monotonic Unix-seconds `sequence` so packaged desktop apps
 * carry the UI OTA downgrade floor required by `desktop.update.ui`.
 */

const DENEXT_CLI = "jsr:@denext/denext@^5.4.0/cli";

async function runOrExit(args: string[]): Promise<void> {
  const status = await new Deno.Command(Deno.execPath(), {
    args,
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
  }).spawn().status;
  if (!status.success) Deno.exit(status.code || 1);
}

// Pre-warm the pinned Denext runtime cache before `denext export` so cold-cache CI runners
// (especially Windows) do not hit Denext 5.3.0's rank-6 channel refresh vs rank-3 toolchain
// download lock-order violation.
await new Deno.Command(Deno.execPath(), {
  args: ["run", "-A", DENEXT_CLI, "runtime", "path"],
  stdin: "null",
  stdout: "null",
  stderr: "inherit",
}).spawn().status;

await runOrExit(["run", "-A", DENEXT_CLI, "export", ".", ...Deno.args]);

if (Deno.env.get("DENEXT_OTA_SIGNING_KEY")?.trim()) {
  const platform = Deno.env.get("DENEXT_PLATFORM")?.trim();
  const otaPlatform = platform === "darwin" ? "macos" : platform;
  const manifestArgs = [
    "run",
    "-A",
    DENEXT_CLI,
    "ota",
    "manifest",
    "out",
    "--app-id",
    "org.qutty.Qutty",
    "--expires-in",
    "90",
    ...(otaPlatform === "macos" || otaPlatform === "linux" ||
        otaPlatform === "windows"
      ? ["--platform", otaPlatform]
      : []),
  ];
  await runOrExit(manifestArgs);
}
