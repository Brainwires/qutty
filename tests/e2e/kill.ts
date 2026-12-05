// Ending the e2e run's leftover processes by what their command line carries (a Chromium's
// profile folder), on every OS: the runner (tests/e2e/run.ts) and the harness share it.

/**
 * Kill every process whose command line contains `text`: `pkill -9 -f` on macOS and Linux; on
 * Windows, which has no pkill, the processes CIM lists with that command line, by their ids
 * (the text goes in through the environment, so nothing in it is PowerShell syntax).
 */
export async function killMatching(text: string): Promise<void> {
  const cmd = Deno.build.os === "windows"
    ? new Deno.Command("powershell.exe", {
      args: [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "$t = $env:E2E_KILL_MATCH; Get-CimInstance Win32_Process | " +
        "Where-Object { $_.CommandLine -and $_.CommandLine.Contains($t) -and $_.ProcessId -ne $PID } | " +
        "ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }",
      ],
      env: { E2E_KILL_MATCH: text },
      stdout: "null",
      stderr: "null",
    })
    : new Deno.Command("pkill", {
      args: ["-9", "-f", text],
      stdout: "null",
      stderr: "null",
    });
  await cmd.output().catch(() => {});
}
