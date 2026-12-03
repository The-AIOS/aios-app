# -----------------------------------------------------------------------------
# AIOS - Phase 1: make this PC capable of running a Claude session.
#
# The Windows counterpart of phase1-prerequisites.sh, and it stops at exactly
# the same place: this is the ONLY thing the app installs. Everything after it
# (cloning the framework, MCP auth, the spawn wrappers, hooks, the cold-start
# interview) is conversational and belongs to a Claude session following
# SETUP.md - which is written FOR a Claude session, with judgment a script
# cannot carry.
#
# Every step is CHECK-THEN-ACT and safe to re-run. Nothing is hidden: each step
# says what it is about to do, and the script ends by PROVING the result the
# same way the app's own doctor will.
#
# winget is the package manager here (Homebrew's role in the .sh). It ships with
# Windows 11 and modern Windows 10 as "App Installer". Without it there is
# nothing this script can honestly install, so it says so and names the pages -
# an impossible instruction is worse than no instruction.
# -----------------------------------------------------------------------------

$ErrorActionPreference = 'Continue'

function Say  { param($m) Write-Host ""; Write-Host $m -ForegroundColor White }
function Ok   { param($m) Write-Host "  [ok]   $m" -ForegroundColor Green }
function Skip { param($m) Write-Host "  [--]   $m" -ForegroundColor DarkGray }
function Warn { param($m) Write-Host "  [!]    $m" -ForegroundColor Yellow }

# "Is this tool really here?" - and on Windows Get-Command alone cannot answer that.
#
# %LOCALAPPDATA%\Microsoft\WindowsApps holds App Execution Alias STUBS that exist on a clean
# machine even when the tool does not. `python` is the notorious one: the stub's only job is to
# open the Microsoft Store, but Get-Command reports it as a command, so a bare check declared
# python installed, skipped the winget install, and left the operator with a launcher that
# cannot run anything - a green Phase 1 on a machine with no Python.
#
# The guard tests BEHAVIOUR, not the folder: winget itself legitimately lives in WindowsApps, so
# blacklisting the path would break the package manager this whole script depends on. A real
# tool answers --version with something version-shaped; the stub prints its "not found" notice.
# Only tools resolving inside WindowsApps pay for the probe, so the common case stays free.
function Have {
  param([string]$n)
  $c = Get-Command $n -ErrorAction SilentlyContinue
  if (-not $c) { return $false }
  if (-not $env:LOCALAPPDATA) { return $true }
  $aliasDir = Join-Path $env:LOCALAPPDATA 'Microsoft\WindowsApps'
  $src = [string]$c.Source
  if (-not $src -or -not $src.StartsWith($aliasDir, [System.StringComparison]::OrdinalIgnoreCase)) { return $true }
  $out = ''
  try { $out = (& $n --version 2>$null | Out-String) } catch { }
  return [bool]($out -match '\d+\.\d+')
}

Say "AIOS setup - Phase 1 of 2: the tools a Claude session needs"
Write-Host "  Phase 2 is the AIOS itself, and a Claude session does that part with you."
Write-Host "  Everything here is safe to run again; steps already done are skipped."

# -- 0. PowerShell profile ----------------------------------------------------
# A brand-new Windows account has NO profile file. Anything that appends to it
# (the spawn wrapper, a PATH line) has to create it first, or the append lands
# nowhere. Mirrors the .sh's .zprofile/.zshrc step.
Say "PowerShell profile"
if (Test-Path $PROFILE) {
  Skip "profile exists ($PROFILE)"
} else {
  New-Item -ItemType File -Path $PROFILE -Force | Out-Null
  Ok "created $PROFILE"
}

# -- 1. winget ----------------------------------------------------------------
Say "Package manager (winget)"
$winget = Have 'winget'
if ($winget) {
  Ok "winget is available"
} else {
  # Not a dead end since install-tool.ps1: every tool below has other ways in, tried in order.
  Skip "winget not found; each tool below is installed another way (Scoop, Chocolatey, or the official download for your user only)"
}

