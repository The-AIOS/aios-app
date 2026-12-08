# -----------------------------------------------------------------------------
# AIOS - install ONE missing tool on Windows, trying every way this PC allows.
#
#   powershell -NoProfile -ExecutionPolicy RemoteSigned -File install-tool.ps1 -Tool gh [-Then "<command>"]
#
# The Windows counterpart of install-tool.sh, for the same reason. Each tool had
# exactly one way in - winget - and a real first install still ended with gh
# installed by hand from CMD. winget can be missing (older Windows 10, LTSC,
# managed machines), broken (source errors, agreements it waits on), or it can
# SUCCEED into a PATH this terminal cannot see yet. So the tool is installed by
# trying each way in order until it RUNS:
#
#   1. winget, then Scoop, then Chocolatey (only when already present; Chocolatey
#      only in an elevated terminal, because it needs one)
#   2. the tool's official installer or download, checksum-verified, into
#      %LOCALAPPDATA%\Programs - no administrator rights needed
#   3. the download page, named plainly, when nothing above can succeed
#
# Success is decided by running the tool after re-reading PATH from the
# registry, never by an installer's exit code.
#
# -Then runs a command AFTER the tool works, in THIS process, whose PATH already
# includes what was just installed. The terminal that launched this script still
# has the old PATH; running the follow-up here removes the "open a new terminal"
# step. (The AIOS App itself keeps its launch-time PATH until it restarts - that
# is how Windows propagates environment changes, see the PATH comments in aios.ts.)
#
# Testing parameters (not for operators): -Plan lists the ladder and touches
# nothing - -Only <rung> - -Dest <dir> installs downloads under <dir> -
# -NoPersist leaves the user PATH alone - -Force ignores an existing tool -
# -Arch x64|arm64 picks the download for another machine.
# -----------------------------------------------------------------------------
param(
  [Parameter(Mandatory = $true)][ValidateSet('gh', 'git', 'node', 'uv', 'python', 'obsidian', 'claude')][string]$Tool,
  [string]$Then = '',
  [switch]$Plan,
  [string]$Only = '',
  [string]$Dest = '',
  [switch]$NoPersist,
  [switch]$Force,
  [string]$Arch = ''
)

$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'   # Invoke-WebRequest is many times slower with the progress bar on 5.1
# Windows PowerShell 5.1 on older builds still defaults to TLS 1.0, which GitHub and nodejs.org refuse.
try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch { }

function Say  { param($m) Write-Host ""; Write-Host $m -ForegroundColor White }
function Ok   { param($m) Write-Host "  [ok]   $m" -ForegroundColor Green }
function Skip { param($m) Write-Host "  [--]   $m" -ForegroundColor DarkGray }
function Warn { param($m) Write-Host "  [!]    $m" -ForegroundColor Yellow }

if (-not $Arch) {
  $a = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
  $Arch = if ($a -eq 'ARM64') { 'arm64' } else { 'x64' }
}
$Root = if ($Dest) { $Dest } else { Join-Path $env:LOCALAPPDATA 'Programs' }
New-Item -ItemType Directory -Force -Path $Root | Out-Null
$Root = (Resolve-Path $Root).Path
$Tmp = Join-Path ([IO.Path]::GetTempPath()) ("aios-install-" + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Force -Path $Tmp | Out-Null
$script:SessionPaths = @()

$Pages = @{
  gh = 'https://cli.github.com/'; git = 'https://git-scm.com/download/win'; node = 'https://nodejs.org/en/download'
  uv = 'https://docs.astral.sh/uv/getting-started/installation/'; python = 'https://www.python.org/downloads/windows/'
  obsidian = 'https://obsidian.md/download'; claude = 'https://claude.com/claude-code'
}
$Cmd = @{ gh = 'gh'; git = 'git'; node = 'node'; uv = 'uv'; python = 'python'; obsidian = ''; claude = 'claude' }

# -- is the tool REALLY here ---------------------------------------------------
# Same guard as phase1-prerequisites.ps1: %LOCALAPPDATA%\Microsoft\WindowsApps holds App Execution
# Alias stubs (python is the notorious one) that Get-Command reports as commands but that only open
# the Microsoft Store. A real tool answers --version with something version-shaped.
function Have {
  param([string]$n)
  $c = Get-Command $n -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $c) { return $false }
  $out = ''
  try { $out = (& $n --version 2>$null | Out-String) } catch { }
  return [bool]($out -match '\d+\.\d+')
}
function Find-Obsidian {
  @(
    (Join-Path $env:LOCALAPPDATA 'Obsidian\Obsidian.exe'),
    (Join-Path $env:LOCALAPPDATA 'Programs\Obsidian\Obsidian.exe'),
    (Join-Path $env:ProgramFiles 'Obsidian\Obsidian.exe')
  ) | Where-Object { Test-Path $_ } | Select-Object -First 1
}
function Have-Tool {
  if ($Tool -eq 'obsidian') { return [bool](Find-Obsidian) }
  return (Have $Cmd[$Tool])
}

