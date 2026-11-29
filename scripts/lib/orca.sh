# Orca helpers for setup.sh and update.sh.
# Source only; do not execute.

orca_preferences_relative_path=home/.orca/preferences.json
orca_plugins_relative_path=home/.orca/plugins.txt

# Orca's terminals have the CLI on PATH; outside them only the app bundle may have it.
orca_cli() {
  local bundled=/Applications/Orca.app/Contents/Resources/bin/orca

  if command -v orca >/dev/null 2>&1; then
    command -v orca
  elif [[ -x "$bundled" ]]; then
    printf '%s\n' "$bundled"
  else
    return 1
  fi
}

orca_preferences_tool() {
  python3 -I "$LIB_DIR/orca_preferences.py" "$@"
}

# Plugins that ship inside Orca need no install; development folders belong to one machine.
orca_installed_plugins() {
  local cli=$1

  "$cli" plugin list --json 2>/dev/null |
    jq -r '.result.plugins[] | select(.bundled != true and .isDev != true) | .pluginKey'
}

orca_refresh_preferences() {
  local generated message status

  if ! command -v python3 >/dev/null 2>&1; then
    ui_warn "Skipping Orca preferences: python3 not found"
    return
  fi

  generated=$(mktemp)
  if message=$(orca_preferences_tool export "$DOTFILES_ORCA_USER_DIR" 2>&1 >"$generated"); then
    files_publish_generated "$generated" "$orca_preferences_relative_path"
    return
  else
    status=$?
  fi
  rm -f -- "$generated"

  if ((status == 2)); then
    ui_skip "No Orca profile on this machine"
  else
    ui_fail "Could not read Orca preferences"
    ui_detail "$message"
    common_mark_error
  fi
}

orca_refresh_plugins() {
  local cli generated installed

  if ! cli=$(orca_cli); then
    ui_warn "Skipping Orca plugins list: orca CLI not found"
    return
  fi

  if ! command -v jq >/dev/null 2>&1; then
    ui_warn "Skipping Orca plugins list: jq not found"
    return
  fi

  ui_spin_start "Reading installed plugins…"
  if ! installed=$(orca_installed_plugins "$cli"); then
    ui_spin_stop
    ui_warn "Skipping Orca plugins list: Orca did not answer (is it running?)"
    return
  fi
  ui_spin_stop

  generated=$(mktemp)
  {
    printf '%s\n' \
      '# Orca plugins managed by scripts/setup.sh (one catalog id per line).' \
      '# Refresh with: ./scripts/update.sh'
    printf '%s\n' "$installed" | LC_ALL=C sort -u
  } >"$generated"
  files_publish_generated "$generated" "$orca_plugins_relative_path"
}

orca_install_plugins() {
  local list="$REPO_ROOT/$orca_plugins_relative_path"
  local cli installed plugin status

  if [[ ! -f "$list" ]]; then
    ui_warn "Skipping Orca plugins: missing $orca_plugins_relative_path"
    return
  fi

  if ! cli=$(orca_cli); then
    ui_warn "Skipping Orca plugins: orca CLI not found"
    return
  fi

  if ! command -v jq >/dev/null 2>&1; then
    ui_warn "Skipping Orca plugins: jq not found"
    return
  fi

  ui_spin_start "Reading installed plugins…"
  if ! installed=$(orca_installed_plugins "$cli"); then
    ui_spin_stop
    ui_warn "Skipping Orca plugins: Orca did not answer (start it and run setup again)"
    return
  fi
  ui_spin_stop

  # Read the list on FD 3 so the orca CLI cannot drain it via stdin
  while IFS= read -r plugin <&3 || [[ -n "$plugin" ]]; do
    [[ -z "$plugin" || "$plugin" == \#* ]] && continue

    if printf '%s\n' "$installed" | grep -Fxq -- "$plugin"; then
      ui_skip "$plugin"
      continue
    fi

    if [[ "$dry_run" == true ]]; then
      ui_ok "Would install  $plugin"
      continue
    fi

    ui_spin_start "Installing ${plugin}…"
    status=0
    "$cli" plugin install "$plugin" </dev/null >/dev/null 2>&1 || status=$?
    if ((status == 0)); then
      ui_spin_ok "Installed  $plugin"
    elif ((status == 3)); then
      # A plugin that runs code is only installed once its access is approved by hand.
      ui_spin_stop
      ui_warn "Needs your approval  $plugin"
      ui_detail "Review its access with: orca plugin install $plugin"
    else
      ui_spin_fail "Failed to install  $plugin"
      common_mark_error
    fi
  done 3< "$list"
}

# Orca keeps preferences in memory while it runs, so they are only written while it is quit.
orca_apply_preferences() {
  local preferences="$REPO_ROOT/$orca_preferences_relative_path"
  local backup="$files_backup_root/${DOTFILES_ORCA_USER_DIR#"$HOME"/}/profile-state.db"
  local arguments=(apply)
  local changed cli status

  if [[ ! -f "$preferences" ]]; then
    ui_warn "Skipping Orca preferences: missing $orca_preferences_relative_path"
    return
  fi

  if ! cli=$(orca_cli) || ! command -v jq >/dev/null 2>&1 || ! command -v python3 >/dev/null 2>&1; then
    ui_fail "Orca preferences need the orca CLI, jq and python3"
    common_mark_error
    return
  fi

  if ! "$cli" status --json 2>/dev/null |
    jq -e '.result.app.running == false and .result.runtime.reachable == false' >/dev/null; then
    ui_fail "Orca must be quit before its preferences are written"
    ui_detail "Quit Orca, then run: scripts/setup.sh --orca"
    common_mark_error
    return
  fi

  if [[ "$dry_run" == true ]]; then
    arguments+=(--dry-run)
  else
    arguments+=(--backup "$backup")
  fi

  if changed=$(orca_preferences_tool "${arguments[@]}" "$DOTFILES_ORCA_USER_DIR" "$preferences" 2>&1); then
    if [[ "$changed" == unchanged ]]; then
      ui_skip "Already current  Orca preferences"
    elif [[ "$dry_run" == true ]]; then
      ui_ok "Would update  Orca preferences  (${changed//,/, })"
    else
      ui_ok "Updated  Orca preferences  (${changed//,/, })"
      ui_detail "Backup → $(ui_path "$backup")"
    fi
    return
  else
    status=$?
  fi

  if ((status == 2)); then
    ui_warn "No Orca profile yet: start Orca once, quit it, and run setup --orca again"
  else
    ui_fail "Could not write Orca preferences"
    ui_detail "$changed"
    common_mark_error
  fi
}