# Install one winget package, but only if the command it provides is missing.
# Idempotent by CAPABILITY, not by package list: an operator who already has
# node from nodejs.org must not have a second copy installed over the top.
# The other ways in, for when winget is missing or its install does not take: install-tool.ps1
# tries Scoop, Chocolatey and the official checksum-verified download into the user's own folder.
# winget-or-nothing is what left a real first install finishing gh by hand from CMD.
function Install-Any {
  param([string]$Tool)
  $it = Join-Path $PSScriptRoot 'install-tool.ps1'
  if (-not (Test-Path $it)) { Warn "$Tool - the fallback installer is missing from this build"; return }
  # Our own signed script (#265): RemoteSigned, never Bypass. Third-party installers below keep Bypass: they are not ours to sign.
  & powershell -NoProfile -ExecutionPolicy RemoteSigned -File $it -Tool $Tool | Out-Host
  $env:Path = [Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')
}

function Ensure {
  param([string]$Cmd, [string]$Id, [string]$Label)
  if (Have $Cmd) { Skip "$Label already installed"; return }
  if ($winget) {
    Write-Host "  installing $Label..."
    winget install --id $Id -e --source winget --accept-package-agreements --accept-source-agreements --silent | Out-Null
    # winget puts new shims on the MACHINE/USER path, which this process cannot
    # see; re-read the persisted environment so the next check is honest.
    $env:Path = [Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')
    if (Have $Cmd) { Ok $Label; return }
    Warn "$Label - winget did not produce a working install, trying the other ways"
  }
  Install-Any $Label
  if (Have $Cmd) { Ok $Label } else { Warn "$Label install did not take - continuing, the doctor will flag it" }
}

# -- 2. The toolchain ---------------------------------------------------------
# Same list as the .sh: node, git, gh, python, uv.
Say "Toolchain (node, git, gh, python, uv)"
Ensure -Cmd 'node'    -Id 'OpenJS.NodeJS.LTS' -Label 'node'
Ensure -Cmd 'git'     -Id 'Git.Git'           -Label 'git'
Ensure -Cmd 'gh'      -Id 'GitHub.cli'        -Label 'gh'
Ensure -Cmd 'python'  -Id 'Python.Python.3.12' -Label 'python'
Ensure -Cmd 'uv'      -Id 'astral-sh.uv'      -Label 'uv'

# -- 3. Obsidian --------------------------------------------------------------
# Required on every path: it is how you read the vault, and it is what the
# bundled Obsidian MCP talks to. It is a GUI app, so presence is a file check.
#
# ASK WINGET, THE WAY THE .sh ASKS BREW.
# Reported 2026-08-15 on the first clean Windows machine: Obsidian "did not land" and was
# installed by hand. The script's own logic was already right - it re-checks after installing
# and prints the manual URL - but the check itself tested TWO hardcoded paths and nothing else,
# so an install that succeeded into a third location is indistinguishable from one that failed.
# The macOS branch never had this hole because it falls back to `brew list --cask obsidian`:
# the package manager's own answer, which cannot be wrong about its own install. Windows had no
# equivalent, so winget is now asked the same question.
#
# Added `Programs\Obsidian` because that is where an electron-builder NSIS per-user install
# lands by default, and the two paths here did not cover it. Which of the three Gabo's machine
# actually used is still unconfirmed - hence asking winget rather than adding a third guess and
# calling it settled.
#
# Factored into one function on purpose: the path list was duplicated above and below the
# install, so adding a location to one copy would silently miss the other.
Say "Obsidian"
function Find-Obsidian {
  $paths = @(
    (Join-Path $env:LOCALAPPDATA 'Obsidian\Obsidian.exe'),
    (Join-Path $env:LOCALAPPDATA 'Programs\Obsidian\Obsidian.exe'),
    (Join-Path $env:ProgramFiles 'Obsidian\Obsidian.exe')
  ) | Where-Object { Test-Path $_ } | Select-Object -First 1
  if ($paths) { return $paths }
  # No file found. Winget knows what it installed even when we cannot guess where.
  if ($winget) {
    $listed = winget list --id Obsidian.Obsidian -e --source winget 2>$null | Out-String
    if ($listed -match 'Obsidian') { return 'winget' }
  }
  return $null
}
$obsidian = Find-Obsidian
if ($obsidian) {
  if ($obsidian -eq 'winget') { Ok "already installed (winget)" } else { Ok "already installed ($obsidian)" }
} elseif ($winget) {
  Write-Host "  installing..."
  winget install --id Obsidian.Obsidian -e --source winget --accept-package-agreements --accept-source-agreements --silent | Out-Null
  $obsidian = Find-Obsidian
  if ($obsidian) { Ok "installed" } else {
    Install-Any 'obsidian'
    if (Find-Obsidian) { Ok "installed" } else { Warn "install failed - get it from https://obsidian.md" }
  }
} else {
  Install-Any 'obsidian'
  if (Find-Obsidian) { Ok "installed" } else { Warn "not installed - get it from https://obsidian.md" }
}

# -- 4. Claude Code -----------------------------------------------------------
# Four states, cheapest first, each leaving the machine in a state the next can
# build on - the same ladder as the .sh. State 2 is not hypothetical: it is
# where you land when the official installer succeeds and leaves PATH alone.
Say "Claude Code"

function Claude-PathFix {
  # DRIVEN BY WHETHER IT WORKS, NOT BY WHETHER THE TEXT IS THERE - the same
  # correction the .sh carries. And "works" means a NEW terminal, which on
  # Windows is the persisted (User) environment block, not this process's copy.
  $dirs = @("$HOME\.local\bin", "$env:APPDATA\npm", "$HOME\.claude\local")
  $dir = $dirs | Where-Object {
    (Test-Path (Join-Path $_ 'claude.exe')) -or (Test-Path (Join-Path $_ 'claude.cmd')) -or (Test-Path (Join-Path $_ 'claude'))
  } | Select-Object -First 1
  if (-not $dir) { Warn "claude is not in any known location - nothing to add to PATH"; return }
  $u = [Environment]::GetEnvironmentVariable('Path','User'); if (-not $u) { $u = '' }
  if (($u -split ';') -contains $dir) {
    Skip "$dir is already on your PATH"
  } else {
    [Environment]::SetEnvironmentVariable('Path', (($u.TrimEnd(';') + ';' + $dir).Trim(';')), 'User')
    Ok "added $dir to your PATH"
  }
  $env:Path = "$env:Path;$dir"
  if (Have 'claude') { Ok "a new terminal can now run claude" }
  else { Warn "a new terminal still cannot run claude - the app's Setup will show this and offer the fix" }
}

# -- Remote installers: saved, then run as a file (#216) ------------------------
# Never "download | Invoke-Expression": antivirus engines (AVG, Avast) read that as a dropper, and
# what ran cannot be looked at afterwards. Neither claude.ai/install.ps1 nor astral.sh/uv/install.ps1
# carries an Authenticode signature (measured), so there is no signature to check; TLS to the
# vendor stays the trust root, so the download must end on https after redirects. Claude's installer
# verifies its binary's SHA-256 itself. The installers call `exit`, so each runs in a child
# PowerShell: an exit ends it, never this script, and a non-zero exit is a failure the caller sees.
# Never elevated: the saved file sits in a folder this user can write, so another process of the
# same user could swap it before an administrator runs it (both install per-user anyway).
# A download runs in a job and is stopped only when NOTHING has arrived for 3 minutes (#257, from the review). An
# honest slow link keeps going however long it takes and says so every minute; a download held by security software
# stops, and the cause is named. It is written to <file>.part and moved into place only when complete, so a partial
# file left by a stopped job is never taken for a finished one.
function Wait-Download {
  param($Job, [string]$Part, [string]$Name, [int]$QuietSec = 180)
  Write-Host ("  downloading " + $Name + " (it can take a few minutes; a line every minute says how much has arrived)...")
  $last = -1; $quietSince = Get-Date; $said = Get-Date
  while (-not (Wait-Job $Job -Timeout 5)) {
    $size = 0
    try { $size = (Get-Item -LiteralPath $Part -ErrorAction Stop).Length } catch { $size = 0 }
    if ($size -ne $last) { $last = $size; $quietSince = Get-Date }
    elseif (((Get-Date) - $quietSince).TotalSeconds -ge $QuietSec) { Stop-Download $Job $Part; return ('nothing arrived for ' + [math]::Round($QuietSec / 60, 1) + ' minutes') }
    if (((Get-Date) - $said).TotalSeconds -ge 60) { $said = Get-Date; Write-Host ("  still downloading " + $Name + ": " + [math]::Round($size / 1MB, 1) + " MB so far") }
  }
  return $null
}

# Ending a stalled download (measured on the Windows CI leg): Stop-Job waits for the job's pipeline to stop, and a
# download blocked in a socket read never does, so setup hung. The job wrote its own process id first; that process is
# ended instead. Only a job that never got that far is stopped the ordinary way.
function Stop-Download {
  param($Job, [string]$Part)
  $jobPid = 0
  try { $jobPid = [int](Get-Content -LiteralPath ($Part + '.pid') -ErrorAction Stop | Select-Object -First 1) } catch { $jobPid = 0 }
  # The .pid file is the user's to write, and setup can run elevated, so the pid is ended only if it is what a job is:
  # a PowerShell whose parent is this setup process (from the review). Anything else is stopped the ordinary way.
  if ($jobPid -gt 0) {
    $proc = $null
    try { $proc = Get-CimInstance Win32_Process -Filter "ProcessId = $jobPid" -ErrorAction Stop } catch { $proc = $null }
    if ($proc -and $proc.ParentProcessId -eq $PID -and $proc.Name -match '^(powershell|pwsh)\.exe$') {
      Stop-Process -Id $jobPid -Force -ErrorAction SilentlyContinue
      return
    }
  }
  Stop-Job $Job
}

function Remove-Partial {
  param([string]$Part)
  Remove-Item -LiteralPath ($Part + '.pid') -Force -ErrorAction SilentlyContinue
  for ($i = 0; $i -lt 10; $i++) {
    if (-not (Test-Path -LiteralPath $Part)) { return }
    try { Remove-Item -LiteralPath $Part -Force -ErrorAction Stop; return } catch { Start-Sleep -Milliseconds 500 }   # the stopped job may still hold it
  }
}

function Invoke-Installer {
  param([string]$Url, [string]$Name)
  $admin = $false
  try { $admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) } catch { $admin = $false }
  if ($admin) { throw "not run from an administrator terminal: open a normal terminal and run setup again ($Name installs for your user only)" }
  if ($Url -notmatch '^https://') { throw "refusing a non-https installer URL: $Url" }
  $dir = Join-Path $HOME '.aios\run\setup-installers'
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  $file = Join-Path $dir $Name
  # A real deadline, and a cause named (#257): security software (McAfee, AVG/Avast) can hold a download
  # with no message at all. So the download runs in a job, watched by Wait-Download: stopped and named
  # when nothing has arrived for 3 minutes, never while it is still arriving.
  $part = "$file.part"
  Remove-Partial $part
  $job = Start-Job -ScriptBlock {
    param($u, $o)
    try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch { }   # a job is a new powershell.exe: it does not inherit line 47's TLS 1.2
    Set-Content -LiteralPath ($o + '.pid') -Value $PID -Encoding ASCII   # its own process, so a stalled download can be ended (Stop-Download)
    $ProgressPreference = 'SilentlyContinue'
    $r = Invoke-WebRequest -Uri $u -OutFile $o -UseBasicParsing -PassThru -ErrorAction Stop
    $f = $null
    try { $f = $r.BaseResponse.ResponseUri.AbsoluteUri } catch { $f = $null }                       # Windows PowerShell 5.1
    if (-not $f) { try { $f = $r.BaseResponse.RequestMessage.RequestUri.AbsoluteUri } catch { $f = $null } }   # PowerShell 7
    $f
  } -ArgumentList $Url, $part
  $why = Wait-Download $job $part $Name
  $final = $null
  if (-not $why) { try { $final = Receive-Job $job -ErrorAction Stop | Select-Object -Last 1 } catch { $why = $_.Exception.Message } }
  Remove-Job $job -Force -ErrorAction SilentlyContinue
  if ($why) {
    Remove-Partial $part
    throw ("the download of $Name from " + ([uri]$Url).Host + " did not finish (" + $why + "). Security software such as McAfee or AVG/Avast may be holding it: look in its quarantine or history, allow the file, then run setup again.")
  }
  Move-Item -LiteralPath $part -Destination $file -Force
  Remove-Partial $part   # its .pid
  if (-not $final -or $final -notmatch '^https://') { Remove-Item $file -Force -ErrorAction SilentlyContinue; throw "the download from $Url did not end on https ($final)" }
  $first = Get-Content -Path $file -TotalCount 1 -ErrorAction Stop
  if ($first -match '^\s*<') { Remove-Item $file -Force; throw "the download from $Url is not a PowerShell script" }
  try {
    powershell -NoProfile -ExecutionPolicy Bypass -File $file | Out-Host
    if ($LASTEXITCODE -ne 0) { throw "the installer from $Url exited with $LASTEXITCODE" }
  } finally { Remove-Item $file -Force -ErrorAction SilentlyContinue }
}

$onDisk = @("$HOME\.local\bin\claude.exe", "$HOME\.local\bin\claude.cmd", "$env:APPDATA\npm\claude.cmd", "$HOME\.claude\local\claude.exe") |
  Where-Object { Test-Path $_ } | Select-Object -First 1

if (Have 'claude') {
  Ok ("already installed (" + ((claude --version 2>$null | Select-Object -First 1)) + ")")
} elseif ($onDisk) {
  # 2. installed already, just unreachable - no download needed, only PATH
  Warn "installed but not on your PATH - fixing that instead of reinstalling"
  Claude-PathFix
} else {
  # 3. the official Windows installer, preferred: it needs neither node nor npm.
  Write-Host "  installing via the official installer..."
  try {
    Invoke-Installer -Url 'https://claude.ai/install.ps1' -Name 'claude-install.ps1'
  } catch {
    Warn ("the official installer failed: " + $_.Exception.Message + " - falling back to npm")
    if (Have 'npm') {
      $elevated = $false
      try { $elevated = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) } catch { $elevated = $false }
      # Refused, as Invoke-Installer refuses (from the review): npm install -g from an administrator terminal would run elevated.
      if ($elevated) { Warn "not installing Claude Code from this administrator terminal: npm install -g would run elevated. Close this terminal, open a normal one and run setup again." }
      else { npm install -g @anthropic-ai/claude-code | Out-Null }
    }
    else { Warn "npm is not available either - install Claude Code from https://claude.ai/download" }
  }
  Claude-PathFix
}

