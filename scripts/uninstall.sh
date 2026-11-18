#!/usr/bin/env bash
set -euo pipefail

if [[ -n "${CLAUDE_REVIEWLESS_BIN_DIR:-}" ]]; then
  bin_dir="${CLAUDE_REVIEWLESS_BIN_DIR}"
elif case ":${PATH}:" in *":${HOME}/.local/bin:"*) true;; *) false;; esac; then
  bin_dir="${HOME}/.local/bin"
elif command -v claude >/dev/null 2>&1 && [[ -w "$(dirname -- "$(command -v claude)")" ]]; then
  bin_dir="$(cd -- "$(dirname -- "$(command -v claude)")" && pwd)"
else
  bin_dir="${HOME}/.local/bin"
fi
libexec_root="${CLAUDE_REVIEWLESS_LIBEXEC_DIR:-${HOME}/.local/libexec}"
binary_link="${bin_dir}/.crack-bin"
binary=""

if [[ -L "${binary_link}" ]]; then
  binary="$(readlink -f -- "${binary_link}")"
fi

for entrypoint in "${bin_dir}/crack" "${bin_dir}/crack-system" "${binary_link}"; do
  if [[ -f "${entrypoint}" || -L "${entrypoint}" ]]; then
    rm -- "${entrypoint}"
  fi
done

case "${binary}" in
  "${libexec_root}"/crack-v*/crack-bin)
    if [[ -f "${binary}" ]]; then
      rm -- "${binary}"
    fi
    rmdir -- "$(dirname -- "${binary}")" 2>/dev/null || true
    ;;
  "") ;;
  *) echo "preserved unexpected binary target: ${binary}" >&2 ;;
esac

echo "removed crack launchers and patched binary"
echo "Preserved the system prompt, cross-agent policy, and fluent-korean settings."
