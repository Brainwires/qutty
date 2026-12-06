# The Windows smoke test: Qutty's own headless self-tests, run from this checkout under a
# throwaway profile (docs/windows.md). CI's "Build from source (Windows)" job runs it, and so can
# you on a PC after following the README's recipe:
#
#   powershell -ExecutionPolicy Bypass -File scripts\windows-selftests.ps1    # the source build
#   powershell -ExecutionPolicy Bypass -File scripts\windows-selftests.ps1 -Exe dist\Qutty-x64\Qutty-x64.exe
#
# Each test starts the app with QUTTY_PTY_SELFTEST set, with no window shown, and waits for its
# "<name> self-test: OK" line and exit code 0:
#
#   pty      a ConPTY shell starts and answers 6*7 (desktop/pty.ts)
#   menus    the native menu bar as the runtime gets it (desktop/menus-selftest.ts)
#   hub      a tile's hook and MCP round trips through the installed qutty-relay, over the hub's
#            TCP endpoint and a token (desktop/hub-selftest.ts; needs `deno task relay:build`)
#   persist  the PTY daemon's round trip: a shell kept in the daemon across a quit, found again by
#            the next launch (two launches, desktop/persist-selftest.ts). On Windows the daemon
#            listens on 127.0.0.1 with a port file and a token in the profile's LOCALAPPDATA
#            (desktop/ptyd-tcp.ts). Between the two launches, while the daemon runs, its folder's
#            ACL is checked (only this user: what `icacls` lists).
#   notify   a system notification (a toast) posted through the runtime's `notify` is not refused
#            (desktop/notify-selftest.ts).
#   webtrap  diagnostics only, never in the default list: the web API trap on Google's sign-in
#            (desktop/webtrap-selftest.ts, docs/web-trap.md). It needs a window, so it runs with
#            the headless variables unset; WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS with
#            --remote-debugging-port=<n> gives it CDP, and QUTTY_WEB_TRAP_OUT names its JSON.
#
# With -Exe (a package) the app starts in the throwaway folder, not in this checkout, and without
# QUTTY_RELAY, so the hub test finds only the relay the package carries beside its .exe.
#
# USERPROFILE, APPDATA, LOCALAPPDATA and TEMP point into a fresh folder, so your own app data,
# ~\.qutty and kept shells are never touched (the daemon's port file and lock are in that
# LOCALAPPDATA); DENO_DIR stays where it is. Whatever the tests leave running under that folder,
# or from -Exe, is ended at the end, by its path.

param(
  # The app to start; default: the source build, `deno task desktop`.
  [string]$Exe = "",
  [string[]]$Tests = @("menus", "hub", "pty", "persist", "notify"),
  # The first launch downloads the runtime and the dependencies: minutes on a fresh machine.
  [int]$TimeoutSec = 900
)

