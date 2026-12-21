#!/usr/bin/env bash
set -euo pipefail
UUID="ultron-compositor@ultron.ai"
SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/$UUID" && pwd)"
DEST_BASE="${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions"
DEST_DIR="$DEST_BASE/$UUID"

mkdir -p "$DEST_BASE"
if [ -L "$DEST_DIR" ]; then
  rm -f "$DEST_DIR"
elif [ -d "$DEST_DIR" ]; then
  rm -rf "$DEST_DIR"
fi
ln -sfn "$SRC_DIR" "$DEST_DIR"

if command -v gsettings >/dev/null 2>&1; then
  CURRENT="$(gsettings get org.gnome.shell enabled-extensions 2>/dev/null || echo "@as []")"
  if [[ "$CURRENT" != *"'$UUID'"* ]]; then
    if [[ "$CURRENT" == "@as []" || "$CURRENT" == "[]" ]]; then
      gsettings set org.gnome.shell enabled-extensions "['$UUID']" || true
    else
      UPDATED="${CURRENT%]*}, '$UUID']"
      gsettings set org.gnome.shell enabled-extensions "$UPDATED" || true
    fi
  fi
fi

if command -v gnome-extensions >/dev/null 2>&1; then
  gnome-extensions enable "$UUID" 2>/dev/null || true
fi
echo "Installed $UUID -> $DEST_DIR"
