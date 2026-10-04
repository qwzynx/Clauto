# One-step install for Windows: checks for git, offers to install Node.js and Claude Code if they're missing,
# installs dependencies, builds the UI, then runs `clauto install`. The same as install.sh on Linux and macOS.
#
#   From a checkout:  install.cmd [--no-service] [--no-open] [--port 4711] [--yes]
#   Without one:      powershell -ExecutionPolicy Bypass -c "irm https://raw.githubusercontent.com/qwzynx/Clauto/main/install.ps1 | iex"
#                     clones into %LOCALAPPDATA%\Programs\Clauto (or $env:CLAUTO_DIR); run it again to update
#
#   --yes   install a missing Node.js or Claude Code without asking
#
# Nothing is installed without a yes (or --yes). git is never installed for you.
# Node.js is only offered when there's no Node >= 24.12 already. It goes into .runtime\node inside the
# checkout (no admin needed, your system Node is untouched) and the `clauto` command uses it from there.
& {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue' # Invoke-WebRequest is very slow with its progress bar on
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

  $repoUrl = if ($env:CLAUTO_REPO) { $env:CLAUTO_REPO } else { 'https://github.com/qwzynx/Clauto.git' }
  $nodeDist = 'https://nodejs.org/dist/latest-v24.x'
  $fromFile = [bool]$PSCommandPath # false when piped into iex, where `exit` would close the user's window
  $assumeYes = ($args -contains '--yes') -or ($args -contains '-y')
  $argv = @($args | Where-Object { $_ -notin '--yes', '-y' })

  function Step($msg) { Write-Host $msg -ForegroundColor Cyan }
  function Warn($msg) { Write-Host $msg -ForegroundColor Yellow }
  function Has($cmd) { [bool](Get-Command $cmd -ErrorAction SilentlyContinue) }
  function Fetch($url, $dest) { Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $dest }

  # Ask before installing anything. Enter means no; without a console to ask in it's no unless --yes was given.
  function Confirm-Install($question) {
    if ($assumeYes) { return $true }
    if (-not [Environment]::UserInteractive -or [Console]::IsInputRedirected) { return $false }
    (Read-Host "$question [y/N]") -match '^\s*y'
  }

  function Get-Arch {
    $cpu = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
    switch ($cpu) { 'AMD64' { 'x64' } 'ARM64' { 'arm64' } default { $cpu } }
  }

  function Test-Node {
    if (-not ((Has node) -and (Has npm.cmd))) { return $false }
    [version]((& node -v).TrimStart('v')) -ge [version]'24.12.0'
  }

  function Install-Node($dir) {
    $arch = Get-Arch
    $tmp = Join-Path $env:TEMP "clauto-node-$PID"
    New-Item -ItemType Directory -Force $tmp | Out-Null
    try {
      Fetch "$nodeDist/SHASUMS256.txt" "$tmp\SHASUMS256.txt"
      $match = Get-Content "$tmp\SHASUMS256.txt" | ForEach-Object { [regex]::Match($_, "^([0-9a-f]{64})\s+(node-v[\d.]+-win-$arch\.zip)$") } | Where-Object Success | Select-Object -First 1
      if (-not $match) { throw "There's no official Node.js build for win-$arch. Install Node >= 24.12 from https://nodejs.org, then run this again." }
      $file = $match.Groups[2].Value
      Step "Downloading $file..."
      Fetch "$nodeDist/$file" "$tmp\$file"
      if ((Get-FileHash "$tmp\$file" -Algorithm SHA256).Hash -ne $match.Groups[1].Value) {
        throw 'The Node.js download is corrupt (checksum mismatch). Run this again.'
      }
      # tar.exe (built into Windows 10+) unpacks the zip far faster than Expand-Archive
      if (Has tar.exe) { & tar.exe -xf "$tmp\$file" -C $tmp } else { Expand-Archive "$tmp\$file" $tmp }
      if (Test-Path $dir) { Remove-Item $dir -Recurse -Force }
      New-Item -ItemType Directory -Force (Split-Path $dir) | Out-Null
      Move-Item (Join-Path $tmp ($file -replace '\.zip$', '')) $dir
    } finally {
      Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
    }
    Write-Host "  Node.js $(& "$dir\node.exe" -v) is in $dir"
  }

  function Initialize-Node($dir) {
    if (Test-Path "$dir\node.exe") { $env:Path = "$dir;$env:Path" }
    if (Test-Node) { return }
    $have = if (Has node) { "Node $(& node -v)" } else { 'no Node.js' }
    Write-Host "Clauto needs Node.js >= 24.12, and this PC has $have."
    if (-not (Confirm-Install "Download Node.js 24 from nodejs.org into $dir (only Clauto uses it)?")) {
      throw "Not installing Node.js. Install Node >= 24.12 yourself ('winget install OpenJS.NodeJS.LTS' or https://nodejs.org), or run this again and answer y."
    }
    Install-Node $dir
    $env:Path = "$dir;$env:Path"
  }

  function Initialize-Claude {
    if (Has codex) { return }
    if ((Has claude) -or (Test-Path "$HOME\.local\bin\claude.exe")) { return }
    Write-Host "Clauto runs your prompts through Claude Code, which isn't installed."
    if (-not (Confirm-Install 'Install Claude Code with its official installer (https://claude.ai/install.ps1)?')) {
      Warn 'Skipped Claude Code. Install it from https://claude.com/claude-code and log in before using Clauto.'
      return
    }
    Step 'Installing Claude Code...'
    $script = Join-Path $env:TEMP "clauto-claude-install-$PID.ps1"
    try {
      Fetch 'https://claude.ai/install.ps1' $script
      & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $script
      if ($LASTEXITCODE -ne 0) { throw "exit code $LASTEXITCODE" }
      Write-Host '  Run `claude` once to log in before using Clauto.'
    } catch {
      Warn "Couldn't install Claude Code ($($_.Exception.Message)). Install it from https://claude.com/claude-code and log in."
    } finally {
      Remove-Item $script -Force -ErrorAction SilentlyContinue
    }
  }

  function Install-Clauto {
    if (-not (Has git)) { throw "git is required. Install it with 'winget install Git.Git' (or from https://git-scm.com), then open a new terminal." }

    if ($PSScriptRoot -and (Test-Path (Join-Path $PSScriptRoot 'server\src\cli.ts'))) {
      $root = $PSScriptRoot
    } else {
      # Run without a checkout (irm ... | iex): get one, then run its own copy of this script.
      $root = if ($env:CLAUTO_DIR) { $env:CLAUTO_DIR } else { Join-Path $env:LOCALAPPDATA 'Programs\Clauto' }
      if (Test-Path (Join-Path $root '.git')) {
        Step "Updating Clauto in $root..."
        & git -C $root pull --ff-only
      } elseif ((Test-Path $root) -and (Get-ChildItem $root -Force | Select-Object -First 1)) {
        throw "$root exists and isn't a Clauto checkout. Set `$env:CLAUTO_DIR to another folder."
      } else {
        Step "Downloading Clauto into $root..."
        & git clone $repoUrl $root
      }
      if ($LASTEXITCODE -ne 0) { throw 'Downloading Clauto failed.' }
      & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $root 'install.ps1') @args
      return
    }

    Push-Location $root
    try {
      Initialize-Node (Join-Path $root '.runtime\node')
      Initialize-Claude
      $env:Path = "$env:Path;$HOME\.local\bin"

      Step 'Installing dependencies...'
      & npm.cmd install --no-audit --no-fund --loglevel=error
      if ($LASTEXITCODE -ne 0) { throw 'npm install failed.' }
      Step 'Building the web UI...'
      & npm.cmd run build --silent | Out-Null
      if ($LASTEXITCODE -ne 0) { throw 'Building the web UI failed.' }

      & node server/src/cli.ts install @argv
    } finally {
      Pop-Location
    }
  }

  # Not assigned, so the installers' output reaches the console; the exit code is the last command's.
  $code = 1
  try {
    Install-Clauto @args
    $code = $LASTEXITCODE
  } catch {
    Write-Host $_.Exception.Message -ForegroundColor Red
  }
  if ($fromFile) { exit $code }
} @args
