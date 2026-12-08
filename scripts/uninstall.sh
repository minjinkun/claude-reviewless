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
versions_link="${bin_dir}/.crack-versions"

for entrypoint in "${bin_dir}/crack" "${bin_dir}/crack-system" "${bin_dir}/crack-work" "${bin_dir}/crack-work-benchmark" "${bin_dir}/crack-adaptive" "${bin_dir}/crack-auto" "${bin_dir}/crack-general" "${bin_dir}/crack-general.mjs" "${bin_dir}/semantic-shard-worker.mjs" "${bin_dir}/semantic-materializer.mjs" "${binary_link}" "${versions_link}"; do
  if [[ -f "${entrypoint}" || -L "${entrypoint}" ]]; then
    rm -- "${entrypoint}"
  fi
done

general_runtime="${bin_dir}/general"
if [[ -d "${general_runtime}" && ! -L "${general_runtime}" ]]; then
  for general_module in common artifact-store dag-executor planner task-ir verifier-registry workspace; do
    if [[ -f "${general_runtime}/${general_module}.mjs" ]]; then
      rm -- "${general_runtime}/${general_module}.mjs"
    fi
  done
  rmdir -- "${general_runtime}" 2>/dev/null || true
fi

shopt -s nullglob
version_directories=("${libexec_root}"/crack-v*)
shopt -u nullglob
for version_directory in "${version_directories[@]}"; do
  version_name="$(basename -- "${version_directory}")"
  if [[ ! "${version_name}" =~ ^crack-v[0-9]+\.[0-9]+\.[0-9]+([-+][A-Za-z0-9._-]+)?$ ]]; then
    echo "preserved unexpected version directory: ${version_directory}" >&2
    continue
  fi
  binary="${version_directory}/crack-bin"
  if [[ -f "${binary}" ]]; then
    rm -- "${binary}"
  fi
  rmdir -- "${version_directory}" 2>/dev/null || true
done

echo "removed crack launchers and installed patched binaries"
echo "Preserved the system prompt, cross-agent policy, and fluent-korean settings."
