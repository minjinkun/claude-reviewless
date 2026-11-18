#!/usr/bin/env bash
set -euo pipefail

binary="${1:-${HOME}/.local/bin/crack}"

if [[ ! -x "${binary}" ]]; then
  echo "not executable: ${binary}" >&2
  exit 1
fi

actual="$(${binary} --version)"
if [[ ! "${actual}" =~ ^[0-9]+\.[0-9]+\.[0-9]+([-+][^[:space:]]+)?-reviewless\ \(Claude\ Code\)$ ]]; then
  echo "unexpected version: ${actual}" >&2
  exit 1
fi

"${binary}" --help >/dev/null
echo "verified: ${binary}"
echo "version: ${actual}"
