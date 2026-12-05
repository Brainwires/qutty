# qutty.ps1: the shell is the harness, for PowerShell (Windows PowerShell 5.1 and PowerShell 7).
# In a Qutty tile, a line that starts with the prefix and a space (default ", ") is a request to
# the model instead of a command:
#
#   , list the five biggest files here      <Enter>
#
# The explanation prints above the prompt and the proposed command lands in the edit buffer.
# Nothing runs until you press Enter on it yourself. `, next` continues (the hub remembers the
# earlier requests, and this script sends the commands you ran since, with their exit status and
# folder). `, help` lists the other words (inbox, say, to, reset). Every other line runs as it
# always did.
#
# Installed to ~\.qutty\shell\ by Qutty; dot-sourced from $PROFILE by Settings > Agent
# integration (or by hand: `. ~\.qutty\shell\qutty.ps1`). Outside a Qutty tile it does nothing.
# A profile runs only under an execution policy that allows local scripts (RemoteSigned, the
# default of PowerShell 7 and of Windows Server; Windows PowerShell on Windows 10 and 11 defaults
# to Restricted: `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`).
#
# How: PSReadLine's Enter key is bound to a handler that reads the line before PowerShell parses
# it. An ordinary line is accepted as before (with the function Enter had: AcceptLine or
# ValidateAndAcceptLine). A request is sent to the tile's hub; the explanation prints below the
# line, the prompt is drawn again under it and the proposed command replaces the buffer.
# Ctrl+C while the model thinks cancels the request. The hub is reached over TCP ($QUTTY_HUB,
# host:port), the tile's token ($QUTTY_TILE_TOKEN) sent as the first line, as qutty-agent does.
#
# Shell integration marks (OSC 133, lib/shell-marks.ts), the same as the zsh plugin's:
#   133;A                           the prompt starts (the prompt function);
#   133;B                           the input starts (the end of the prompt);
#   133;C;cmdline_url=<line>        a command starts (PSReadLine's PSConsoleHostReadLine returned
#                                   the line);
#   133;D;<exit>;cmdline_url=<line>;duration=<s>
#                                   it ended (the next prompt). <exit>: 0 when it succeeded
#                                   ($?), else $LASTEXITCODE when the command set it to a new
#                                   value other than 0 (a program's exit code), else 1 (a
#                                   cmdlet's failure; also a program that failed with the same
#                                   code as the one before it).
# and the folder as OSC 7 (`file://<host>/C:/Users/me`) at each prompt. They are invisible;
# QUTTY_SHELL_MARKS=off leaves them out. The original prompt function still draws the prompt,
# with $? and $LASTEXITCODE as the command left them.
#
# New hub messages are announced above the prompt when their count rose since the last check,
# at most every QUTTY_AGENT_NOTIFY_EVERY seconds (default 5; 0: every prompt; off: never).
#
# Settings (environment): QUTTY_AGENT_PREFIX (default ,), QUTTY_AGENT_BRAIN (auto | claude |
# ollama), QUTTY_AGENT_MODEL, QUTTY_AGENT_NOTIFY_EVERY, QUTTY_SHELL_MARKS.
#
# This file is ASCII on purpose: Windows PowerShell 5.1 reads a script without a byte-order mark
# in the ANSI code page.

if (-not ($env:QUTTY_SOCK -or $env:QUTTY_HUB)) { return }
if ($global:__qutty) { return }
if ($Host.Name -ne 'ConsoleHost') { return }
if ([Environment]::GetCommandLineArgs() -contains '-NonInteractive') { return }

$global:__qutty = @{
  Prefix     = $(if ($null -ne $env:QUTTY_AGENT_PREFIX) { $env:QUTTY_AGENT_PREFIX } else { ',' })
  # The command running: its line, folder and start (null: none).
  Cmd        = $null
  CmdDir     = $null
  Started    = [DateTime]::UtcNow
  CodeBefore = $null
  # Recent commands: "<exit>`t<folder>`t<line>", oldest first (the last 10).
  History    = New-Object System.Collections.Generic.List[string]
  Unread     = 0
  UnreadAt   = [DateTime]::MinValue
  Prompt     = $function:prompt
  ReadLine   = $null
  Enter      = 'AcceptLine'
}

