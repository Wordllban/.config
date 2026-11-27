#!/usr/bin/env bash
# Download the Herdr Islands wallpapers from the Steam Workshop and extract them into
# ~/.config/herdr-app/backgrounds. They are other people's Wallpaper Engine items, so the
# repository keeps their IDs rather than the images.
#
# Usage: scripts/herdr-wallpapers.sh <steam-username>
# Needs steamcmd (brew install --cask steamcmd), python3, and a Steam account that owns
# Wallpaper Engine. Log in once interactively first: steamcmd +login <steam-username> +quit
set -euo pipefail

SCRIPT_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
WALLPAPER_ENGINE_APP=431960
ITEMS=(
  2463435445=purple-nebula-4k
  1952051571=purple-nebula
  3297318763=purple-space-4k
  1376420735=purple-space-wide
  1463004053=purple-space-blurred
  1611406045=purple-abstract-4k
)

user=${1:?usage: scripts/herdr-wallpapers.sh <steam-username>}
command -v steamcmd >/dev/null || { echo "steamcmd not found: brew install --cask steamcmd" >&2; exit 1; }

out="${HERDR_APP_HOME:-$HOME/.config/herdr-app}/backgrounds"

downloads=()
for item in "${ITEMS[@]}"; do downloads+=(+workshop_download_item "$WALLPAPER_ENGINE_APP" "${item%%=*}"); done
# Wallpaper Engine is Windows-only; its Workshop files are the same on every platform.
log=$(steamcmd +@sSteamCmdForcePlatformType windows +login "$user" "${downloads[@]}" +quit | tee /dev/stderr)

# steamcmd prints where each item went: Downloaded item <id> to "<content dir>/<id>".
content=$(sed -n 's/.*Downloaded item [0-9]* to "\(.*\)\/[0-9]*".*/\1/p' <<<"$log" | head -n 1)
[[ -n "$content" ]] || { echo "steamcmd downloaded nothing; is the login cached?" >&2; exit 1; }

mkdir -p "$out"
python3 -I "$SCRIPT_DIR/lib/wallpaper_engine.py" "$content" "$out" "${ITEMS[@]}"
