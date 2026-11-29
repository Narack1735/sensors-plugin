#!/usr/bin/env bash
# Installs (or updates) the plugin into OpenDeck's plugin folder.
set -euo pipefail
SRC="$(cd "$(dirname "$0")" && pwd)/local.lmsensors.sdPlugin"
if [[ -d "$HOME/.var/app/me.amankhanna.opendeck" ]]; then
  DEST="$HOME/.var/app/me.amankhanna.opendeck/config/opendeck/plugins"   # Flatpak
else
  DEST="${XDG_CONFIG_HOME:-$HOME/.config}/opendeck/plugins"
fi
command -v node >/dev/null || { echo "Node.js 22+ is required (install it natively, not as a Flatpak)"; exit 1; }
major=$(node -p 'process.versions.node.split(".")[0]')
(( major >= 22 )) || { echo "Node.js $major found; 22+ is required (for the built-in WebSocket client)"; exit 1; }
command -v sensors >/dev/null || echo "Note: 'sensors' not found; install lm-sensors (falling back to /sys/class/hwmon)."
mkdir -p "$DEST"
rm -rf "$DEST/local.lmsensors.sdPlugin"
cp -r "$SRC" "$DEST/"
echo "Installed to $DEST/local.lmsensors.sdPlugin. Restart OpenDeck to load it."