# -- Prove it, the way the app will -------------------------------------------
# The persisted environment, which is what a NEW terminal (and every pane this
# app opens) will read. Anything that passes here is real.
Say "Checking the way the AIOS App will"
$env:Path = [Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')
$fail = $false
foreach ($tool in @('git','node','npm','gh','python','uv','claude')) {
  if (Have $tool) { Ok $tool } else { Warn "$tool NOT found by a new terminal"; $fail = $true }
}
# the same lookup the install step used - this copy had drifted to two of its three paths
$obsidian = Find-Obsidian
if ($obsidian) { Ok "Obsidian" } else { Warn "Obsidian not installed"; $fail = $true }

$bar = '=' * 58
Write-Host ""
if (-not $fail) {
  Write-Host $bar -ForegroundColor Green
  Write-Host ""
  Write-Host "   Phase 1 complete - everything Phase 1 owns is in place." -ForegroundColor Green
  Write-Host ""
  Write-Host "   Next, in the AIOS App:" -ForegroundColor Green
  Write-Host "     1. Sign in to Claude          (AIOS > Sign In to Claude)" -ForegroundColor Green
  Write-Host "     2. Set up my AIOS             - this hands over to a Claude session," -ForegroundColor Green
  Write-Host "        which clones the framework and walks you through the rest." -ForegroundColor Green
  Write-Host $bar -ForegroundColor Green
} else {
  Write-Host $bar -ForegroundColor Yellow
  Write-Host ""
  Write-Host "   Phase 1 finished with gaps - some tools are still missing above." -ForegroundColor Yellow
  Write-Host ""
  Write-Host "   Open a NEW terminal window and run this again: PATH changes only" -ForegroundColor Yellow
  Write-Host "   reach shells started after them." -ForegroundColor Yellow
  Write-Host $bar -ForegroundColor Yellow
}
Write-Host ""
