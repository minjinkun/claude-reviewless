#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
binary="${CRACK_BINARY:-${script_dir}/.crack-bin}"
config_root="${CRACK_CONFIG_DIR:-${XDG_CONFIG_HOME:-${HOME}/.config}/crack}"
prompt_file="${CRACK_SYSTEM_FILE:-${config_root}/system.md}"
agent_prompt_file="${CRACK_AGENT_SYSTEM_FILE:-${config_root}/agent-policy.md}"

if [[ ! -x "${binary}" ]]; then
  echo "crack binary was not found: ${binary}" >&2
  exit 1
fi

if [[ -s "${prompt_file}" ]]; then
  CRACK_SYSTEM_PROMPT="$(<"${prompt_file}")"
  export CRACK_SYSTEM_PROMPT
else
  unset CRACK_SYSTEM_PROMPT || true
fi

if [[ -s "${agent_prompt_file}" ]]; then
  CRACK_AGENT_PROMPT="$(<"${agent_prompt_file}")"
  export CRACK_AGENT_PROMPT
else
  unset CRACK_AGENT_PROMPT || true
fi

# Never let Claude Code synthesize a user/isMeta companion turn after a
# server-side refusal or switch away from the user's selected model. The
# server stop still ends that response; the CLI remains open for real input.
export CLAUDE_CODE_DISABLE_REFUSAL_RETRY=1
export CLAUDE_CODE_NO_MODEL_FALLBACK=1
export CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK=1
export CLAUDE_CODE_DISABLE_MODEL_ACCESS_FALLBACK=1

yolo="${CRACK_YOLO:-1}"
explicit_permission_mode=0
forward_args=()
for argument in "$@"; do
  case "${argument}" in
    --no-crack-yolo)
      yolo=0
      ;;
    --dangerously-skip-permissions|--allow-dangerously-skip-permissions|--restricted|--permission-mode|--permission-mode=*)
      explicit_permission_mode=1
      forward_args+=("${argument}")
      ;;
    --help|-h|--version|help|version)
      yolo=0
      forward_args+=("${argument}")
      ;;
    *)
      forward_args+=("${argument}")
      ;;
  esac
done

if [[ "${yolo}" != "0" && "${yolo}" != "false" && "${explicit_permission_mode}" == "0" ]]; then
  forward_args=(--dangerously-skip-permissions "${forward_args[@]}")
fi

exec "${binary}" "${forward_args[@]}"
