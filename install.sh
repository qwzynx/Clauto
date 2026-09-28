#!/usr/bin/env bash
# One-step install: checks Node, installs dependencies, builds the UI, then runs `clauto install`.
#   ./install.sh               interactive (asks about start-on-boot and a PIN)
#   ./install.sh --boot        also start before login
#   ./install.sh --no-service  no background service; `clauto open` starts it on demand
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")"

red() { printf '\033[31m%s\033[0m\n' "$*"; }

command -v node >/dev/null || { red "Node.js is required (>= 24.12). Install it, e.g. 'sudo pacman -S nodejs npm'."; exit 1; }
command -v npm >/dev/null || { red "npm is required."; exit 1; }
command -v git >/dev/null || { red "git is required."; exit 1; }
if ! node -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>24||(a===24&&b>=12)?0:1)'; then
  red "Node $(node -v) is too old: Clauto runs TypeScript directly and needs Node >= 24.12."
  exit 1
fi

echo "Installing dependencies…"
npm install --no-audit --no-fund --loglevel=error
echo "Building the web UI…"
npm run build --silent >/dev/null

exec node server/src/cli.ts install "$@"
