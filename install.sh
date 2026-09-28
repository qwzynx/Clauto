#!/usr/bin/env bash
# One-step install for Linux and macOS: checks Node, installs dependencies, builds the UI, then runs `clauto install`.
# (Windows: run install.cmd, which does the same.)
#   ./install.sh               interactive (asks about start-on-boot and a PIN)
#   ./install.sh --boot        also start before login (Linux)
#   ./install.sh --no-service  no background service; `clauto open` starts it on demand
set -euo pipefail
cd "$(cd "$(dirname "$0")" && pwd)"

red() { printf '\033[31m%s\033[0m\n' "$*"; }

case "$(uname -s)" in
  Darwin) node_hint="brew install node   (or download it from https://nodejs.org)"
          git_hint="xcode-select --install   (or: brew install git)" ;;
  *)      if   command -v pacman >/dev/null; then node_hint="sudo pacman -S nodejs npm"; git_hint="sudo pacman -S git"
          elif command -v dnf    >/dev/null; then node_hint="sudo dnf install nodejs npm"; git_hint="sudo dnf install git"
          elif command -v apt    >/dev/null; then node_hint="see https://nodejs.org/en/download (Debian/Ubuntu's own nodejs package is usually too old)"; git_hint="sudo apt install git"
          else node_hint="see https://nodejs.org/en/download"; git_hint="install git with your package manager"; fi ;;
esac

command -v node >/dev/null || { red "Node.js is required (>= 24.12). Install it: $node_hint"; exit 1; }
command -v npm >/dev/null || { red "npm is required. Install it: $node_hint"; exit 1; }
command -v git >/dev/null || { red "git is required. Install it: $git_hint"; exit 1; }
if ! node -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>24||(a===24&&b>=12)?0:1)'; then
  red "Node $(node -v) is too old: Clauto runs TypeScript directly and needs Node >= 24.12. Update it: $node_hint"
  exit 1
fi

echo "Installing dependencies…"
npm install --no-audit --no-fund --loglevel=error
echo "Building the web UI…"
npm run build --silent >/dev/null

exec node server/src/cli.ts install "$@"