# A new terminal reads PATH from the registry; this process read it once, at start. Re-read it,
# keeping anything this run added, so "did the install work?" is asked of the PATH a new terminal
# would actually have.
function Refresh-Path {
  $m = [Environment]::GetEnvironmentVariable('Path', 'Machine'); $u = [Environment]::GetEnvironmentVariable('Path', 'User')
  $env:Path = (@($script:SessionPaths) + @($u, $m) | Where-Object { $_ }) -join ';'
}
# PREPENDED, not appended: an appended python lands behind the WindowsApps stub and loses to it.
function Add-UserPath {
  param([string]$dir)
  $script:SessionPaths = @($dir) + @($script:SessionPaths)
  if (-not $NoPersist) {
    $u = [Environment]::GetEnvironmentVariable('Path', 'User'); if (-not $u) { $u = '' }
    if (-not (($u -split ';') -contains $dir)) {
      [Environment]::SetEnvironmentVariable('Path', (($dir + ';' + $u).Trim(';')), 'User')
    }
    Ok "$dir is on your PATH (now and in new terminals)"
  }
  Refresh-Path
}

function Is-Elevated {
  try { return ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) } catch { return $false }
}

# Every download has a real deadline, and one that does not finish names the file and the likely cause
# (#257): McAfee held the Node download with no message, and setup looked stuck.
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

function Fetch {
  param([string]$Url, [string]$Out)
  $part = "$Out.part"
  Remove-Partial $part
  $job = Start-Job -ScriptBlock {
    param($u, $o)
    try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch { }   # a job is a new powershell.exe: it does not inherit line 47's TLS 1.2
    Set-Content -LiteralPath ($o + '.pid') -Value $PID -Encoding ASCII   # its own process, so a stalled download can be ended (Stop-Download)
    $ProgressPreference = 'SilentlyContinue'
    Invoke-WebRequest -UseBasicParsing -Uri $u -OutFile $o -Headers @{ 'User-Agent' = 'aios-app-setup' } -ErrorAction Stop
  } -ArgumentList $Url, $part
  $why = Wait-Download $job $part (Split-Path -Leaf $Out)
  if (-not $why) { try { Receive-Job $job -ErrorAction Stop | Out-Null } catch { $why = $_.Exception.Message } }
  Remove-Job $job -Force -ErrorAction SilentlyContinue
  if ($why) {
    Remove-Partial $part
    Warn ("the download of " + (Split-Path -Leaf $Out) + " from " + ([uri]$Url).Host + " did not finish (" + $why + ").")
    Warn "Security software such as McAfee or AVG/Avast may be holding it: look in its quarantine or history, allow the file, then run setup again."
    throw "download did not finish: $(Split-Path -Leaf $Out)"
  }
  Move-Item -LiteralPath $part -Destination $Out -Force
  Remove-Partial $part   # its .pid
}

# A download is used only if its SHA-256 matches the publisher's. No match, or nothing to compare
# against, and the rung fails: the next rung or the download page beats running an unverified binary.
function Verify {
  param([string]$File, [string]$Expected)
  $got = (Get-FileHash -Algorithm SHA256 -Path $File).Hash.ToLowerInvariant()
  if ($Expected -and $got -eq $Expected.ToLowerInvariant()) { Ok 'checksum verified'; return $true }
  Warn 'checksum mismatch or unavailable - not using this download'; return $false
}

