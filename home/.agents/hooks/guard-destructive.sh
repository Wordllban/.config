#!/usr/bin/env bash
# Ask before destructive shell / gh / acli commands.
# Works for Claude Code PreToolUse and Cursor beforeShellExecution (stdin JSON).

set -euo pipefail

input=$(cat)
command=$(printf '%s' "$input" | jq -r '.tool_input.command // .command // empty')
cwd=$(printf '%s' "$input" | jq -r '.cwd // empty')

is_claude=false
if printf '%s' "$input" | jq -e 'has("tool_input")' >/dev/null 2>&1; then
  is_claude=true
fi

allow() {
  if [[ "$is_claude" == true ]]; then
    exit 0
  fi
  # Cursor failClosed treats empty stdout as failure; emit an explicit allow.
  jq -n '{ permission: "allow" }'
  exit 0
}

if [[ -z "$command" ]]; then
  allow
fi

is_destructive() {
  local cmd=$1
  local pattern

  # Keep this list the single source of truth for hard ask guards. Settings must
  # not repeat rm rules: an ask rule there would override the temp-folder allow.
  local patterns=(
    'rm[[:space:]]+(-[[:alnum:]]*r[[:alnum:]]*f|-[[:alnum:]]*f[[:alnum:]]*r)'
    'git[[:space:]]+push([[:space:]]+[^;&|]*)?[[:space:]](--force-with-lease|--force|-f)([[:space:]]|$)'
    'git[[:space:]]+worktree[[:space:]]+remove([[:space:]]+[^;&|]*)?[[:space:]](--force|-f)([[:space:]]|$)'
    'git[[:space:]]+reset[[:space:]]+--hard'
    'git[[:space:]]+clean[[:space:]]+-[[:alnum:]]*f'
    'gh[[:space:]]+repo[[:space:]]+(delete|archive|rename)([[:space:]]|$)'
    'gh[[:space:]]+secret[[:space:]]+(set|delete)([[:space:]]|$)'
    'gh[[:space:]]+variable[[:space:]]+delete([[:space:]]|$)'
    'gh[[:space:]]+release[[:space:]]+delete([[:space:]]|$)'
    'gh[[:space:]]+gist[[:space:]]+delete([[:space:]]|$)'
    'gh[[:space:]]+issue[[:space:]]+delete([[:space:]]|$)'
    'gh[[:space:]]+cache[[:space:]]+delete([[:space:]]|$)'
    'gh[[:space:]]+run[[:space:]]+delete([[:space:]]|$)'
    'gh[[:space:]]+(ssh-key|gpg-key|deploy-key)[[:space:]]+delete([[:space:]]|$)'
    'gh[[:space:]]+auth[[:space:]]+logout([[:space:]]|$)'
    'gh[[:space:]]+(project|label)[[:space:]]+delete([[:space:]]|$)'
    'gh[[:space:]]+workflow[[:space:]]+disable([[:space:]]|$)'
    'acli[[:space:]].*\b(delete|deactivate|remove)\b'
  )

  for pattern in "${patterns[@]}"; do
    if printf '%s' "$cmd" | grep -Eiq -- "$pattern"; then
      return 0
    fi
  done
  return 1
}

force_allow() {
  if [[ "$is_claude" == true ]]; then
    jq -n '{
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "allow",
        permissionDecisionReason: "Removing local temp files"
      }
    }'
    exit 0
  fi
  allow
}

# Plain `rm` whose targets all sit inside a local temp folder (temp, tmp, .temp,
# .tmp, optionally under .claude/). Anything else, including compound commands,
# quoting, absolute paths, `..` and symlinked temp folders, falls through.
is_temp_rm() {
  local cmd=$1 arg dir has_target=false
  local -a args
  local base=${cwd:-$PWD}
  [[ "$cmd" == *$'\n'* || "$cmd" =~ [\;\&\|\<\>\$\`\(\)\{\}\"\'\\] ]] && return 1
  read -ra args <<<"$cmd"
  [[ "${args[0]:-}" == rm ]] || return 1

  for arg in "${args[@]:1}"; do
    if [[ "$arg" =~ ^-[rRfvdi]+$ || "$arg" == -- ]]; then
      continue
    fi
    [[ "$arg" =~ ^(\./)?((\.claude/)?\.?te?mp)(/.*)?$ ]] || return 1
    [[ "/$arg/" == */../* ]] && return 1
    dir=${BASH_REMATCH[2]}
    [[ -L "$base/.claude" || -L "$base/$dir" ]] && return 1
    has_target=true
  done
  [[ "$has_target" == true ]]
}

if is_temp_rm "$command"; then
  force_allow
fi

if ! is_destructive "$command"; then
  allow
fi

reason='Destructive command requires approval'

if [[ "$is_claude" == true ]]; then
  jq -n \
    --arg reason "$reason" \
    '{
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "ask",
        permissionDecisionReason: $reason
      }
    }'
else
  jq -n \
    --arg reason "$reason" \
    '{
      permission: "ask",
      user_message: $reason,
      agent_message: $reason
    }'
fi
