#!/usr/bin/env bash
# forgein installer: the `forgein` CLI + the /forgein skill for Claude Code.
#   curl -fsSL https://app.forgein.ai/cli/install | bash
# Pin a version with FORGEIN_VERSION=0.5.0. Nothing here needs sudo; everything goes under your home folder.
set -euo pipefail

REPO="forgeinai/forgein"
RAW="https://raw.githubusercontent.com/$REPO/main"
BIN_DIR="$HOME/.forgein/bin"
LINK_DIR="$HOME/.local/bin"
COMMANDS_DIR="$HOME/.claude/commands"

case "$(uname -s)" in
  Darwin) os=darwin ;;
  Linux) os=linux ;;
  *) echo "✗ forgein supports macOS and Linux (got $(uname -s))." >&2; exit 1 ;;
esac
case "$(uname -m)" in
  arm64|aarch64) arch=arm64 ;;
  x86_64|amd64) arch=x64 ;;
  *) echo "✗ Unsupported CPU: $(uname -m)" >&2; exit 1 ;;
esac

if [ -n "${FORGEIN_VERSION:-}" ]; then
  base="https://github.com/$REPO/releases/download/cli-v$FORGEIN_VERSION"
else
  base="https://github.com/$REPO/releases/latest/download"
fi
asset="forgein-$os-$arch"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

echo "Installing forgein ($os/$arch)…"
curl -fsSL "$base/$asset" -o "$tmp/$asset"
curl -fsSL "$base/SHA256SUMS" -o "$tmp/SHA256SUMS"

expected="$(grep " $asset\$" "$tmp/SHA256SUMS" | awk '{print $1}')"
if command -v sha256sum >/dev/null 2>&1; then actual="$(sha256sum "$tmp/$asset" | awk '{print $1}')"
else actual="$(shasum -a 256 "$tmp/$asset" | awk '{print $1}')"; fi
if [ -z "$expected" ] || [ "$expected" != "$actual" ]; then
  echo "✗ Checksum mismatch for $asset — not installing." >&2
  exit 1
fi

mkdir -p "$BIN_DIR"
install -m 0755 "$tmp/$asset" "$BIN_DIR/forgein"
mkdir -p "$LINK_DIR"
ln -sf "$BIN_DIR/forgein" "$LINK_DIR/forgein"

mkdir -p "$COMMANDS_DIR"
curl -fsSL "$RAW/skills/forgein.md" -o "$COMMANDS_DIR/forgein.md"

echo "✓ forgein $("$BIN_DIR/forgein" version) installed at $BIN_DIR/forgein (checksum verified)"
echo "✓ /forgein skill installed for Claude Code"
case ":$PATH:" in
  *":$LINK_DIR:"*) ;;
  *) echo
     echo "  $LINK_DIR isn't on your PATH. Add this line to your shell profile (~/.zshrc or ~/.bashrc):"
     echo "    export PATH=\"\$HOME/.local/bin:\$PATH\"" ;;
esac
echo
echo "Next:"
echo "  forgein login    # approve in your browser"
echo "  forgein setup    # load your context into every Claude Code session"
