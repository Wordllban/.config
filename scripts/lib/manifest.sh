# Allowlist mapping repository files to home-directory destinations.
# Source only; do not execute.

case "$(uname -s)" in
  Darwin)
    DOTFILES_CURSOR_USER_DIR="$HOME/Library/Application Support/Cursor/User"
    DOTFILES_ORCA_USER_DIR="$HOME/Library/Application Support/orca"
    ;;
  Linux)
    DOTFILES_CURSOR_USER_DIR="${XDG_CONFIG_HOME:-"$HOME/.config"}/Cursor/User"
    DOTFILES_ORCA_USER_DIR="${XDG_CONFIG_HOME:-"$HOME/.config"}/orca"
    ;;
  *)
    printf 'Unsupported operating system: %s\n' "$(uname -s)" >&2
    return 1 2>/dev/null || exit 1
    ;;
esac

dotfiles_manifest() {
  printf '%s|%s\n' \
    'home/AGENTS.md' "$HOME/AGENTS.md" \
    'home/.config/wezterm/wezterm.lua' "$HOME/.wezterm.lua" \
    'home/.config/herdr/config.toml' "$HOME/.config/herdr/config.toml" \
    'home/.agents/hooks/guard-destructive.sh' "$HOME/.agents/hooks/guard-destructive.sh" \
    'home/.agents/hooks/guard-destructive.sh' "$HOME/.cursor/hooks/guard-destructive.sh" \
    'home/.claude/CLAUDE.md' "$HOME/.claude/CLAUDE.md" \
    'home/.claude/settings.json' "$HOME/.claude/settings.json" \
    'home/.claude/statusline.sh' "$HOME/.claude/statusline.sh" \
    'home/.agents/skills/recaper/SKILL.md' "$HOME/.claude/skills/recaper/SKILL.md" \
    'home/.agents/skills/recaper/SKILL.md' "$HOME/.cursor/skills/recaper/SKILL.md" \
    'home/.agents/skills/signoff/SKILL.md' "$HOME/.claude/skills/signoff/SKILL.md" \
    'home/.agents/skills/signoff/SKILL.md' "$HOME/.cursor/skills/signoff/SKILL.md" \
    'home/.agents/skills/rules/SKILL.md' "$HOME/.claude/skills/rules/SKILL.md" \
    'home/.agents/skills/rules/SKILL.md' "$HOME/.cursor/skills/rules/SKILL.md" \
    'home/.cursor/hooks.json' "$HOME/.cursor/hooks.json" \
    'home/.cursor/permissions.json' "$HOME/.cursor/permissions.json" \
    'home/.cursor/settings.json' "$DOTFILES_CURSOR_USER_DIR/settings.json" \
    'home/.cursor/keybindings.json' "$DOTFILES_CURSOR_USER_DIR/keybindings.json" \
    'home/.orca/keybindings.json' "$HOME/.orca/keybindings.json"

  # Herdr desktop app: every file kept under home/.config/herdr-app is part of the
  # allowlist, so new mods only need adding to the repository.
  local herdr_app_file
  while IFS= read -r -d '' herdr_app_file; do
    herdr_app_file=${herdr_app_file#"$REPO_ROOT"/}
    printf '%s|%s\n' "$herdr_app_file" "$HOME/.config/herdr-app/${herdr_app_file#home/.config/herdr-app/}"
  done < <(find "$REPO_ROOT/home/.config/herdr-app" -type f ! -name '.DS_Store' -print0 | sort -z)
}
