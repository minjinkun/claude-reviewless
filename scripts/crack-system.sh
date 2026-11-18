#!/usr/bin/env bash
set -euo pipefail

config_root="${CRACK_CONFIG_DIR:-${XDG_CONFIG_HOME:-${HOME}/.config}/crack}"
prompt_file="${CRACK_SYSTEM_FILE:-${config_root}/system.md}"
mkdir -p "$(dirname -- "${prompt_file}")"
touch "${prompt_file}"
chmod 600 "${prompt_file}"

if [[ -n "${VISUAL:-}" ]]; then
  read -r -a editor <<< "${VISUAL}"
  "${editor[@]}" "${prompt_file}"
elif [[ -n "${EDITOR:-}" ]]; then
  read -r -a editor <<< "${EDITOR}"
  "${editor[@]}" "${prompt_file}"
elif command -v code >/dev/null 2>&1; then
  code --wait "${prompt_file}"
elif command -v nano >/dev/null 2>&1; then
  nano "${prompt_file}"
else
  vi "${prompt_file}"
fi

echo "saved: ${prompt_file}"
echo "The new built-in system block will be used the next time crack starts."
