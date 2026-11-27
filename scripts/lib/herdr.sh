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