# The newest non-prerelease GitHub release that HAS an asset matching the pattern. Newest-with-the-
# asset rather than "latest": a latest release can omit a platform (Obsidian has shipped one with
# only the Android package). GitHub records a sha256 digest per uploaded asset - that is the checksum.
function Get-GitHubAsset {
  param([string]$Repo, [string]$Pattern)
  $rels = Invoke-RestMethod -TimeoutSec 60 -Uri "https://api.github.com/repos/$Repo/releases?per_page=15" -Headers @{ 'User-Agent' = 'aios-app-setup' }
  foreach ($r in $rels) {
    if ($r.prerelease -or $r.draft) { continue }
    foreach ($a in $r.assets) {
      if ($a.name -match $Pattern -and $a.digest) {
        return [pscustomobject]@{ Name = $a.name; Url = $a.browser_download_url; Sha = ($a.digest -replace '^sha256:', '') }
      }
    }
  }
  return $null
}

# Expand a zip and return the folder that actually holds its content (skipping a single top folder).
function Expand-Flat {
  param([string]$Zip, [string]$Target)
  $x = Join-Path $Tmp ('x-' + [Guid]::NewGuid().ToString('N'))
  Expand-Archive -Path $Zip -DestinationPath $x -Force
  $inner = Get-ChildItem $x
  $src = if ($inner.Count -eq 1 -and $inner[0].PSIsContainer) { $inner[0].FullName } else { $x }
  if (Test-Path $Target) { Remove-Item -Recurse -Force $Target }
  New-Item -ItemType Directory -Force -Path (Split-Path $Target) | Out-Null
  Move-Item -Path $src -Destination $Target
}

# -- the rungs -----------------------------------------------------------------
$WingetId = @{ gh = 'GitHub.cli'; git = 'Git.Git'; node = 'OpenJS.NodeJS.LTS'; uv = 'astral-sh.uv'; python = 'Python.Python.3.12'; obsidian = 'Obsidian.Obsidian' }
$ScoopName = @{ gh = 'gh'; git = 'git'; node = 'nodejs-lts'; uv = 'uv'; python = 'python'; obsidian = 'extras/obsidian' }
$ChocoName = @{ gh = 'gh'; git = 'git'; node = 'nodejs-lts'; uv = 'uv'; python = 'python'; obsidian = 'obsidian' }

function Avail {
  param([string]$r)
  switch ($r) {
    'winget'   { return (Have 'winget') }
    'scoop'    { return [bool](Get-Command scoop -ErrorAction SilentlyContinue) }
    'choco'    { return ([bool](Get-Command choco -ErrorAction SilentlyContinue) -and (Is-Elevated)) }
    'official' { return $true }
    'uvpython' { return $true }
    'release'  { return $true }
    # Anthropic's own installer needs neither Node nor admin — which is why the node check is
    # only a warning, and why this is the first rung.
    'anthropic' { return $true }
    # npm is the documented alternative, and the only one left on a machine that cannot reach
    # the installer but already has a toolchain.
    'npmglobal' { return (Have 'npm') }
  }
  return $false
}