$ErrorActionPreference = "Stop"
$repo = Split-Path -Parent $PSScriptRoot
$root = Join-Path ([IO.Path]::GetTempPath()) ("qutty-selftest-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Force $root | Out-Null
$denoDir = (deno info --json | Out-String | ConvertFrom-Json).denoDir
$saved = @{}
foreach ($n in "USERPROFILE", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP", "DENO_DIR", "QUTTY_PTY_SELFTEST",
  "DENEXT_DESKTOP_HEADLESS", "LAUFEY_HEADLESS", "QUTTY_RELAY", "QUTTY_PTYD_DIR") {
  $saved[$n] = [Environment]::GetEnvironmentVariable($n)
}

function Use-Profile([string]$name) {
  $h = Join-Path $root $name
  foreach ($d in "AppData\Roaming", "AppData\Local", "Temp") {
    New-Item -ItemType Directory -Force (Join-Path $h $d) | Out-Null
  }
  $env:USERPROFILE = $h
  $env:APPDATA = "$h\AppData\Roaming"
  $env:LOCALAPPDATA = "$h\AppData\Local"
  $env:TEMP = "$h\Temp"
  $env:TMP = "$h\Temp"
}

# One launch with QUTTY_PTY_SELFTEST=$test; true when it logged $expect and exited 0.
function Invoke-Launch([string]$test, [string]$label, [string]$expect) {
  $env:QUTTY_PTY_SELFTEST = $test
  $out = Join-Path $root "$label.out.log"
  $err = Join-Path $root "$label.err.log"
  Write-Host "::group::$label"
  $start = Get-Date
  if ($Exe) {
    # Not in the checkout: the package must bring what it needs (the relay beside its .exe).
    $p = Start-Process -FilePath $Exe -PassThru -NoNewWindow -WorkingDirectory $root `
      -RedirectStandardOutput $out -RedirectStandardError $err
  } else {
    $p = Start-Process -FilePath "deno" -ArgumentList "task", "desktop" -PassThru -NoNewWindow `
      -WorkingDirectory $repo -RedirectStandardOutput $out -RedirectStandardError $err
  }
  $null = $p.Handle # keeps the exit code readable after the process ends
  if (-not $p.WaitForExit($TimeoutSec * 1000)) {
    Write-Host "timed out after $TimeoutSec s: ending process tree $($p.Id)"
    & taskkill /T /F /PID $p.Id | Out-Null
    $p.WaitForExit()
  }
  $code = $p.ExitCode
  $text = (Get-Content -Raw $out -ErrorAction SilentlyContinue) + (Get-Content -Raw $err -ErrorAction SilentlyContinue)
  Write-Host $text
  Write-Host "::endgroup::"
  $ok = ($code -eq 0) -and ($text -match [regex]::Escape($expect))
  $took = [int]((Get-Date) - $start).TotalSeconds
  Write-Host ("{0}: {1} (exit {2}, {3} s)" -f $label, ($(if ($ok) { "OK" } else { "FAILED" })), $code, $took)
  return $ok
}

# Between the two persist launches the daemon runs: its port file is in the profile's
# `%LOCALAPPDATA%\org.qutty.Qutty\ptyd`, and that folder admits only this user (a protected ACL with
# one entry, full control for the current user's SID, inherited by its files: desktop/os/acl-win32.ts).
# What `icacls` on the folder shows, checked.
function Test-PtydFolder {
  $dir = Join-Path $env:LOCALAPPDATA "org.qutty.Qutty\ptyd"
  Write-Host "::group::ptyd folder ($dir)"
  try {
    $port = Get-ChildItem -LiteralPath $dir -Filter "ptyd-*.port" -ErrorAction SilentlyContinue
    Write-Host ($port | Select-Object Name, Length | Out-String)
    & icacls $dir | Write-Host
    $acl = Get-Acl -LiteralPath $dir
    $me = [Security.Principal.WindowsIdentity]::GetCurrent().User
    $rules = @($acl.Access)
    $only = $rules.Count -eq 1 -and
      $rules[0].IdentityReference.Translate([Security.Principal.SecurityIdentifier]) -eq $me -and
      $rules[0].AccessControlType -eq "Allow" -and
      ($rules[0].FileSystemRights -band [Security.AccessControl.FileSystemRights]::FullControl) -eq
        [Security.AccessControl.FileSystemRights]::FullControl
    $ok = $port -and $acl.AreAccessRulesProtected -and $only
    if (-not $port) { Write-Host "no ptyd-*.port while the daemon runs" }
    if (-not $acl.AreAccessRulesProtected) { Write-Host "the ACL inherits from its parent" }
    if (-not $only) { Write-Host "the ACL admits more than $me" }
    Write-Host ("ptyd folder: {0}" -f $(if ($ok) { "OK" } else { "FAILED" }))
    return [bool]$ok
  } finally {
    Write-Host "::endgroup::"
  }
}

$failed = @()
try {
  $env:DENO_DIR = $denoDir
  $env:DENEXT_DESKTOP_HEADLESS = "1"
  $env:LAUFEY_HEADLESS = "1"
  Remove-Item Env:QUTTY_PTYD_DIR -ErrorAction SilentlyContinue
  if ($Exe) {
    $Exe = (Resolve-Path $Exe).Path
    Remove-Item Env:QUTTY_RELAY -ErrorAction SilentlyContinue
  }
  foreach ($t in $Tests) {
    Use-Profile $t
    switch ($t) {
      "persist" {
        $ok = (Invoke-Launch "persist" "persist-1" "persist self-test: first launch: OK") -and
        (Test-PtydFolder) -and
        (Invoke-Launch "persist" "persist-2" "persist self-test: OK")
      }
      # The terminal check is QUTTY_PTY_SELFTEST=1 (desktop/pty.ts).
      "pty" { $ok = Invoke-Launch "1" "pty" "pty self-test: OK" }
      # A web view needs a shown window: this launch alone runs without the headless variables.
      "webtrap" {
        Remove-Item Env:DENEXT_DESKTOP_HEADLESS, Env:LAUFEY_HEADLESS -ErrorAction SilentlyContinue
        try { $ok = Invoke-Launch "webtrap" "webtrap" "webtrap self-test: OK" }
        finally { $env:DENEXT_DESKTOP_HEADLESS = "1"; $env:LAUFEY_HEADLESS = "1" }
      }
      default { $ok = Invoke-Launch $t $t "$t self-test: OK" }
    }
    if (-not $ok) { $failed += $t }
  }
} finally {
  # Whatever still runs from the throwaway folder or from -Exe (the PTY daemon is the app's own
  # executable; a hung app): ended by its path.
  Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and ($_.ExecutablePath.StartsWith($root, "OrdinalIgnoreCase") -or
        ($Exe -and $_.ExecutablePath -ieq $Exe)) } |
    ForEach-Object {
      Write-Host "ending $($_.ProcessId) $($_.ExecutablePath)"
      Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
    }
  foreach ($n in $saved.Keys) { [Environment]::SetEnvironmentVariable($n, $saved[$n]) }
  Remove-Item -Recurse -Force $root -ErrorAction SilentlyContinue
}

if ($failed.Count -gt 0) {
  Write-Host "self-tests FAILED: $($failed -join ', ')"
  exit 1
}
Write-Host "self-tests OK: $($Tests -join ', ')"
