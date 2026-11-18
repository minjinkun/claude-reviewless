#!/usr/bin/env bash
set -euo pipefail

version="2.1.326"
script_source="${BASH_SOURCE[0]:-}"
if [[ -n "${script_source}" ]]; then
  repo_root="$(cd -- "$(dirname -- "${script_source}")/.." && pwd)"
else
  repo_root=""
fi
build_script="${repo_root}/scripts/build.sh"
bin_dir="${CLAUDE_REVIEWLESS_BIN_DIR:-${HOME}/.local/bin}"
libexec_root="${CLAUDE_REVIEWLESS_LIBEXEC_DIR:-${HOME}/.local/libexec}"
version_dir="${libexec_root}/claude-reviewless-v${version}"
binary="${version_dir}/claude-reviewless"
tools_dir=""

if [[ ! -f "${build_script}" || ! -f "${repo_root}/patches/patch-native-binary.mjs" ]]; then
  if ! command -v curl >/dev/null 2>&1; then
    echo "curl is required when installing without a local repository checkout" >&2
    exit 1
  fi
  tools_dir="$(mktemp -d "${TMPDIR:-/tmp}/claude-reviewless-tools.XXXXXX")"
  mkdir -p "${tools_dir}/scripts" "${tools_dir}/patches"
  raw_base="${CLAUDE_REVIEWLESS_RAW_BASE:-https://raw.githubusercontent.com/V4nity-dydx/claude-reviewless/main}"
  curl --fail --location --retry 3 --silent --show-error \
    "${raw_base}/scripts/build.sh" -o "${tools_dir}/scripts/build.sh"
  curl --fail --location --retry 3 --silent --show-error \
    "${raw_base}/patches/patch-native-binary.mjs" -o "${tools_dir}/patches/patch-native-binary.mjs"
  chmod 755 "${tools_dir}/scripts/build.sh" "${tools_dir}/patches/patch-native-binary.mjs"
  build_script="${tools_dir}/scripts/build.sh"
fi

mkdir -p "${version_dir}" "${bin_dir}"
temp_binary="$(mktemp "${version_dir}/claude-reviewless.tmp.XXXXXX")"

cleanup() {
  if [[ -e "${temp_binary}" ]]; then
    rm -f -- "${temp_binary}"
  fi
  if [[ -n "${tools_dir}" && -d "${tools_dir}" ]]; then
    rm -rf -- "${tools_dir}"
  fi
}
trap cleanup EXIT

CLAUDE_REVIEWLESS_OUTPUT="${temp_binary}" \
  "${build_script}" "${CLAUDE_REVIEWLESS_SOURCE:-}"

install -m 755 "${temp_binary}" "${binary}"
rm -f -- "${temp_binary}"
ln -sfn "${binary}" "${bin_dir}/claude-reviewless"

echo "installed: ${binary}"
echo "entrypoint: ${bin_dir}/claude-reviewless"
"${bin_dir}/claude-reviewless" --version

case ":${PATH}:" in
  *":${bin_dir}:"*) ;;
  *)
    echo
    echo "Add this directory to PATH before running claude-reviewless:"
    echo "  export PATH=\"${bin_dir}:\$PATH\""
    ;;
esac
