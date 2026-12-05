#!/usr/bin/env bash
# SpartanAtlas quick start for Linux and macOS.
#
#   curl -fsSL https://raw.githubusercontent.com/CloudSpartanLabs/SpartanAtlas/main/install.sh | bash
#
# Checks for Git and Node.js 20 or later and offers to install what is missing
# (Homebrew on macOS, the system package manager on Linux, or nvm for Node.js).
# Then downloads SpartanAtlas to ~/SpartanAtlas, fetches the diagram renderer
# and Microsoft's official Azure icons, and prints how to start. It does not
# render anything itself. Nothing is installed without asking. This script does not sign in to or contact Azure.

main() {
  set -u
  local repo='https://github.com/CloudSpartanLabs/SpartanAtlas.git'
  local target="$HOME/SpartanAtlas"
  local os; os="$(uname -s)"

  say()  { printf '\033[36mSpartanAtlas:\033[0m %s\n' "$*"; }
  warn() { printf '\033[33mSpartanAtlas:\033[0m %s\n' "$*" >&2; }
  have() { command -v "$1" >/dev/null 2>&1; }
  # Questions read from the terminal, because the script itself arrives on stdin.
  ask() {
    [ "${SPARTANATLAS_YES:-}" = 1 ] && return 0
    local answer=''
    if (: </dev/tty) 2>/dev/null; then printf '%s [y/N] ' "$1" >/dev/tty; read -r answer </dev/tty || answer=''
    else warn "$1 No terminal to ask in, so the answer is no (set SPARTANATLAS_YES=1 to answer yes)."; fi
    case "$answer" in y|Y|yes|YES|Yes) return 0 ;; *) return 1 ;; esac
  }
  node_major() { have node && node -v | sed -E 's/^v([0-9]+).*/\1/' || echo 0; }
  pkg_install() { # pkg_install <apt/dnf/pacman/zypper package names...>
    if [ "$os" = Darwin ]; then have brew && brew install "$@"; return; fi
    local sudo=''; [ "$(id -u)" -ne 0 ] && sudo='sudo'
    if have apt-get; then $sudo apt-get update && $sudo apt-get install -y "$@"
    elif have dnf; then $sudo dnf install -y "$@"
    elif have pacman; then $sudo pacman -S --noconfirm "$@"
    elif have zypper; then $sudo zypper --non-interactive install "$@"
    else return 1; fi
  }
  install_nvm_node() {
    say 'Installing nvm and Node.js LTS in your home folder (no sudo)...'
    curl -fsSL https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash || return 1
    export NVM_DIR="$HOME/.nvm"
    # shellcheck disable=SC1091
    . "$NVM_DIR/nvm.sh" && nvm install --lts
  }

  # 1. Git
  if ! have git; then
    warn 'Git is not installed. SpartanAtlas needs it to download itself and its renderer.'
    if [ "$os" = Darwin ] && ! have brew; then
      warn 'Install it with: xcode-select --install   (then run this again)'; return 1
    fi
    ask 'Install Git now?' && pkg_install git || { warn 'Stopped: Git is required.'; return 1; }
    have git || { warn 'Stopped: Git is still not available.'; return 1; }
  fi

  # 2. Node.js 20 or later
  if [ "$(node_major)" -lt 20 ]; then
    if [ "$(node_major)" -eq 0 ]; then warn 'Node.js is not installed. SpartanAtlas needs Node.js 20 or later.'
    else warn "Node.js $(node_major) is installed. SpartanAtlas needs Node.js 20 or later."; fi
    if [ "$os" = Darwin ] && have brew; then
      ask 'Install Node.js with Homebrew now?' && brew install node
    elif [ "$os" != Darwin ] && ask 'Install Node.js with your package manager now?'; then
      pkg_install nodejs npm || true
    fi
    if [ "$(node_major)" -lt 20 ]; then
      [ "$(node_major)" -gt 0 ] && warn "Node.js $(node_major) is still too old."
      ask 'Install Node.js LTS with nvm instead?' && install_nvm_node && say 'Node.js was installed with nvm. Open a new terminal before running npm yourself.'
    fi
    [ "$(node_major)" -ge 20 ] || { warn 'Stopped: Node.js 20 or later is required. Get it from https://nodejs.org/'; return 1; }
  fi
  say "Using $(git --version) and Node.js $(node -v)."

  # 3. Download, or replace or update an existing copy
  if [ -e "$target" ]; then
    warn "$target already exists."
    if ask 'Replace it with a fresh copy? Everything in it is deleted, including your inventories/ and out/ folders. Answer N to update it in place and keep them.'; then
      cd "$HOME" && rm -rf "$target"
    fi
  fi
  if [ -e "$target" ]; then
    cd "$target" || return 1
    say 'Updating the existing copy (your inventories/ and out/ folders are kept)...'
    git fetch origin main && git reset --hard origin/main || { warn "Stopped: $target is not a SpartanAtlas download that can be updated. Move it away and run this again."; return 1; }
  else
    git clone "$repo" "$target" || { warn 'Stopped: the download failed.'; return 1; }
    cd "$target" || return 1
  fi

  # 4. Fetch the renderer and the official Azure icons
  npm run setup || { warn 'Stopped: setup failed. The messages above say why.'; return 1; }
  say "Downloading Microsoft's Azure architecture icons. Microsoft's terms apply: https://learn.microsoft.com/azure/architecture/icons/"
  npm run icons:azure -- --accept-microsoft-icon-terms ||
    warn "The icons were not downloaded; diagrams will show type labels instead. Retry later with: npm run icons:azure -- --accept-microsoft-icon-terms"

  # 5. How to start
  local opener='xdg-open'; [ "$os" = Darwin ] && opener='open'
  printf '\n'
  say "Installed in $target"
  cat <<EOF

  Try it:
    cd $target
    npm run demo            # render the fictional samples into out/demo/
    $opener out/demo/index.html
    npm run demo:full       # the same, with PDF reports

  Map your own Azure (needs PowerShell 7.6 and the Reader role):
    npm run signin          # sign in and choose a subscription
    npm run discover:full   # read every resource group and write the PDF report

  More: https://github.com/CloudSpartanLabs/SpartanAtlas#quick-start

EOF
}

main "$@"
