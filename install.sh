#!/usr/bin/env bash
# One-step install for Linux and macOS: checks for git, offers to install Node.js and Claude Code if they're
# missing, installs dependencies, builds the UI, then runs `clauto install`. (Windows: install.cmd does the same.)
#
#   From a checkout:  ./install.sh [flags]
#   Without one:      curl -fsSL https://raw.githubusercontent.com/qwzynx/Clauto/main/install.sh | bash
#                     clones into ~/.clauto (or $CLAUTO_DIR); run it again to update
#
#   --boot / --no-boot   start before login, or don't ask (Linux)
#   --no-service         no background service; `clauto open` starts it on demand
#   --no-open            don't open the app at the end
#   --port 4711          the port
#   --yes                install a missing Node.js or Claude Code without asking
#
# Nothing is installed without a yes (or --yes). git is never installed for you.
# Node.js is only offered when there's no Node >= 24.12 already. It goes into .runtime/node inside the
# checkout (no root needed, your system Node is untouched) and the `clauto` command uses it from there.
set -euo pipefail

REPO_URL=${CLAUTO_REPO:-https://github.com/qwzynx/Clauto.git}
NODE_DIST=https://nodejs.org/dist/latest-v24.x

red() { printf '\033[31m%s\033[0m\n' "$*"; }
step() { printf '\033[1m%s\033[0m\n' "$*"; }
die() { red "$*"; exit 1; }

fetch() { # url dest
  if command -v curl >/dev/null; then curl -fsSL --retry 3 -o "$2" "$1"
  else wget -q -O "$2" "$1"; fi
}

# Ask before installing anything. Enter means no; without a terminal it's no unless --yes was given.
confirm() {
  [ "$assume_yes" = 1 ] && return 0
  [ -t 0 ] || return 1
  local answer
  read -r -p "$1 [y/N] " answer
  [[ $answer =~ ^[Yy] ]]
}

detect_platform() {
  case "$(uname -s)" in
    Darwin) os=darwin
            node_hint="brew install node   (or download it from https://nodejs.org)"
            git_hint="xcode-select --install   (or: brew install git)" ;;
    Linux)  os=linux
            if   command -v pacman >/dev/null; then node_hint="sudo pacman -S nodejs npm"; git_hint="sudo pacman -S git"
            elif command -v dnf    >/dev/null; then node_hint="sudo dnf install nodejs npm"; git_hint="sudo dnf install git"
            elif command -v apt    >/dev/null; then node_hint="see https://nodejs.org/en/download (Debian/Ubuntu's own nodejs package is usually too old)"; git_hint="sudo apt install git"
            else node_hint="see https://nodejs.org/en/download"; git_hint="install git with your package manager"; fi ;;
    *)      die "Unsupported system: $(uname -s). On Windows, run install.cmd." ;;
  esac
  case "$(uname -m)" in
    x86_64|amd64)  arch=x64 ;;
    aarch64|arm64) arch=arm64 ;;
    *)             arch=$(uname -m) ;; # no official Node build to offer; a system Node still works
  esac
  # a shell running under Rosetta reports x86_64 on Apple silicon
  if [ "$os" = darwin ] && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null)" = 1 ]; then arch=arm64; fi
}

node_ok() {
  command -v node >/dev/null && command -v npm >/dev/null &&
    node -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>24||(a===24&&b>=12)?0:1)' 2>/dev/null
}

install_node() { # into $1
  local tmp file want got
  tmp=$(mktemp -d)
  fetch "$NODE_DIST/SHASUMS256.txt" "$tmp/SHASUMS256.txt"
  file=$(grep -oE "node-v[0-9.]+-$os-$arch\.tar\.gz" "$tmp/SHASUMS256.txt" | head -n 1)
  [ -n "$file" ] || die "There's no official Node.js build for $os-$arch. Install Node >= 24.12: $node_hint"
  step "Downloading $file…"
  fetch "$NODE_DIST/$file" "$tmp/$file"
  want=$(grep " $file\$" "$tmp/SHASUMS256.txt" | cut -d ' ' -f 1)
  if command -v sha256sum >/dev/null; then got=$(sha256sum "$tmp/$file" | cut -d ' ' -f 1)
  else got=$(shasum -a 256 "$tmp/$file" | cut -d ' ' -f 1); fi
  [ "$want" = "$got" ] || die "The Node.js download is corrupt (checksum mismatch). Run this again."
  rm -rf "$1"
  mkdir -p "$1"
  tar -xzf "$tmp/$file" -C "$1" --strip-components=1
  rm -rf "$tmp"
  echo "  Node.js $("$1/bin/node" -v) is in $1"
}

