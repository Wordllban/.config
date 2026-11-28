# Herdr desktop app helpers for setup.sh.
# Source only; do not execute.

# Workspaces without their own icon use the macOS Terminal icon. It is Apple's artwork, so
# it is built from the local Terminal.app instead of being kept in this public repository.
herdr_install_terminal_icon() {
  local source=/System/Applications/Utilities/Terminal.app/Contents/Resources/Terminal.icns
  local destination="$HOME/.config/herdr-app/space-icons/_default.png"
  local display work

  display=$(ui_path "$destination")

  if [[ "$(uname -s)" != Darwin || ! -f "$source" ]]; then
    ui_skip "No macOS Terminal icon  $display"
    return
  fi

  if [[ -f "$destination" ]]; then
    ui_skip "Already present  $display"
    return
  fi

  ui_ok "Create  $display"
  if [[ "$dry_run" == true ]]; then
    return
  fi

  # macOS draws app icons inside a transparent margin, 13 of every 128 px on each side.
  # Trimming it makes the icon as large as the other workspace icons.
  work=$(mktemp -d)
  if ! { sips -s format png -Z 512 "$source" --out "$work/full.png" >/dev/null &&
    sips -c 408 408 "$work/full.png" --out "$work/trimmed.png" >/dev/null &&
    mkdir -p "$(dirname -- "$destination")" &&
    sips -Z 128 "$work/trimmed.png" --out "$destination" >/dev/null; }; then
    ui_fail "Could not create  $display"
    common_mark_error
  fi
  rm -rf -- "$work"
}

# Prints the newest Material Icon Theme extension folder installed in Cursor or VS Code.
herdr_material_icon_theme_source() {
  local folder name

  for folder in "$HOME"/.cursor/extensions/pkief.material-icon-theme-* "$HOME"/.vscode/extensions/pkief.material-icon-theme-*; do
    [[ -f "$folder/dist/material-icons.json" && -d "$folder/icons" ]] || continue
    name=${folder##*/pkief.material-icon-theme-}
    printf '%s\t%s\n' "${name%%-*}" "$folder"
  done | sort -V -k1,1 | tail -n 1 | cut -f 2-
}

# The islands Files panel draws the Material Icon Theme's icons. They are the theme's art, so
# they are copied from the installed editor extension instead of being kept in this repository.
herdr_install_material_icons() {
  local destination="$HOME/.config/herdr-app/mods/islands-files/material"
  local display source version work

  display=$(ui_path "$destination")
  source=$(herdr_material_icon_theme_source)

  if [[ -z "$source" ]]; then
    ui_skip "No Material Icon Theme in Cursor or VS Code  $display"
    return
  fi

  version=${source##*/}
  if [[ -f "$destination/.version" && "$(<"$destination/.version")" == "$version" ]]; then
    ui_skip "Already current  $display"
    return
  fi

  ui_ok "Copy $version  $display"
  if [[ "$dry_run" == true ]]; then
    return
  fi

  # Built in a hidden folder, which Herdr does not reload on, then swapped in at once.
  work="$(dirname -- "$destination")/.material.$$"
  if ! { mkdir -p "$work/dist" &&
    cp -R "$source/icons" "$work/icons" &&
    cp "$source/dist/material-icons.json" "$work/dist/" &&
    { [[ ! -f "$source/LICENSE.txt" ]] || cp "$source/LICENSE.txt" "$work/"; } &&
    printf '%s\n' "$version" >"$work/.version" &&
    rm -rf -- "$destination" &&
    mv -- "$work" "$destination"; }; then
    ui_fail "Could not copy  $display"
    common_mark_error
  fi
  rm -rf -- "$work"
}