function Describe {
  param([string]$r)
  switch ($r) {
    'winget'   { 'winget (Windows package manager)' }
    'scoop'    { 'Scoop, for your user only' }
    'choco'    { 'Chocolatey (needs an administrator terminal)' }
    'official' { 'the official installer, for your user only (no admin)' }
    'uvpython' { "uv's managed Python, for your user only (no admin)" }
    'release'  { 'the official download, checksum-verified, for your user only (no admin)' }
    'anthropic' { "Anthropic's own installer, for your user only (no admin, no Node)" }
    'npmglobal' { 'npm, using the Node you already have' }
  }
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

function Run-Rung {
  param([string]$r)
  switch ($r) {
    'winget' {
      winget install --id $WingetId[$Tool] -e --source winget --accept-package-agreements --accept-source-agreements | Out-Host
      return $true
    }
    'scoop' {
      if ($Tool -eq 'obsidian') { scoop bucket add extras | Out-Null }
      scoop install $ScoopName[$Tool] | Out-Host
      return $true
    }
    'choco' { choco install $ChocoName[$Tool] -y | Out-Host; return $true }
    'official' {
      # uv's own installer: user-level, writes %USERPROFILE%\.local\bin and the user PATH itself
      Invoke-Installer -Url 'https://astral.sh/uv/install.ps1' -Name 'uv-install.ps1'
      Add-UserPath (Join-Path $HOME '.local\bin')
      return $true
    }
    'anthropic' {
      # Claude Code's own installer: user-level, no admin, no Node. It deliberately does not
      # touch PATH — leaving that to the operator is what made "install Claude" finish with the
      # app still reporting Claude missing, so the ladder does it. Add-UserPath is idempotent.
      Invoke-Installer -Url 'https://claude.ai/install.ps1' -Name 'claude-install.ps1'
      Add-UserPath (Join-Path $HOME '.local\bin')
      return $true
    }
    'npmglobal' {
      npm install -g @anthropic-ai/claude-code | Out-Host
      return $true
    }
    'uvpython' {
      if (-not (Have 'uv')) {
        Say 'python needs uv first'
        $args2 = @('-NoProfile', '-ExecutionPolicy', 'RemoteSigned', '-File', $PSCommandPath, '-Tool', 'uv')   # itself, signed (#265)
        if ($NoPersist) { $args2 += '-NoPersist' }
        & powershell @args2 | Out-Host
        $script:SessionPaths = @((Join-Path $HOME '.local\bin')) + @($script:SessionPaths)
        Refresh-Path
        if (-not (Have 'uv')) { return $false }
      }
      uv python install --default | Out-Host
      Add-UserPath (Join-Path $HOME '.local\bin')
      return $true
    }
    'release' { return (Run-Release) }
  }
  return $false
}

function Run-Release {
  switch ($Tool) {
    'gh' {
      $ga = if ($Arch -eq 'arm64') { 'arm64' } else { 'amd64' }
      $a = Get-GitHubAsset 'cli/cli' "^gh_[0-9.]+_windows_$ga\.zip$"
      if (-not $a) { Warn 'could not find a GitHub CLI download for this PC'; return $false }
      $f = Join-Path $Tmp $a.Name; Fetch $a.Url $f
      if (-not (Verify $f $a.Sha)) { return $false }
      $target = Join-Path $Root 'gh'
      Expand-Archive -Path $f -DestinationPath $target -Force
      Add-UserPath (Join-Path $target 'bin')
      return $true
    }
    'git' {
      # PortableGit, not MinGit: Claude Code on Windows needs Git Bash, and only PortableGit carries bash.
      $pa = if ($Arch -eq 'arm64') { 'arm64' } else { '64-bit' }
      $a = Get-GitHubAsset 'git-for-windows/git' "^PortableGit-[0-9.]+-$pa\.7z\.exe$"
      if (-not $a) { Warn 'could not find a Git download for this PC'; return $false }
      $f = Join-Path $Tmp $a.Name; Fetch $a.Url $f
      if (-not (Verify $f $a.Sha)) { return $false }
      $target = Join-Path $Root 'Git'
      # a self-extracting 7-Zip archive: -y answers yes, -o<dir> (no space) is where it goes
      Write-Host '  unpacking Git for your user (about a minute, nothing to answer)...'
      $p = Start-Process -FilePath $f -ArgumentList @('-y', "-o`"$target`"") -Wait -PassThru -WindowStyle Hidden
      if ($p.ExitCode -ne 0) { return $false }
      Add-UserPath (Join-Path $target 'cmd')
      $bash = Join-Path $target 'bin\bash.exe'
      if ((Test-Path $bash) -and -not $NoPersist) {
        # where Claude Code looks for Git Bash when git is not in a standard install location
        [Environment]::SetEnvironmentVariable('CLAUDE_CODE_GIT_BASH_PATH', $bash, 'User')
        $env:CLAUDE_CODE_GIT_BASH_PATH = $bash
      }
      return $true
    }
    'node' {
      $na = if ($Arch -eq 'arm64') { 'arm64' } else { 'x64' }
      $idx = Invoke-RestMethod -TimeoutSec 60 -Uri 'https://nodejs.org/dist/index.json' -Headers @{ 'User-Agent' = 'aios-app-setup' }
      $lts = $idx | Where-Object { $_.lts } | Select-Object -First 1
      if (-not $lts) { Warn 'could not read the current Node.js LTS version'; return $false }
      $ver = $lts.version; $name = "node-$ver-win-$na.zip"
      $sums = (Invoke-WebRequest -UseBasicParsing -TimeoutSec 60 -Uri "https://nodejs.org/dist/$ver/SHASUMS256.txt").Content
      $sha = ($sums -split "`n" | Where-Object { $_ -match "\s$([regex]::Escape($name))\s*$" } | ForEach-Object { ($_ -split '\s+')[0] }) | Select-Object -First 1
      $f = Join-Path $Tmp $name; Fetch "https://nodejs.org/dist/$ver/$name" $f
      if (-not (Verify $f $sha)) { return $false }
      $target = Join-Path $Root 'node'
      Expand-Flat $f $target
      Add-UserPath $target
      # where `npm install -g` puts commands (Claude Code, for one)
      Add-UserPath (Join-Path $env:APPDATA 'npm')
      return $true
    }
    'obsidian' {
      $a = Get-GitHubAsset 'obsidianmd/obsidian-releases' '^Obsidian-[0-9.]+\.exe$'
      if (-not $a) { Warn 'could not find an Obsidian download for this PC'; return $false }
      $f = Join-Path $Tmp $a.Name; Fetch $a.Url $f
      if (-not (Verify $f $a.Sha)) { return $false }
      # the per-user installer: /S is silent, and it installs under %LOCALAPPDATA% without elevation
      Write-Host '  running the Obsidian installer, silently (about a minute)...'
      $p = Start-Process -FilePath $f -ArgumentList '/S' -Wait -PassThru
      return ($p.ExitCode -eq 0)
    }
  }
  return $false
}

# Ordered least invasive first; the download page is always last.
$Ladders = @{
  gh       = @('winget', 'scoop', 'choco', 'release')
  git      = @('winget', 'scoop', 'choco', 'release')
  node     = @('winget', 'scoop', 'choco', 'release')
  uv       = @('official', 'winget', 'scoop', 'choco')
  python   = @('winget', 'scoop', 'choco', 'uvpython')
  obsidian = @('winget', 'scoop', 'choco', 'release')
  claude   = @('anthropic', 'npmglobal')
}
$Rungs = if ($Only) { @($Only) } else { $Ladders[$Tool] }

try {
  if ($Plan) {
    Write-Host "tool: $Tool - os: windows - arch: $Arch"
    $i = 0
    foreach ($r in $Rungs) {
      $i++
      $s = if (Avail $r) { 'available here' } else { 'not available here' }
      Write-Host ("  {0}. {1} - {2} ({3})" -f $i, $r, (Describe $r), $s)
    }
    Write-Host "  page: $($Pages[$Tool])"
    exit 0
  }

  Say "Installing $Tool"
  if ((-not $Force) -and (Have-Tool)) {
    Ok "$Tool is already installed"
  } else {
    $done = $false
    foreach ($r in $Rungs) {
      if (-not (Avail $r)) { Skip "$(Describe $r) - not available on this PC"; continue }
      Write-Host "  trying $(Describe $r)..."
      $ran = $false
      try { $ran = [bool](Run-Rung $r | Select-Object -Last 1) } catch { Warn "$r failed: $($_.Exception.Message)" }
      Refresh-Path
      if ($ran -and ($Force -or (Have-Tool))) { Ok "$Tool installed via $r"; $done = $true; break }
      Warn "$r did not produce a working $Tool - trying the next way"
    }
    if (-not $done) {
      Say "Could not install $Tool automatically on this PC"
      Write-Host "  Install it from $($Pages[$Tool])"
      Write-Host "  then close and reopen the AIOS App and press Re-check."
      exit 1
    }
  }

  if ($Then) {
    # Only the one follow-up the App sends, called directly: nothing here evaluates a string (#216).
    if ($Then -ne 'gh auth login --web --git-protocol https') { Warn "unknown follow-up refused: $Then"; exit 1 }
    Say "Next: $Then"
    Refresh-Path
    gh auth login --web --git-protocol https
    if ($LASTEXITCODE) { exit $LASTEXITCODE }
  }
  exit 0
} finally {
  Remove-Item -Recurse -Force $Tmp -ErrorAction SilentlyContinue
}

# SIG # Begin signature block
# MIIq6gYJKoZIhvcNAQcCoIIq2zCCKtcCAQExDzANBglghkgBZQMEAgEFADB5Bgor
# BgEEAYI3AgEEoGswaTA0BgorBgEEAYI3AgEeMCYCAwEAAAQQH8w7YFlLCE63JNLG
# KX7zUQIBAAIBAAIBAAIBAAIBADAxMA0GCWCGSAFlAwQCAQUABCCHYzOevmkLJg/w
# Z3K3j6sVxHJUUDmIhlsxEq2lFR5SuKCCEsMwggXdMIIDxaADAgECAgh7LJvTFoAy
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
# MSIEIHWBG4HdQVpya6B1EMaowoS6q++juqOQUBMRcGyM/5NoMA0GCSqGSIb3DQEB
# CwUABIIBgCicqP4+3TE2sxDuAKAWgnsyeqInI/Un1uPfgnLjuHHEcTSBZU1B0Ebe
# VP1d1AuOHw/PPkAdNfNpkwL+Rd8J3g8bBgHYHbZTeCLT/DRtQ0vcMGX5ChNvywqC
# DG9A74CN+Shiqr3Hw11R9vktcbBwMhCVQr1eWAPz/UOjfsKBZfig+PTl9FELVbQ9
# GdGCVmXoT5R4zcEOiApS2AvcLqnOm1QqiE5JdoPp/FqxpDRR0rNmqyP0qO4esYJg
# CaRqilJu1DTDRBDn+IYjDjCwIV+HC1i10VaX6ZgwGXkvZlm5PUSCpHb7qnG6smDd
# 7n+Q6QNXHPla5z452NxAJKP0oayB7Eg2cVuBsbyIORPFzI7310iJdaPTX+XaOUWo
# 8PbVXmiE9zo6WB74lcL6hiZ0dTXTiovqPaMwXK3TUYyRDM8OOq61Hfut6HTnB7Wd
# jl0E/R/Rkk3XqbC+BliGorR85qz+1FLKzxz7U2TbzMKt3ZFBykl7bC8+LtqQ5MYr
# RcZ/l/WJkaGCFMMwghS/BgorBgEEAYI3AwMBMYIUrzCCFKsGCSqGSIb3DQEHAqCC
# FJwwghSYAgEDMQ0wCwYJYIZIAWUDBAIBMH8GCyqGSIb3DQEJEAEEoHAEbjBsAgEB
# BgwrBgEEAYKpMAEDBgEwMTANBglghkgBZQMEAgEFAAQguF6LZMDvGECCUb8z7vuF
# S+uGx9svmAN4UtFXl7rJGAkCCDq2LMXkGyCzGA8yMDI2MTIwODA5NDUyN1owAwIB
# AQIGAaJVCzPyoIIRpzCCBPMwggLboAMCAQICEFRD+De9Wu4YAYRyuFzajuMwDQYJ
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
# MjdaMCgGCSqGSIb3DQEJNDEbMBkwCwYJYIZIAWUDBAIBoQoGCCqGSM49BAMCMC8G
# CSqGSIb3DQEJBDEiBCC6fIsFA44Eue3R/H0jUaUe/PwR8oqJHWBr75447fl/XDCB
# yAYLKoZIhvcNAQkQAi8xgbgwgbUwgbIwga8EIFdP6heq+l58aiubCMmYsXNeRQs4
# c8pE5qJMoJMOY/OwMIGKMHakdDByMQswCQYDVQQGEwJVUzEOMAwGA1UECAwFVGV4
# YXMxEDAOBgNVBAcMB0hvdXN0b24xETAPBgNVBAoMCFNTTCBDb3JwMS4wLAYDVQQD
# DCVTU0wuY29tIFRpbWVzdGFtcGluZyBJc3N1aW5nIFJTQSBDQSAyAhBUQ/g3vVru
# GAGEcrhc2o7jMAoGCCqGSM49BAMCBEcwRQIgWpypq5OKE706HE9uLzCaekYbg8FR
# REZiomfR2BTJkqgCIQD/6VrnczAlqgECcNmoJPThKV9sSF8kqrApBMn4zmgF+A==
# SIG # End signature block