ensure_node() { # private install dir
  [ -x "$1/bin/node" ] && export PATH="$1/bin:$PATH"
  node_ok && return
  local have="no Node.js"
  command -v node >/dev/null && have="Node $(node -v)"
  if [ "$os" = linux ] && ldd --version 2>&1 | grep -qi musl; then
    die "Clauto needs Node >= 24.12 (found $have). Node.js has no official build for musl (Alpine); install it with apk."
  fi
  echo "Clauto needs Node.js >= 24.12, and this system has $have."
  if confirm "Download Node.js 24 from nodejs.org into $1 (only Clauto uses it)?"; then
    install_node "$1"
    export PATH="$1/bin:$PATH"
  else
    die "Not installing Node.js. Install Node >= 24.12 yourself ($node_hint), or run this again and answer y."
  fi
}

has_claude() { command -v claude >/dev/null || [ -x "$HOME/.local/bin/claude" ]; }

ensure_claude() {
  command -v codex >/dev/null && return
  has_claude && return
  echo "Clauto runs your prompts through Claude Code, which isn't installed."
  if confirm "Install Claude Code with its official installer (https://claude.ai/install.sh)?"; then
    step "Installing Claude Code…"
    local tmp
    tmp=$(mktemp)
    if fetch https://claude.ai/install.sh "$tmp" && bash "$tmp"; then
      echo "  Run \`claude\` once to log in before using Clauto."
    else
      red "Couldn't install Claude Code. Install it from https://claude.com/claude-code and log in."
    fi
    rm -f "$tmp"
  else
    red "Skipped Claude Code. Install it from https://claude.com/claude-code and log in before using Clauto."
  fi
}

main() {
  assume_yes=0
  local args=() a
  for a in "$@"; do
    if [ "$a" = --yes ] || [ "$a" = -y ]; then assume_yes=1; else args+=("$a"); fi
  done

  detect_platform
  command -v curl >/dev/null || command -v wget >/dev/null || die "curl or wget is required. Install one with your package manager."
  git --version >/dev/null 2>&1 || die "git is required. Install it: $git_hint"

  local here root
  here=$(cd "$(dirname "${BASH_SOURCE[0]:-.}")" 2>/dev/null && pwd || pwd)
  if [ -f "$here/package.json" ] && [ -f "$here/server/src/cli.ts" ]; then
    root=$here
  else
    # Run without a checkout (curl … | bash): get one, then run its own copy of this script.
    root=${CLAUTO_DIR:-$HOME/.clauto}
    if [ -d "$root/.git" ]; then
      step "Updating Clauto in $root…"
      git -C "$root" pull --ff-only
    elif [ -e "$root" ] && [ -n "$(ls -A "$root")" ]; then
      die "$root exists and isn't a Clauto checkout. Set CLAUTO_DIR to another folder."
    else
      step "Downloading Clauto into $root…"
      git clone "$REPO_URL" "$root"
    fi
    # stdin is this script when piped; give the installer's questions the terminal instead
    if [ ! -t 0 ] && (: </dev/tty) 2>/dev/null; then exec bash "$root/install.sh" "$@" </dev/tty; fi
    exec bash "$root/install.sh" "$@"
  fi
  cd "$root"

  ensure_node "$root/.runtime/node"
  ensure_claude
  export PATH="$PATH:$HOME/.local/bin"

  step "Installing dependencies…"
  npm install --no-audit --no-fund --loglevel=error
  step "Building the web UI…"
  npm run build --silent >/dev/null

  exec node server/src/cli.ts install ${args[@]+"${args[@]}"}
}

# Everything runs from here, so a download cut short by `curl | bash` runs nothing.
main "$@"
