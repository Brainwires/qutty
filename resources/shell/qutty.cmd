@echo off
rem qutty.cmd: the shell is the harness, for Command Prompt (cmd.exe).
rem In a Qutty tile, a line that starts with the prefix and a space (default ", ") is a request to
rem the model instead of a command:
rem
rem   , list the five biggest files here      <Enter>
rem
rem Installed to %USERPROFILE%\.qutty\shell\qutty.cmd by Qutty; loaded by cmd-autorun.cmd when
rem Settings > Agent integration > Shell agent (Command Prompt) is installed. Outside a Qutty tile
rem it does nothing. ASCII only (cmd.exe reads .cmd files in the OEM/ANSI code page).

if "%~1"=="--init" goto :init
if "%QUTTY_HUB%"=="" if "%QUTTY_SOCK%"=="" (
  echo qutty-agent: not in a Qutty tile ^(no QUTTY_HUB^) 1>&2
  exit /b 2
)
if "%QUTTY_TILE_TOKEN%"=="" (
  echo qutty-agent: not in a Qutty tile ^(no QUTTY_TILE_TOKEN^) 1>&2
  exit /b 2
)

setlocal EnableExtensions DisableDelayedExpansion
set "QUTTY_CMD_REQ=%*"
set "QUTTY_CMD_CWD=%CD%"
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command ^
  "$req = $env:QUTTY_CMD_REQ; if (-not $req) { $req = 'next' };" ^
  "$hub = $env:QUTTY_HUB; $tok = $env:QUTTY_TILE_TOKEN; $i = $hub.LastIndexOf(':');" ^
  "if ($i -lt 1) { [Console]::Error.WriteLine('qutty: invalid QUTTY_HUB'); exit 1 };" ^
  "$brain = if ($env:QUTTY_AGENT_BRAIN) { $env:QUTTY_AGENT_BRAIN } else { 'auto' };" ^
  "$model = if ($env:QUTTY_AGENT_MODEL) { $env:QUTTY_AGENT_MODEL } else { '' };" ^
  "$cwd = if ($env:QUTTY_CMD_CWD) { $env:QUTTY_CMD_CWD } else { '' };" ^
  "$id = [string]$PID + '-' + (Get-Random);" ^
  "$json = ConvertTo-Json -Compress -Depth 4 ([ordered]@{ qutty='agent'; id=$id; text=$req; cwd=$cwd; shell='cmd'; os='Windows'; brain=$brain; model=$model; history=@() });" ^
  "$e = [string][char]27; [Console]::Error.Write($e + '[2mqutty: thinking...' + $e + '[0m');" ^
  "$c = New-Object System.Net.Sockets.TcpClient; $cmd = $null; $ended = $false; $failed = $false;" ^
  "try {" ^
  "  if (-not $c.ConnectAsync($hub.Substring(0, $i), [int]$hub.Substring($i + 1)).Wait(3000)) { throw 'connect timeout' };" ^
  "  $s = $c.GetStream(); $u = New-Object System.Text.UTF8Encoding($false);" ^
  "  $b = $u.GetBytes($tok + \"`n\" + $json + \"`n\"); $s.Write($b, 0, $b.Length); $s.Flush();" ^
  "  $r = New-Object System.IO.StreamReader($s, $u); $dl = [DateTime]::UtcNow.AddSeconds(150);" ^
  "  while ($true) {" ^
  "    $t = $r.ReadLineAsync(); while (-not $t.Wait(100)) { if ([DateTime]::UtcNow -gt $dl) { break } };" ^
  "    if (-not $t.IsCompleted -or $null -eq $t.Result) { break };" ^
  "    $line = $t.Result; $sp = $line.IndexOf(' ');" ^
  "    $k = if ($sp -lt 0) { $line } else { $line.Substring(0, $sp) };" ^
  "    $v = if ($sp -lt 0) { '' } else { [Uri]::UnescapeDataString($line.Substring($sp + 1)) };" ^
  "    if ($k -eq 'end') { $ended = $true; break };" ^
  "    [Console]::Error.Write(\"`r\" + $e + '[K');" ^
  "    switch ($k) {" ^
  "      'explain' { [Console]::Error.WriteLine($e + '[2m' + $v + $e + '[0m') }" ^
  "      'warn' { [Console]::Error.WriteLine($e + '[33m! ' + $v + $e + '[0m') }" ^
  "      'error' { [Console]::Error.WriteLine($e + '[31mqutty: ' + $v + $e + '[0m'); $failed = $true }" ^
  "      'command' { $cmd = $v }" ^
  "    }" ^
  "  }" ^
  "} catch { [Console]::Error.Write(\"`r\" + $e + '[K' + $e + '[31mqutty: no answer from the hub' + $e + \"[0m`n\"); exit 1 }" ^
  "finally { $c.Close(); [Console]::Error.Write(\"`r\" + $e + '[K') };" ^
  "if (-not $ended) { [Console]::Error.WriteLine($e + '[31mqutty: no answer from the hub' + $e + '[0m'); exit 1 };" ^
  "if ($failed) { exit 1 };" ^
  "if ($cmd) {" ^
  "  $one = ($cmd -replace '[\r\n]+', ' ').Trim();" ^
  "  $injected = $false;" ^
  "  if (-not [Console]::IsInputRedirected) {" ^
  "    try {" ^
  "      $sig = '[DllImport(\"kernel32.dll\",SetLastError=true)] public static extern IntPtr GetStdHandle(int h); [DllImport(\"kernel32.dll\",CharSet=CharSet.Unicode,SetLastError=true)] public static extern bool WriteConsoleInput(IntPtr h, INPUT_RECORD[] b, uint len, out uint written); [StructLayout(LayoutKind.Sequential)] public struct INPUT_RECORD { public ushort EventType; public ushort Pad; public int KeyDown; public ushort Repeat; public ushort Vk; public ushort Scan; public char Ch; public uint State; }';" ^
  "      $k32 = Add-Type -MemberDefinition $sig -Name QuttyConIn -Namespace Qutty -PassThru -ErrorAction Stop;" ^
  "      $h = $k32::GetStdHandle(-10); $recs = New-Object 'Qutty.QuttyConIn+INPUT_RECORD[]' ($one.Length * 2);" ^
  "      for ($j = 0; $j -lt $one.Length; $j++) {" ^
  "        $recs[$j*2].EventType = 1; $recs[$j*2].KeyDown = 1; $recs[$j*2].Repeat = 1; $recs[$j*2].Ch = $one[$j];" ^
  "        $recs[$j*2+1].EventType = 1; $recs[$j*2+1].KeyDown = 0; $recs[$j*2+1].Repeat = 1; $recs[$j*2+1].Ch = $one[$j];" ^
  "      }" ^
  "      [uint32]$w = 0; $injected = $k32::WriteConsoleInput($h, $recs, [uint32]$recs.Length, [ref]$w);" ^
  "    } catch { $injected = $false }" ^
  "  }" ^
  "  if (-not $injected) { [Console]::Out.WriteLine($one) }" ^
  "}"
exit /b %ERRORLEVEL%

:init
if "%QUTTY_HUB%"=="" if "%QUTTY_SOCK%"=="" exit /b 0
if defined __QUTTY_CMD_LOADED exit /b 0
set "__QUTTY_CMD_LOADED=1"
if "%QUTTY_AGENT_PREFIX%"=="" set "QUTTY_AGENT_PREFIX=,"
doskey %QUTTY_AGENT_PREFIX%=call "%~f0" $*
doskey qutty-agent=call "%~f0" $*
if /I not "%QUTTY_SHELL_MARKS%"=="off" (
  if "%PROMPT%"=="" set "PROMPT=$P$G"
  set "PROMPT=$E]133;A$E\%PROMPT%"
)
exit /b 0
