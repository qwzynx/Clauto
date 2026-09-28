# One-step install for Windows: checks Node, installs dependencies, builds the UI, then runs `clauto install`.
# The same as install.sh on Linux and macOS. Run it through install.cmd, or:
#   powershell -ExecutionPolicy Bypass -File install.ps1 [--no-service] [--no-open] [--port 4711]
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

function Fail($msg) { Write-Host $msg -ForegroundColor Red; exit 1 }

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Fail "Node.js is required (>= 24.12). Install it with 'winget install OpenJS.NodeJS.LTS' (or from https://nodejs.org), then open a new terminal."
}
if (-not (Get-Command npm.cmd -ErrorAction SilentlyContinue)) { Fail 'npm is required. It comes with Node.js from https://nodejs.org.' }
if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
  Fail "git is required. Install it with 'winget install Git.Git', then open a new terminal."
}
if ([version]((node -v).TrimStart('v')) -lt [version]'24.12.0') {
  Fail "Node $(node -v) is too old: Clauto runs TypeScript directly and needs Node >= 24.12. Update it with 'winget upgrade OpenJS.NodeJS.LTS'."
}

Write-Host 'Installing dependencies...'
& npm.cmd install --no-audit --no-fund --loglevel=error
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
Write-Host 'Building the web UI...'
& npm.cmd run build --silent | Out-Null
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

& node server/src/cli.ts install @args
exit $LASTEXITCODE
