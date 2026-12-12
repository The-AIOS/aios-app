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

# SIG # Begin signature block
# MIIq6gYJKoZIhvcNAQcCoIIq2zCCKtcCAQExDzANBglghkgBZQMEAgEFADB5Bgor
# BgEEAYI3AgEEoGswaTA0BgorBgEEAYI3AgEeMCYCAwEAAAQQH8w7YFlLCE63JNLG
# KX7zUQIBAAIBAAIBAAIBAAIBADAxMA0GCWCGSAFlAwQCAQUABCBUMuMQ1QfTyF5V
# 3wD27+d5wbCGeWJdeT1DmUWxYvkBraCCEsMwggXdMIIDxaADAgECAgh7LJvTFoAy
# mTANBgkqhkiG9w0BAQsFADB8MQswCQYDVQQGEwJVUzEOMAwGA1UECAwFVGV4YXMx
# EDAOBgNVBAcMB0hvdXN0b24xGDAWBgNVBAoMD1NTTCBDb3Jwb3JhdGlvbjExMC8G
# A1UEAwwoU1NMLmNvbSBSb290IENlcnRpZmljYXRpb24gQXV0aG9yaXR5IFJTQTAe
# Fw0xNjAyMTIxNzM5MzlaFw00MTAyMTIxNzM5MzlaMHwxCzAJBgNVBAYTAlVTMQ4w
# DAYDVQQIDAVUZXhhczEQMA4GA1UEBwwHSG91c3RvbjEYMBYGA1UECgwPU1NMIENv
# cnBvcmF0aW9uMTEwLwYDVQQDDChTU0wuY29tIFJvb3QgQ2VydGlmaWNhdGlvbiBB
# dXRob3JpdHkgUlNBMIICIjANBgkqhkiG9w0BAQEFAAOCAg8AMIICCgKCAgEA+Q/d
# oyt9y9Aq/uxnhabnLhu6d+Hj9a+k7PpKXZHEV0drGHdrdvL9k+Q9D8IWngtmw1aU
# nheDhc5W7/IW/QBi9SIJVOhlF05BueBPRpeqG8i4bmJeabFf2yoCfvxsyvNB2O3Q
# 6Pw/YUjtsAMUHRAOSxngu07shmX/NvNeZwILnYZVYf16OO3+4hkAt2+hUGJ1dDyg
# +sglkrRueiLH+B6h47LdkTGrKx0E/6VKBDfphaQzK/3i1lU0fBmkSmjHsqjTt8qh
# k4jrwZe8jPkd2SKEJHTHBD1qqSmTzOu4W+H+XyWqNFjIwSNUnRuYEcM4nH49hmyl
# D0CGfAL0XAJPKMuucZ8POsgz/hElNer8usVgPdl8GNWyqdN1eANyIso6wx/vLOUu
# qfqeLLZRRv2vA9bqYGjqhRY2a4XpHsCz3cQk3IAqgUFtlD7I4MmBQQCeXr9/xQiY
# ohgsQkCz+W84J0tOgPQ9gUfgiHzqHM61dVxRLhwrfxpyKOcAtdF0xtfkn60Hk7ZT
# NTX8N+TD9l0WviFz3pIK+KBjaryWkmo++LxlVZve9Q2JJgT8JRqmJWnLwm3KfOJZ
# X5es6+8uyLzXG1k8K8zyGciTaydjGc/86Sb4ynGbf5P+NGeETpnr/LN4CTNwumam
# du0bc+sapQ3EIhMglFYKTixsTrH9z5wJuqIz7YcCAwEAAaNjMGEwHQYDVR0OBBYE
# FN0ECQei9Xp9UlMSkpXuOIAlDaZZMA8GA1UdEwEB/wQFMAMBAf8wHwYDVR0jBBgw
# FoAU3QQJB6L1en1SUxKSle44gCUNplkwDgYDVR0PAQH/BAQDAgGGMA0GCSqGSIb3
# DQEBCwUAA4ICAQAgGBGUKfsmnRweHnBh8ZVyk3EkrWiTWI4yrxuzcAP8JSt0hZA9
# eGr0uYullzu1GJG7Hqf5QFuR+VWZrx4R0Fwdp2bjsZQHDDI5puobsHnYHZxwROOK
# 3cT5lR+KOEM/AYWlR6c9RrK85SJo93uc2Cw+CiHILTOsv8WBmTF0wXVxxb6x8CNF
# 9J1r/BljnaO8BMYYCyW7U4kPs4BQ3kXuRH+rlHhkmNP2KN2H2HBldPsOuRPrpw9h
# qTKWzN677WNMGLupQPegVG4giHF1GOp6tDRy4CMnd1y2kOqGJUCr7zMPy5+CvqIg
# +/a1LRrmwoWxdA/7yGUCpFIBR91JIsG/2OtrrH7e7GMzFbcjCI/GD41BWt2OxbmP
# 5UU/eNu60htAsf5xTT/ggaK6XrTsFeCT3QgffuFVmQsh3pOeCvvmo0m9NjD+53ey
# oHWXtS2BiBdlIPfakACfyVLMMso1fPU9D9gr1/UmbMkGNJYW6nBZGjJ5eQu2iH8P
# Ukg9v2zYokQu0U63cljTiROV/kSr+NeLG26cvCygW9VqAK9fN+HV+hALmJyG5yaP
# zvDsbopXC4DjTrLAoGNhkLpVaDd0araS25+hhiK2ZScO7LafQmDkZ8K12kELxNOL
# YRu8+h+RK9dEB166KazZxenvU0ha64DxKFghzbAGVfsnP1OQcKkEHlcnuTCCBmgw
# ggRQoAMCAQICEEjczHKVJQqEEG78iiOiwi4wDQYJKoZIhvcNAQELBQAweDELMAkG
# A1UEBhMCVVMxDjAMBgNVBAgMBVRleGFzMRAwDgYDVQQHDAdIb3VzdG9uMREwDwYD
# VQQKDAhTU0wgQ29ycDE0MDIGA1UEAwwrU1NMLmNvbSBDb2RlIFNpZ25pbmcgSW50
# ZXJtZWRpYXRlIENBIFJTQSBSMTAeFw0yNjExMDUxNTA3NTJaFw0yNzExMDUxNTA3
# NTJaME8xCzAJBgNVBAYTAktZMRQwEgYDVQQHDAtHZW9yZ2UgVG93bjEUMBIGA1UE
# CgwLUHVsc2FyIExhYnMxFDASBgNVBAMMC1B1bHNhciBMYWJzMIIBojANBgkqhkiG
# 9w0BAQEFAAOCAY8AMIIBigKCAYEAkdfkrfQg0NX3+hRShAKFpJSlhNQyOIZpNXND
# T6mR11GA6WEFHhnX2gIzmpRtYqT7TH10LWDnB60qJDRW7sqw9FpNWmkiJeVAI4+v
# aSkQJbpaZE5vWbDNouZ7v2nHnckU22bLmCpWBWxVMmAE1VsVxUsC/ENsEXdI3Gcw
# SgD6JbNuQ4hbQb24KArB2C/Ga16opqb9poA9BFhsPA3N4O8/vugV57xPukbegP2y
# qjfeMAtRDTlIvlI7YWLgZjTqSzGrwdrBYiV8VWB/ZsMrwUWTFOC3Q2IBaKEdm3qt
# XQRd8QUI192daFyypkUENRk8UBGgSKg8OwBvju2UybdPStSGbhirrWOL2jMn9JkO
# Cbe5k0BSiaWW4ozwAe/sSLiWBCMKYE0jgqAuQnN/hAXHtqdszA8QW3If/TQaKDzw
# JxQWEtoWtcAawmWjTAPAmkKsuebH0uq+IMqenUYu3fbe4rwZk8KiKRvmLvC5D3IS
# K3/Lsyfu+3kYeIvl6wYfvK4tCyL/AgMBAAGjggGVMIIBkTAMBgNVHRMBAf8EAjAA
# MB8GA1UdIwQYMBaAFFTC/hCVAJPNavXnwNfZsku4jwzjMHoGCCsGAQUFBwEBBG4w
# bDBIBggrBgEFBQcwAoY8aHR0cDovL2NlcnQuc3NsLmNvbS9TU0xjb20tU3ViQ0Et
# Q29kZVNpZ25pbmctUlNBLTQwOTYtUjEuY2VyMCAGCCsGAQUFBzABhhRodHRwOi8v
# b2NzcHMuc3NsLmNvbTBRBgNVHSAESjBIMAgGBmeBDAEEATA8BgwrBgEEAYKpMAED
# AwEwLDAqBggrBgEFBQcCARYeaHR0cHM6Ly93d3cuc3NsLmNvbS9yZXBvc2l0b3J5
# MBMGA1UdJQQMMAoGCCsGAQUFBwMDME0GA1UdHwRGMEQwQqBAoD6GPGh0dHA6Ly9j
# cmxzLnNzbC5jb20vU1NMY29tLVN1YkNBLUNvZGVTaWduaW5nLVJTQS00MDk2LVIx
# LmNybDAdBgNVHQ4EFgQUwsA/Yvj1SURRoRiGS3ZhLg+eRmkwDgYDVR0PAQH/BAQD
# AgeAMA0GCSqGSIb3DQEBCwUAA4ICAQAY3oLha23Zqk31C1Q+Ev5eZS/AhUU0LAV+
# gtZ7QJ+uZp9qWc/KzjENYjhY/TR4CdLEQlM8jmnITGTeRGQLimnJvz4xkwQ4UASi
# OhQ6/xmD/dcn+AsOqvtzQOFZjqoYQWM54/QK0MTk4kZQzN2EZHJYbhPiLj+0/R1n
# ExqmRXEeJLN+2pdd1VfLeX2+6yqey4v9CRJb2JKgl0t61MY4WpiU3SdCGqT3QlM+
# X9ATE+H2SAUbAQScTnpmxAaYxskiuDnC9jJNG5injwgKCoh0LLz7C36rfVMTegsW
# lvJJNDqWUElgG8mJLYlDyXr3iRsx2euy0xXH5A6gx0/KMNrWZq1L/9gf6Py98Cg4
# cijPE2NvBEaBBuH8B6wQoD/qzx64b+faXt7BCWMGL+E7iPu+SXNVVrt+5CCUfiAn
# BKeZ+/qIQX+ZFAGvxSgRSZtssKnTMa9uVIakjmVMnj+cNVwzE2gVCvnTilXcR0KT
# kqYaLy3l1GzwlbtntdraYcgvxwnATiqz1tXdNE4IcLEOt54Uhc1lInCH4QqAOV9+
# bwque5GaYZWVQMb4zTwF8L9sJNWL6CMcepLoLSZ2WHUC/uBYY1S0oUXmBdDb6nsE
# rH71YtqrXzlQ8S1HtuidlF7J1sUCLVw5mAA6bWvfCqh/+06kaFNYGvwUwUin+VmC
# SuIA1Hm1mzCCBnIwggRaoAMCAQICCGQzUdPHOJ8IMA0GCSqGSIb3DQEBCwUAMHwx
# CzAJBgNVBAYTAlVTMQ4wDAYDVQQIDAVUZXhhczEQMA4GA1UEBwwHSG91c3RvbjEY
# MBYGA1UECgwPU1NMIENvcnBvcmF0aW9uMTEwLwYDVQQDDChTU0wuY29tIFJvb3Qg
# Q2VydGlmaWNhdGlvbiBBdXRob3JpdHkgUlNBMB4XDTE2MDYyNDIwNDQzMFoXDTMx
# MDYyNDIwNDQzMFoweDELMAkGA1UEBhMCVVMxDjAMBgNVBAgMBVRleGFzMRAwDgYD
# VQQHDAdIb3VzdG9uMREwDwYDVQQKDAhTU0wgQ29ycDE0MDIGA1UEAwwrU1NMLmNv
# bSBDb2RlIFNpZ25pbmcgSW50ZXJtZWRpYXRlIENBIFJTQSBSMTCCAiIwDQYJKoZI
# hvcNAQEBBQADggIPADCCAgoCggIBAJ+DE3OqsMZtIcvbi3qHdNBx3I6Xcprku4g0
# tN2AA8YvRaR0mr8eD1Dqnm1485/6USapPZ3RspRXPvs5iRuRK1bvZ8vmC+MOOYzG
# NfSMPd0l6QGsF0J9WBZA3PnVKEQdlWQwYTpk8pfXc0x9eyMCbfN161U9b6otxK++
# dKxd/mq2/OpceekPQ5y1UgUP7z6xsY/QSa2m40IZVD/zLw6hy3z+E/kjOdolHLg+
# AEo6bzIwN2Qex651B9hV0hjJDoq8o1zwfAqnhYHCDq+PmVzTYCW8g1ppHCUTzXL1
# 65yAm9wsZ8TdyQmY1XPrxCGj5TKOPi9SmMZgN2SMsm9KVHIYzCeH+s11omMhTLU9
# ZP0rpptVryZMYLS5XP6rQ72t0BNmUB8L0omm/9eABvHDEQIzM2EX91Yfji87aOcV
# 8XdWSimeA9rCKyZhMlugVuVJKY02p/XHUqJWAyAvOHiAvfYGrkE0y5RFvZvHiRgf
# C7r/qa5qQJkT3e9Q3wG68gTW0DHfNDheV1vIOB5W1KxIpu3/+bjBO+3CJL5EYKd3
# zdU9mFm0Q+qqYH3NwuUv8ev11CDVlzRuXQRrBRHS05KMCSdE7U81MUZ+dBkFYuyJ
# 4+ojcJjk0S/UihMYRpNl5Vhz00w9J3oiP8P4o1W3+eaHguxFHsVuOnyxTrmraPeb
# Y9WRQbypAgMBAAGjgfswgfgwDwYDVR0TAQH/BAUwAwEB/zAfBgNVHSMEGDAWgBTd
# BAkHovV6fVJTEpKV7jiAJQ2mWTAwBggrBgEFBQcBAQQkMCIwIAYIKwYBBQUHMAGG
# FGh0dHA6Ly9vY3Nwcy5zc2wuY29tMBEGA1UdIAQKMAgwBgYEVR0gADATBgNVHSUE
# DDAKBggrBgEFBQcDAzA7BgNVHR8ENDAyMDCgLqAshipodHRwOi8vY3Jscy5zc2wu
# Y29tL3NzbC5jb20tcnNhLVJvb3RDQS5jcmwwHQYDVR0OBBYEFFTC/hCVAJPNavXn
# wNfZsku4jwzjMA4GA1UdDwEB/wQEAwIBhjANBgkqhkiG9w0BAQsFAAOCAgEA9Q8m
# h3CvmaLK9dbJ8I1mPTmC04gj2IK/j1SEJ7bTgwfXnieJTYSOVNEg7mBD21dCPMew
# lfa+zOqjPY5PBsYrWYZ/63MbyuVAJuA9b8z2vXHGzX0OIEA51gXSr5QIv3/CUbcr
# tXuDIfBj2uWc4WkudR1Oy2Ee9aUz3wKdFdntaZNXukZFLoC8Zb7nEj7eR/+QnBCt
# 9laypNT61vwuvJchs3aD0pH6BlDRsYAogP7brQ9n7fh93NlwW3q6aLWzSmYXj+fw
# 51fdaf68XuHVjJ8Tu5WaFft5K4XVbT5nR24bB1z7VEUPFhEuEcOwvLVuHDNXlB7+
# QjRGjjFQTtszV5X6OOTmEturWC5Ft9kiyvRaR0ksKOhPjEI8ZGjp5kOsGZGpxxOC
# X/xxCje3nVB7PF33olKCNeS159MKb2v+jfmk19UdS+d9Ygj42desmUnbtYRBFC72
# LmCXU0ua/vGIenS6nnXp4NqnycwsO3tMCnjPlPc2YLaDPIpUy04NaCqUEXUmFOog
# N8zreRd2VXhxbeJJODM32+RsWccjYua8zi5US/1eAyrI3R5LcUTQdT4xYmWLKabt
# JOF6HYQ0f6QXfLSsfT81WMvDvxrdn1RWbUXlU/OIiisxo8o+UNEANOwnCMNnxlzo
# aL/PLhZluDxm/zuylauajZ3MlPDteFB/7GRHo50xghd9MIIXeQIBATCBjDB4MQsw
# CQYDVQQGEwJVUzEOMAwGA1UECAwFVGV4YXMxEDAOBgNVBAcMB0hvdXN0b24xETAP
# BgNVBAoMCFNTTCBDb3JwMTQwMgYDVQQDDCtTU0wuY29tIENvZGUgU2lnbmluZyBJ
# bnRlcm1lZGlhdGUgQ0EgUlNBIFIxAhBI3MxylSUKhBBu/IojosIuMA0GCWCGSAFl
# AwQCAQUAoHwwEAYKKwYBBAGCNwIBDDECMAAwGQYJKoZIhvcNAQkDMQwGCisGAQQB
# gjcCAQQwHAYKKwYBBAGCNwIBCzEOMAwGCisGAQQBgjcCARUwLwYJKoZIhvcNAQkE
# MSIEIMM17Me3MsPsiBR+yvBiQ0uiS0AkGO0t/jU9HPlljpJcMA0GCSqGSIb3DQEB
# CwUABIIBgCghAOrjp7qUB/UsECVFpENiKUHkZvXQfVxYCC3OEkaDA7Q9Pcl9rBWw
# 27736d273qdJ0dBROSMf1Eph1oNUKBxYcHUeftZljv672VSsnSHL6mpDKNfKUXAY
# AkVZQEz4IpNTPjq7Wvz6MNVkSWUV9JxVxq//RhkufLcVOhjHidEof+2/VGOadcz7
# dCHGzxfPgo4yqnuBszH9Hhw7QwO4UTXFX+8hiAvJLBoib+xrC1QQnj3s4wguInRS
# 6FaaT+z81I1/gVwfZ/QjsPeYOLWocQ0pMwQ57GAAyukJ9tYeMApYY5Z110H/88UE
# CgIdrs3tCFuJ0fp7fbSBIwLBSWmi9mHhFfIi85nPMlgt72hmUFMqEAAVqXmeClRN
# gXIfxMuZ2l0Nw2Qbm0u7/dpf42CQsTj6ECGy8pwwKOWxQit8DBFhgkKEY8EHgre6
# HolBXgiqbGKdI7r7VXCPdIvUDzWUBStwLgA0csRdrSaiy00P+Z/02QGaXoU1XPM5
# /3ztMKcGlaGCFMMwghS/BgorBgEEAYI3AwMBMYIUrzCCFKsGCSqGSIb3DQEHAqCC
# FJwwghSYAgEDMQ0wCwYJYIZIAWUDBAIBMH8GCyqGSIb3DQEJEAEEoHAEbjBsAgEB
# BgwrBgEEAYKpMAEDBgEwMTANBglghkgBZQMEAgEFAAQgqXNibdqd3OgX2o+oeT6T
# pl7fhbsiWjCPJCi9AMyRprUCCDvnlIRmx8olGA8yMDI2MTIwODA5NDUyMVowAwIB
# AQIGAaJVCxwLoIIRpzCCBPMwggLboAMCAQICEFRD+De9Wu4YAYRyuFzajuMwDQYJ
# KoZIhvcNAQELBQAwcjELMAkGA1UEBhMCVVMxDjAMBgNVBAgMBVRleGFzMRAwDgYD
# VQQHDAdIb3VzdG9uMREwDwYDVQQKDAhTU0wgQ29ycDEuMCwGA1UEAwwlU1NMLmNv
# bSBUaW1lc3RhbXBpbmcgSXNzdWluZyBSU0EgQ0EgMjAeFw0yNjA2MTIxNzIyNDZa
# Fw0zNjA2MDkxNzIyNDVaMG4xCzAJBgNVBAYTAlVTMQ4wDAYDVQQIDAVUZXhhczEQ
# MA4GA1UEBwwHSG91c3RvbjERMA8GA1UECgwIU1NMIENvcnAxKjAoBgNVBAMMIVNT
# TC5jb20gVGltZXN0YW1waW5nIFVuaXQgMjAyNiBFMTBZMBMGByqGSM49AgEGCCqG
# SM49AwEHA0IABOgli7hmEy5IkjjzCzbJDgbYV7CIUUgOOn3jkML0i3A2jYer8VMw
# ShMdSnRQURbOzh65x/ytFQOjGw0CBaVIND2jggFSMIIBTjAfBgNVHSMEGDAWgBRw
# mmXBQ4Cj/OmxZIlu8TCcCSHJfDBNBggrBgEFBQcBAQRBMD8wPQYIKwYBBQUHMAKG
# MWh0dHA6Ly9jZXJ0LnNzbC5jb20vU1NMLmNvbS10aW1lU3RhbXBpbmctSS1SMi5j
# ZXIwUQYDVR0gBEowSDA8BgwrBgEEAYKpMAEDBgEwLDAqBggrBgEFBQcCARYeaHR0
# cHM6Ly93d3cuc3NsLmNvbS9yZXBvc2l0b3J5MAgGBmeBDAEEAjAWBgNVHSUBAf8E
# DDAKBggrBgEFBQcDCDBCBgNVHR8EOzA5MDegNaAzhjFodHRwOi8vY3Jscy5zc2wu
# Y29tL1NTTC5jb20tdGltZVN0YW1waW5nLUktUjIuY3JsMB0GA1UdDgQWBBQnrANW
# uihquhc7gz1Af3moJOzDPDAOBgNVHQ8BAf8EBAMCB4AwDQYJKoZIhvcNAQELBQAD
# ggIBAE92bs78A57CGU1wZ/oY5rgV4Mwddn22MU/bmHumb4b6W2VinMg0IGnBE5D8
# PJOsnqp2AmMhWdOt5TDxKgIQA9pzButeGYez7R1vQ1qn7IIr8Wz2AXjfre1MYJGE
# 93saW1jHTxKgbVlchzry3CrzMYCVnyYwDcFZMFQ35Mv4+3H9vPoopjfDynO0v7vP
# y3p0UZ1dltmH53EZ5M/Qn7OZ0Q82mYLoh666dhscIJzUEh+BgYxzpdz8y7J1WxqG
# SouGRI4F7qbOJhhjiu/hgdhwJUJ/jkveOHB6pZB9IBJbdlns6AjUaRC6YfamsbgZ
# 40hKl1ln4BOshgcDtLsSjaqVlUx5gMK+krwT6H8bm1yLhJ/Yr0eAizrgMVEqyeNW
# QYP6qhtKCYxehpESm8au3MlkpBGWCYZigoNh4OX1x2oDsYsG5p+ST2db4Vgq25N7
# /3U8doL0yufnqwuR/f603JY1CO++sndq34Y35Kb8gLG7V7OA+5658PIvcKK+fn3b
# UUiQVcasy5spBX7aC9FKdkPvrciglHa4m3XJ6weBykt7PrdwI3XGwNOgwi/Bon0I
# vXy9MkQUTZQOKOgT/kq++eTGgjY1EWGQ7w8sSRwQU+3Ko2SMLIkfLPuvOtJ6BWwQ
# bXYHtiMOwjwv9UN9SNu4VaJUuwdMmqN7/F9jLVst5rGZV03BMIIF3TCCA8WgAwIB
# AgIIeyyb0xaAMpkwDQYJKoZIhvcNAQELBQAwfDELMAkGA1UEBhMCVVMxDjAMBgNV
# BAgMBVRleGFzMRAwDgYDVQQHDAdIb3VzdG9uMRgwFgYDVQQKDA9TU0wgQ29ycG9y
# YXRpb24xMTAvBgNVBAMMKFNTTC5jb20gUm9vdCBDZXJ0aWZpY2F0aW9uIEF1dGhv
# cml0eSBSU0EwHhcNMTYwMjEyMTczOTM5WhcNNDEwMjEyMTczOTM5WjB8MQswCQYD
# VQQGEwJVUzEOMAwGA1UECAwFVGV4YXMxEDAOBgNVBAcMB0hvdXN0b24xGDAWBgNV
# BAoMD1NTTCBDb3Jwb3JhdGlvbjExMC8GA1UEAwwoU1NMLmNvbSBSb290IENlcnRp
# ZmljYXRpb24gQXV0aG9yaXR5IFJTQTCCAiIwDQYJKoZIhvcNAQEBBQADggIPADCC
# AgoCggIBAPkP3aMrfcvQKv7sZ4Wm5y4bunfh4/WvpOz6Sl2RxFdHaxh3a3by/ZPk
# PQ/CFp4LZsNWlJ4Xg4XOVu/yFv0AYvUiCVToZRdOQbngT0aXqhvIuG5iXmmxX9sq
# An78bMrzQdjt0Oj8P2FI7bADFB0QDksZ4LtO7IZl/zbzXmcCC52GVWH9ejjt/uIZ
# ALdvoVBidXQ8oPrIJZK0bnoix/geoeOy3ZExqysdBP+lSgQ36YWkMyv94tZVNHwZ
# pEpox7Ko07fKoZOI68GXvIz5HdkihCR0xwQ9aqkpk8zruFvh/l8lqjRYyMEjVJ0b
# mBHDOJx+PYZspQ9AhnwC9FwCTyjLrnGfDzrIM/4RJTXq/LrFYD3ZfBjVsqnTdXgD
# ciLKOsMf7yzlLqn6niy2UUb9rwPW6mBo6oUWNmuF6R7As93EJNyAKoFBbZQ+yODJ
# gUEAnl6/f8UImKIYLEJAs/lvOCdLToD0PYFH4Ih86hzOtXVcUS4cK38acijnALXR
# dMbX5J+tB5O2UzU1/Dfkw/ZdFr4hc96SCvigY2q8lpJqPvi8ZVWb3vUNiSYE/CUa
# piVpy8JtynziWV+XrOvvLsi81xtZPCvM8hnIk2snYxnP/Okm+Mpxm3+T/jRnhE6Z
# 6/yzeAkzcLpmpnbtG3PrGqUNxCITIJRWCk4sbE6x/c+cCbqiM+2HAgMBAAGjYzBh
# MB0GA1UdDgQWBBTdBAkHovV6fVJTEpKV7jiAJQ2mWTAPBgNVHRMBAf8EBTADAQH/
# MB8GA1UdIwQYMBaAFN0ECQei9Xp9UlMSkpXuOIAlDaZZMA4GA1UdDwEB/wQEAwIB
# hjANBgkqhkiG9w0BAQsFAAOCAgEAIBgRlCn7Jp0cHh5wYfGVcpNxJK1ok1iOMq8b
# s3AD/CUrdIWQPXhq9LmLpZc7tRiRux6n+UBbkflVma8eEdBcHadm47GUBwwyOabq
# G7B52B2ccETjit3E+ZUfijhDPwGFpUenPUayvOUiaPd7nNgsPgohyC0zrL/FgZkx
# dMF1ccW+sfAjRfSda/wZY52jvATGGAslu1OJD7OAUN5F7kR/q5R4ZJjT9ijdh9hw
# ZXT7DrkT66cPYakylszeu+1jTBi7qUD3oFRuIIhxdRjqerQ0cuAjJ3dctpDqhiVA
# q+8zD8ufgr6iIPv2tS0a5sKFsXQP+8hlAqRSAUfdSSLBv9jra6x+3uxjMxW3IwiP
# xg+NQVrdjsW5j+VFP3jbutIbQLH+cU0/4IGiul607BXgk90IH37hVZkLId6Tngr7
# 5qNJvTYw/ud3sqB1l7UtgYgXZSD32pAAn8lSzDLKNXz1PQ/YK9f1JmzJBjSWFupw
# WRoyeXkLtoh/D1JIPb9s2KJELtFOt3JY04kTlf5Eq/jXixtunLwsoFvVagCvXzfh
# 1foQC5ichucmj87w7G6KVwuA406ywKBjYZC6VWg3dGq2ktufoYYitmUnDuy2n0Jg
# 5GfCtdpBC8TTi2EbvPofkSvXRAdeuims2cXp71NIWuuA8ShYIc2wBlX7Jz9TkHCp
# BB5XJ7kwggbLMIIEs6ADAgECAhBSnbvCuImH9YOA4LDrogY2MA0GCSqGSIb3DQEB
# CwUAMHwxCzAJBgNVBAYTAlVTMQ4wDAYDVQQIDAVUZXhhczEQMA4GA1UEBwwHSG91
# c3RvbjEYMBYGA1UECgwPU1NMIENvcnBvcmF0aW9uMTEwLwYDVQQDDChTU0wuY29t
# IFJvb3QgQ2VydGlmaWNhdGlvbiBBdXRob3JpdHkgUlNBMB4XDTI2MDYxMjE2NDIx
# NVoXDTQxMDIxMjE3MzkzOVowcjELMAkGA1UEBhMCVVMxDjAMBgNVBAgMBVRleGFz
# MRAwDgYDVQQHDAdIb3VzdG9uMREwDwYDVQQKDAhTU0wgQ29ycDEuMCwGA1UEAwwl
# U1NMLmNvbSBUaW1lc3RhbXBpbmcgSXNzdWluZyBSU0EgQ0EgMjCCAiIwDQYJKoZI
# hvcNAQEBBQADggIPADCCAgoCggIBAJ8vq+ZzTZC8MUabNgd5WlBjVPcu71oiedNd
# 8n9Il8+uW0HcGvW44/Jf0pHl6hxqn0odhaGnvvNBPJgxH/d6CMI7Mtgl9nF5isar
# RfByRmAeH+skYShA+dMJGzsrC9NiF3/vxGZ2uOI334YVc+DlP5OdsUPz5yIP7hYX
# NlpPknPwh6gK/pWFZD8+y8uUagfX9UShq/SQt+1tS4FXRwudHTSHbGt0Fz4ZbWGb
# m0d56ROAW34tI6FFuZ+TtGssHjeOUf2FS8QNGBpadTh1X1Z7Kl6vG4Z8NS3OJIye
# lzoF5TpcP2vM3ue0723bmZd3oXsE5rztAJMv56jlg0vSDz8XcXRur6awW0rh5cTQ
# DQQGx04hYJH2Zn9HWWJU/wJ2SKBcQKtByCz6JX+DoFoBE++kolkpZtl2ESF8FY6X
# qhtKZb18ESEAc0ohCY+0HkBZwrx8eIEDCDbzd/shv9a8YRG2oxr3tLUz95V+Dzzh
# 1QBNECaeGczyNWGCZIVUa4lVcVUVOBbIOAT8D+iPmC5h29bWeES8DhTS4f4CWA4D
# 5QoQqMTqIBcV4MD2Waw8hEWAdGnjnsVtDimnDeEUbvXKhdiirvwG+QC+3mAy1RlD
# 6xBMmGyDAKVSqqXm3NP4w0J4gvt65GrkQI4FXPJtYqfwkIBtQ8OGfbpVUQGPVUem
# Wtui7E21AgMBAAGjggFRMIIBTTASBgNVHRMBAf8ECDAGAQH/AgEAMB8GA1UdIwQY
# MBaAFN0ECQei9Xp9UlMSkpXuOIAlDaZZME0GCCsGAQUFBwEBBEEwPzA9BggrBgEF
# BQcwAoYxaHR0cDovL2NlcnQuc3NsLmNvbS9TU0xjb20tUm9vdENBLVJTQS00MDk2
# LVIxLmNlcjA/BgNVHSAEODA2MDQGBFUdIAAwLDAqBggrBgEFBQcCARYeaHR0cHM6
# Ly93d3cuc3NsLmNvbS9yZXBvc2l0b3J5MBMGA1UdJQQMMAoGCCsGAQUFBwMIMEIG
# A1UdHwQ7MDkwN6A1oDOGMWh0dHA6Ly9jcmxzLnNzbC5jb20vU1NMY29tLVJvb3RD
# QS1SU0EtNDA5Ni1SMS5jcmwwHQYDVR0OBBYEFHCaZcFDgKP86bFkiW7xMJwJIcl8
# MA4GA1UdDwEB/wQEAwIBhjANBgkqhkiG9w0BAQsFAAOCAgEAZRRbzTHpgOogYgWK
# OeiCkI1oVrkGmCrqOKqX9CiTREQLdYM/h7ANki98QP1fhAPEkTzT/Ur19IrPuZg7
# KaWL6SsmBqmD9+mBVtJmxdRdGbV8bpglFDv2VeZgTSg3+UOD2O0G9HlgHqVHNKzS
# a/zL5+WYl3yT8Q29sZnIPGkQ+udv56/jq5NlAT9BON4iXSOCxe1bNvUd0hkS2GTs
# TNeQyOEHm7CkZdCg5X+DpmBginO7pk8Ym5GbTdQtSloJ3/Y2nVPycJ8kmmBAYMev
# 7/hVQukhjjc4mO03LyPTFfqmMR1D5TpugGkD9nUuG41l55vOpXQm1JMbTgArpkn0
# /e9O+yTYlWuz2dSAZHf9jxNQAvILO1Pv2JNQTfV0TyIteZP7gNcRfaHnnuSho8oh
# ipKiE+1vEJIFE+c3gopxSpHCmn2THETklWKV7ZrUKhhkdoOLj2KidCtYZrOoCV6x
# 7f9+KfDPT61fKDVntGZdRKwzLV53VIN6oSS+KQN2VJaO8OZTOZpfgO4o6/9xpNr+
# EEaA3hNkoZk13R4LaqPC/309dfZmHBE8nBNjWBkV7AZdzdK8w7B0a/D9066a6oUa
# 19OIktD+3kPpQ8YEt8oRp9zs1hoQ7fRn9sdantP6nYRQFTpF8czGc+FGresbAH81
# 9Pv5vBhCluTo8Px2PpC71cM0jzsxggJWMIICUgIBATCBhjByMQswCQYDVQQGEwJV
# UzEOMAwGA1UECAwFVGV4YXMxEDAOBgNVBAcMB0hvdXN0b24xETAPBgNVBAoMCFNT
# TCBDb3JwMS4wLAYDVQQDDCVTU0wuY29tIFRpbWVzdGFtcGluZyBJc3N1aW5nIFJT
# QSBDQSAyAhBUQ/g3vVruGAGEcrhc2o7jMAsGCWCGSAFlAwQCAaCCAWAwGgYJKoZI
# hvcNAQkDMQ0GCyqGSIb3DQEJEAEEMBwGCSqGSIb3DQEJBTEPFw0yNjEyMDgwOTQ1
# MjFaMCgGCSqGSIb3DQEJNDEbMBkwCwYJYIZIAWUDBAIBoQoGCCqGSM49BAMCMC8G
# CSqGSIb3DQEJBDEiBCDbJnDcl9DSsOQY/HdNQxAhE9Pkaq8PyYec5+IhOR6JzzCB
# yAYLKoZIhvcNAQkQAi8xgbgwgbUwgbIwga8EIFdP6heq+l58aiubCMmYsXNeRQs4
# c8pE5qJMoJMOY/OwMIGKMHakdDByMQswCQYDVQQGEwJVUzEOMAwGA1UECAwFVGV4
# YXMxEDAOBgNVBAcMB0hvdXN0b24xETAPBgNVBAoMCFNTTCBDb3JwMS4wLAYDVQQD
# DCVTU0wuY29tIFRpbWVzdGFtcGluZyBJc3N1aW5nIFJTQSBDQSAyAhBUQ/g3vVru
# GAGEcrhc2o7jMAoGCCqGSM49BAMCBEcwRQIgEeeJd0zR9L2ZwYmgv0PFHIFxyvVH
# fAUoxZumUVqtfssCIQClcRWWFNVjR7yPn5bbRjx0syZDFrfvqTrPmX+BlmUfDw==
# SIG # End signature block