# An OSC 133 mark (`A`, `B`, `C;cmdline_url=...`, `D;<exit>...`), or '' with QUTTY_SHELL_MARKS=off.
function global:__QuttyMark([string]$Mark) {
  if ($env:QUTTY_SHELL_MARKS -eq 'off') { return '' }
  return [string][char]27 + ']133;' + $Mark + [char]7
}

# A command line for `cmdline_url=`: one line, `%` and `;` percent-escaped.
function global:__QuttyUrl([string]$Text) {
  $one = $Text -replace '[\x00-\x1f\x7f]+', ' '
  return $one.Trim().Replace('%', '%25').Replace(';', '%3B')
}

# OSC 7 for the current folder (a file system folder only).
function global:__QuttyCwd {
  if ($env:QUTTY_SHELL_MARKS -eq 'off') { return '' }
  $loc = Get-Location
  if ($loc.Provider.Name -ne 'FileSystem') { return '' }
  $path = $loc.ProviderPath.Replace('\', '/')
  $path = $path.Replace('%', '%25').Replace(' ', '%20').Replace('#', '%23').Replace('?', '%3F')
  $path = $path -replace '[\x00-\x1f\x7f]', ''
  if (-not $path.StartsWith('/')) { $path = '/' + $path }
  return [string][char]27 + ']7;file://' + $env:COMPUTERNAME + $path + [char]7
}

# A command starts: remember it and send `133;C`.
function global:__QuttyStarted([string]$Line) {
  $q = $global:__qutty
  $q.Cmd = $null
  if ([string]::IsNullOrWhiteSpace($Line)) { return }
  $q.Cmd = ($Line -replace '[\r\n\t]+', ' ').Trim()
  $q.CmdDir = (Get-Location).ProviderPath
  $q.Started = [DateTime]::UtcNow
  $q.CodeBefore = $global:LASTEXITCODE
  [Console]::Write((__QuttyMark ('C;cmdline_url=' + (__QuttyUrl $q.Cmd))))
}

# The command that ran ended: `133;D` with its exit status, line and duration; keep it. A failure
# is a program's exit code when the command changed $LASTEXITCODE to it, else 1 (a cmdlet's).
function global:__QuttyDone([bool]$Ok, $Code) {
  $q = $global:__qutty
  if ($null -eq $q.Cmd) { return '' }
  $exit = 0
  if (-not $Ok) {
    $exit = 1
    if ($Code -is [int] -and $Code -ne 0 -and $Code -ne $q.CodeBefore) { $exit = $Code }
  }
  $secs = ([DateTime]::UtcNow - $q.Started).TotalSeconds
  $took = [string]::Format([Globalization.CultureInfo]::InvariantCulture, '{0:0.###}', $secs)
  $line = $q.Cmd
  $q.Cmd = $null
  if (-not $line.StartsWith($q.Prefix + ' ')) {
    $q.History.Add([string]$exit + "`t" + $q.CmdDir + "`t" + $line)
    while ($q.History.Count -gt 10) { $q.History.RemoveAt(0) }
  }
  return (__QuttyMark ('D;' + $exit + ';cmdline_url=' + (__QuttyUrl $line) + ';duration=' + $took))
}

# Send one line to the hub; the lines it answers, until it closes (or $Seconds pass). Ctrl+C
# (with $CancelId) sends `agent-cancel` and returns 'cancelled'. Nothing when it cannot be reached.
# (`return ,$out`: the list itself, not its items one by one.)
function global:__QuttyHub([string]$Line, [int]$Seconds, [string]$CancelId) {
  $hub = $env:QUTTY_HUB
  $token = $env:QUTTY_TILE_TOKEN
  $out = New-Object System.Collections.Generic.List[string]
  if (-not $hub -or -not $token) { return ,$out }
  $i = $hub.LastIndexOf(':')
  if ($i -lt 1) { return ,$out }
  $client = New-Object System.Net.Sockets.TcpClient
  # Ctrl+C is a key here, not a signal (PSReadLine sets this while it reads; a handler may run
  # outside that), and put back after.
  $ctrlC = [Console]::TreatControlCAsInput
  try {
    if ($CancelId) { [Console]::TreatControlCAsInput = $true }
    if (-not $client.ConnectAsync($hub.Substring(0, $i), [int]$hub.Substring($i + 1)).Wait(3000)) {
      return ,$out
    }
    $stream = $client.GetStream()
    $utf8 = New-Object System.Text.UTF8Encoding($false)
    $bytes = $utf8.GetBytes($token + "`n" + $Line + "`n")
    $stream.Write($bytes, 0, $bytes.Length)
    $stream.Flush()
    $reader = New-Object System.IO.StreamReader($stream, $utf8)
    $deadline = [DateTime]::UtcNow.AddSeconds($Seconds)
    while ($true) {
      $next = $reader.ReadLineAsync()
      while (-not $next.Wait(100)) {
        if ([DateTime]::UtcNow -gt $deadline) { return ,$out }
        if ($CancelId -and [Console]::KeyAvailable) {
          $key = [Console]::ReadKey($true)
          # A terminal's Ctrl+C comes through a pseudoconsole as the character ETX (3), which may
          # not carry the C key and the Control modifier: either one is Ctrl+C.
          if ([int]$key.KeyChar -eq 3 -or
            ($key.Key -eq 'C' -and ($key.Modifiers -band [ConsoleModifiers]::Control))) {
            $null = __QuttyHub ('{"qutty":"agent-cancel","id":"' + $CancelId + '"}') 2 ''
            $out.Clear()
            $out.Add('cancelled')
            return ,$out
          }
        }
      }
      if ($null -eq $next.Result) { return ,$out }
      $out.Add($next.Result)
      if ($next.Result -eq 'end') { return ,$out }
    }
  } catch {
    return ,$out
  } finally {
    $client.Close()
    if ($CancelId) { [Console]::TreatControlCAsInput = $ctrlC }
  }
}

# Announce new hub messages when their count rose (at most every QUTTY_AGENT_NOTIFY_EVERY s).
function global:__QuttyNotify {
  $q = $global:__qutty
  $every = $env:QUTTY_AGENT_NOTIFY_EVERY
  if ($every -eq 'off') { return }
  if ($every -notmatch '^\d+$') { $every = 5 }
  if (([DateTime]::UtcNow - $q.UnreadAt).TotalSeconds -lt [int]$every) { return }
  $q.UnreadAt = [DateTime]::UtcNow
  $reply = __QuttyHub '{"qutty":"unread"}' 1 ''
  if ($reply.Count -lt 1 -or $reply[0] -notmatch '^\d+$') { return }
  $n = [int]$reply[0]
  if ($n -gt $q.Unread) {
    $s = 's'
    if ($n -eq 1) { $s = '' }
    $mail = '(mail)'
    if ([Console]::OutputEncoding.CodePage -eq 65001) { $mail = [char]::ConvertFromUtf32(0x1F4EC) }
    [Console]::Write([string][char]27 + '[2m' + $mail + ' ' + $n + ' new message' + $s + ' - ' +
      $q.Prefix + ' inbox' + [char]27 + "[0m`n")
  }
  $q.Unread = $n
}

# Ask: print the explanation; return the proposed command ($null: none).
function global:__QuttyAsk([string]$Request) {
  $q = $global:__qutty
  $history = @()
  foreach ($h in $q.History) {
    $parts = $h.Split("`t", 3)
    $history += [ordered]@{ exit = [int]$parts[0]; cwd = $parts[1]; cmd = $parts[2] }
  }
  $id = [string]$PID + '-' + (Get-Random)
  $brain = 'auto'
  if ($env:QUTTY_AGENT_BRAIN) { $brain = $env:QUTTY_AGENT_BRAIN }
  $model = ''
  if ($env:QUTTY_AGENT_MODEL) { $model = $env:QUTTY_AGENT_MODEL }
  $cwd = (Get-Location).ProviderPath
  if (-not $cwd) { $cwd = '' }
  $json = ConvertTo-Json -Compress -Depth 4 ([ordered]@{
      qutty = 'agent'; id = $id; text = $Request; cwd = $cwd; shell = 'powershell'
      os = 'Windows'; brain = $brain; model = $model; history = [object[]]$history
    })
  $e = [string][char]27
  [Console]::Write($e + '[2mqutty: thinking...' + $e + '[0m')
  $reply = __QuttyHub $json 150 $id
  [Console]::Write("`r" + $e + '[K')
  $command = $null
  $ended = $false
  foreach ($r in $reply) {
    $sp = $r.IndexOf(' ')
    if ($sp -lt 0) { $key = $r; $value = '' } else { $key = $r.Substring(0, $sp); $value = $r.Substring($sp + 1) }
    # The hub percent-encodes %, \ and control characters.
    $value = [Uri]::UnescapeDataString($value)
    switch ($key) {
      'explain' { [Console]::Write($e + '[2m' + $value + $e + "[0m`n") }
      'warn' { [Console]::Write($e + '[33m! ' + $value + $e + "[0m`n") }
      'error' { [Console]::Write($e + '[31mqutty: ' + $value + $e + "[0m`n") }
      'command' { $command = $value }
      'cancelled' { [Console]::Write($e + "[31mqutty: cancelled" + $e + "[0m`n") ; $ended = $true }
      'end' { $ended = $true }
    }
  }
  if (-not $ended) { [Console]::Write($e + "[31mqutty: no answer from the hub" + $e + "[0m`n") }
  return $command
}

# The prompt: `133;D` for what ran, OSC 7, any new messages, then `133;A`, the original prompt and
# `133;B`. $? and $LASTEXITCODE are put back before the original prompt runs.
function global:prompt {
  $ok = $global:?
  $code = $global:LASTEXITCODE
  [Console]::Write((__QuttyDone $ok $code) + (__QuttyCwd))
  try { __QuttyNotify } catch { }
  $global:LASTEXITCODE = $code
  if (-not $ok) { Write-Error 'qutty' -ErrorAction Ignore }
  $text = & $global:__qutty.Prompt
  return (__QuttyMark 'A') + $text + (__QuttyMark 'B')
}

if (Get-Command PSConsoleHostReadLine -ErrorAction SilentlyContinue) {
  $global:__qutty.ReadLine = $function:PSConsoleHostReadLine
  function global:PSConsoleHostReadLine {
    $line = & $global:__qutty.ReadLine
    __QuttyStarted $line
    return $line
  }
}

if (Get-Command Set-PSReadLineKeyHandler -ErrorAction SilentlyContinue) {
  $bound = Get-PSReadLineKeyHandler -Bound | Where-Object { $_.Key -eq 'Enter' } | Select-Object -First 1
  if ($bound -and @('AcceptLine', 'ValidateAndAcceptLine') -contains $bound.Function) {
    $global:__qutty.Enter = $bound.Function
  }
  Set-PSReadLineKeyHandler -Chord Enter -BriefDescription QuttyAgentEnter `
    -Description 'Qutty: a line starting with the prefix and a space goes to the shell agent' `
    -ScriptBlock {
    param($key, $arg)
    $q = $global:__qutty
    $line = $null
    $cursor = $null
    [Microsoft.PowerShell.PSConsoleReadLine]::GetBufferState([ref]$line, [ref]$cursor)
    if (-not $q.Prefix -or -not $line.StartsWith($q.Prefix + ' ')) {
      if ($q.Enter -eq 'ValidateAndAcceptLine') {
        [Microsoft.PowerShell.PSConsoleReadLine]::ValidateAndAcceptLine($key, $arg)
      } else {
        [Microsoft.PowerShell.PSConsoleReadLine]::AcceptLine($key, $arg)
      }
      return
    }
    [Microsoft.PowerShell.PSConsoleReadLine]::AddToHistory($line)
    [Microsoft.PowerShell.PSConsoleReadLine]::EndOfLine($null, $null)
    [Console]::Write("`n")
    $request = $line.Substring($q.Prefix.Length + 1)
    if ($request -eq 'inbox') { $q.Unread = 0 }
    $proposal = __QuttyAsk $request
    # The prompt again, under what was printed, holding the proposed command (or nothing).
    [Microsoft.PowerShell.PSConsoleReadLine]::InvokePrompt($null, [Console]::CursorTop)
    if ($null -eq $proposal) { $proposal = '' }
    [Microsoft.PowerShell.PSConsoleReadLine]::Replace(0, $line.Length, $proposal)
  }
}
