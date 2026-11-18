#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
binary="${CRACK_BINARY:-${script_dir}/.crack-bin}"
config_root="${CRACK_CONFIG_DIR:-${XDG_CONFIG_HOME:-${HOME}/.config}/crack}"
prompt_file="${CRACK_SYSTEM_FILE:-${config_root}/system.md}"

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

exec "${binary}" "$@"
