#!/usr/bin/env bash
set -euo pipefail

version="2.1.326-reviewless (Claude Code)"
binary="${1:-${HOME}/.local/bin/claude-reviewless}"

if [[ ! -x "${binary}" ]]; then
  echo "not executable: ${binary}" >&2
  exit 1
fi

actual="$(${binary} --version)"
if [[ "${actual}" != "${version}" ]]; then
  echo "unexpected version: ${actual}" >&2
  exit 1
fi

"${binary}" --help >/dev/null
echo "verified: ${binary}"
echo "version: ${actual}"
