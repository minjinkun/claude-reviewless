#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
source_binary="${1:-${CLAUDE_REVIEWLESS_SOURCE:-}}"

if [[ "$(uname -s)" != "Linux" || "$(uname -m)" != "x86_64" ]]; then
  echo "unsupported platform: $(uname -s) $(uname -m); expected Linux x86_64" >&2
  exit 1
fi

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js 18 or newer is required" >&2
  exit 1
fi

node_major="$(node -p 'Number(process.versions.node.split(".")[0])')"
if (( node_major < 18 )); then
  echo "Node.js 18 or newer is required; found $(node --version)" >&2
  exit 1
fi

if [[ -z "${source_binary}" ]]; then
  if ! command -v claude >/dev/null 2>&1; then
    echo "official Claude Code was not found; pass its path as the first argument" >&2
    exit 1
  fi
  source_binary="$(command -v claude)"
fi

if command -v realpath >/dev/null 2>&1; then
  source_binary="$(realpath "${source_binary}")"
fi

if [[ ! -x "${source_binary}" ]]; then
  echo "source is not an executable file: ${source_binary}" >&2
  exit 1
fi

source_version="$(${source_binary} --version 2>&1 || true)"
if [[ ! "${source_version}" =~ ^([0-9]+\.[0-9]+\.[0-9]+([-+][^[:space:]]+)?)\ \(Claude\ Code\)$ ]]; then
  echo "unsupported source version: ${source_version}" >&2
  echo "expected a native Claude Code release version" >&2
  exit 1
fi
version="${BASH_REMATCH[1]}"
echo "source version: ${version}"
output="${CLAUDE_REVIEWLESS_OUTPUT:-${repo_root}/dist/crack-v${version}-linux-x86_64}"

mkdir -p "$(dirname -- "${output}")"
node "${repo_root}/patches/patch-native-binary.mjs" "${source_binary}" "${output}"
chmod 755 "${output}"

patched_version="$(${output} --version)"
if [[ "${patched_version}" != "${version}-reviewless (Claude Code)" ]]; then
  echo "patched binary verification failed: ${patched_version}" >&2
  exit 1
fi
if ! "${output}" --help >/dev/null; then
  echo "patched binary help smoke test failed" >&2
  exit 1
fi

echo "built: ${output}"
echo "version: ${patched_version}"
