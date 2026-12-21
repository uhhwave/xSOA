#!/usr/bin/env bash
# One-line installer for Linux. Detects the distro and installs the matching
# package, falling back to a root-free tarball in ~/.local.
set -euo pipefail

BASE="https://github.com/uhhwave/xSOA/releases/latest/download"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

command -v curl >/dev/null || { echo "curl is required" >&2; exit 1; }
command -v python3 >/dev/null || { echo "python3 is required" >&2; exit 1; }

echo "Fetching xSOA release manifest..."
curl -fsSL "$BASE/manifest.json" -o "$TMP/manifest.json"

ID=""
if [[ -f /etc/os-release ]]; then
  # shellcheck disable=SC1091
  . /etc/os-release
  ID="${ID:-}"
fi

case "$ID" in
  debian|ubuntu|linuxmint|pop|elementary|raspbian)
    KEY="linux-deb-x86_64"; METHOD="deb" ;;
  fedora|rhel|centos|rocky|almalinux|amzn)
    KEY="linux-rpm-x86_64"; METHOD="rpm" ;;
  arch|manjaro|endeavouros|artix)
    KEY="linux-arch-x86_64"; METHOD="arch" ;;
  *)
    KEY="linux-x86_64"; METHOD="tar" ;;
esac

mapfile -t ASSET < <(python3 - "$TMP/manifest.json" "$KEY" <<'PY'
import json, sys
manifest = json.load(open(sys.argv[1]))
asset = manifest["assets"][sys.argv[2]]
print(asset["url"])
print(asset["sha256"])
print(asset["name"])
PY
)
URL="${ASSET[0]}"
SHA="${ASSET[1]}"
NAME="${ASSET[2]}"

echo "Downloading $NAME..."
curl -fsSL "$URL" -o "$TMP/$NAME"
echo "$SHA  $TMP/$NAME" | sha256sum -c -

SUDO=""
if [[ $EUID -ne 0 ]] && command -v sudo >/dev/null; then SUDO="sudo"; fi

OLD_ROOT=""
if command -v xsoa >/dev/null 2>&1; then
  OLD_BIN="$(command -v xsoa)"
  OLD_ROOT="$(dirname "$OLD_BIN")"
  if [[ ! -f "$OLD_ROOT/xsoa" && -f "$(dirname "$OLD_ROOT")/xsoa" ]]; then
    OLD_ROOT="$(dirname "$OLD_ROOT")"
  fi
fi
STATE_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/xsoa/state"
if [[ -n "$OLD_ROOT" && -d "$OLD_ROOT/.xsoa-backup" ]]; then
  mkdir -p "$STATE_DIR"
  cp -a "$OLD_ROOT/.xsoa-backup/." "$STATE_DIR/" 2>/dev/null || true
  echo "Migrated xSOA state from $OLD_ROOT/.xsoa-backup"
fi

case "$METHOD" in
  deb)
    $SUDO apt install -y "$TMP/$NAME"
    ;;
  rpm)
    if command -v dnf >/dev/null; then
      $SUDO dnf install -y "$TMP/$NAME"
    elif command -v yum >/dev/null; then
      $SUDO yum install -y "$TMP/$NAME"
    else
      $SUDO rpm -Uvh --replacepkgs "$TMP/$NAME"
    fi
    ;;
  arch)
    $SUDO pacman -U --noconfirm "$TMP/$NAME"
    ;;
  tar)
    DEST="$HOME/.local"
    mkdir -p "$DEST/bin" "$DEST/lib/xsoa"
    mkdir -p "$TMP/bundle"
    tar -xzf "$TMP/$NAME" -C "$TMP/bundle"
    install -m 0755 "$TMP/bundle/bin/xsoa" "$DEST/bin/xsoa"
    cp "$TMP/bundle/lib/xsoa/"* "$DEST/lib/xsoa/"
    echo "Installed to $DEST/bin/xsoa (add $DEST/bin to PATH if needed)"
    ;;
esac

echo "xSOA installed. Open a new terminal and run: xsoa apply"
