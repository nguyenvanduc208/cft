#!/usr/bin/env bash
# Installs cft: curl -fsSL https://raw.githubusercontent.com/nguyenvanduc208/cft/main/install.sh | bash
#
# Options (environment variables):
#   CFT_BIN_DIR   where to put the cft command (default ~/.local/bin)
#   CFT_REF       git branch or tag to install (default main)
# Uninstall:  curl -fsSL …/install.sh | bash -s -- --uninstall   (add --purge to also delete ~/.cft)
set -euo pipefail

REPO="nguyenvanduc208/cft"
REF="${CFT_REF:-main}"
BIN_DIR="${CFT_BIN_DIR:-$HOME/.local/bin}"
TARGET="$BIN_DIR/cft"

bold() { printf '\033[1m%s\033[0m\n' "$*"; }
ok() { printf '\033[32m✓\033[0m %s\n' "$*"; }
fail() { printf '\033[31m✗\033[0m %s\n' "$*" >&2; exit 1; }

uninstall() {
  if [ -x "$TARGET" ]; then
    "$TARGET" down >/dev/null 2>&1 || true
    rm -f "$TARGET"
    ok "Removed $TARGET (the tunnel service is stopped)"
  else
    ok "cft is not installed in $BIN_DIR"
  fi
  if [ "${1:-}" = "--purge" ]; then
    rm -rf "${CFT_HOME:-$HOME/.cft}"
    ok "Deleted ${CFT_HOME:-$HOME/.cft}. Delete the tunnel in the Cloudflare dashboard if it still exists."
  else
    echo "Your settings in ${CFT_HOME:-$HOME/.cft} were kept (use --purge to delete them)."
  fi
}

if [ "${1:-}" = "--uninstall" ]; then
  uninstall "${2:-}"
  exit 0
fi

bold "Installing cft"

# Node.js 20+ runs cft.
if ! command -v node >/dev/null 2>&1; then
  if command -v brew >/dev/null 2>&1; then
    brew install node
  else
    fail "Node.js 20+ is required. Install it from https://nodejs.org and run this again."
  fi
fi
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
[ "$NODE_MAJOR" -ge 20 ] || fail "Node.js 20+ is required (found $(node --version))."
ok "Node.js $(node --version)"

# cloudflared carries the traffic.
if ! command -v cloudflared >/dev/null 2>&1; then
  if command -v brew >/dev/null 2>&1; then
    brew install cloudflared
  else
    fail "cloudflared is required: https://developers.cloudflare.com/tunnel/downloads/"
  fi
fi
ok "$(cloudflared --version | head -n 1)"

mkdir -p "$BIN_DIR"
TMP="$(mktemp)"
trap 'rm -f "$TMP"' EXIT
curl -fsSL "https://raw.githubusercontent.com/$REPO/$REF/bin/cft" -o "$TMP"
head -n 1 "$TMP" | grep -q '^#!/usr/bin/env node' || fail "Download did not look like cft."
chmod 755 "$TMP"
mv "$TMP" "$TARGET"
trap - EXIT
ok "Installed $("$TARGET" version) to $TARGET"

# Make sure the command is on PATH for new shells.
case ":$PATH:" in
  *":$BIN_DIR:"*) ;;
  *)
    case "$(basename "${SHELL:-}")" in
      zsh) RC="$HOME/.zshrc" ;;
      bash) RC="$HOME/.bashrc" ;;
      *) RC="$HOME/.profile" ;;
    esac
    LINE="export PATH=\"$BIN_DIR:\$PATH\""
    grep -qsF "$LINE" "$RC" || printf '\n# Added by the cft installer\n%s\n' "$LINE" >>"$RC"
    ok "Added $BIN_DIR to PATH in $RC (open a new terminal, or run: source $RC)"
    ;;
esac

echo
bold "Next steps"
echo "  cft login        # sign in with Cloudflare in your browser"
echo "  cft init         # create your tunnel and pick a domain"
echo "  cft add api 3000 # https://api.<your-domain> → localhost:3000"
