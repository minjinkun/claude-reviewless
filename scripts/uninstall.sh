#!/usr/bin/env bash
set -euo pipefail

version="2.1.326"
bin_dir="${CLAUDE_REVIEWLESS_BIN_DIR:-${HOME}/.local/bin}"
libexec_root="${CLAUDE_REVIEWLESS_LIBEXEC_DIR:-${HOME}/.local/libexec}"
entrypoint="${bin_dir}/claude-reviewless"
version_dir="${libexec_root}/claude-reviewless-v${version}"

if [[ -L "${entrypoint}" ]]; then
  rm -- "${entrypoint}"
fi

if [[ -f "${version_dir}/claude-reviewless" ]]; then
  rm -- "${version_dir}/claude-reviewless"
fi

if [[ -d "${version_dir}" ]]; then
  rmdir -- "${version_dir}" 2>/dev/null || true
fi

echo "removed claude-reviewless ${version}"
