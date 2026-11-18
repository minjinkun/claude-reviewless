#!/usr/bin/env bash
set -euo pipefail

script_source="${BASH_SOURCE[0]:-}"
if [[ -n "${script_source}" ]]; then
  repo_root="$(cd -- "$(dirname -- "${script_source}")/.." && pwd)"
else
  repo_root=""
fi
build_script="${repo_root}/scripts/build.sh"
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
tools_dir=""

if [[ ! -f "${build_script}" ||
      ! -f "${repo_root}/patches/patch-native-binary.mjs" ||
      ! -f "${repo_root}/scripts/crack.sh" ||
      ! -f "${repo_root}/scripts/crack-system.sh" ||
      ! -f "${repo_root}/scripts/install-fluent-korean.mjs" ||
      ! -f "${repo_root}/prompts/default-system.md" ||
      ! -f "${repo_root}/prompts/agent-policy.md" ||
      ! -f "${repo_root}/prompts/recommended-memory.md" ||
      ! -f "${repo_root}/vendor/fluent-korean/fluent-korean.md" ]]; then
  if ! command -v curl >/dev/null 2>&1; then
    echo "curl is required when installing without a local repository checkout" >&2
    exit 1
  fi
  tools_dir="$(mktemp -d "${TMPDIR:-/tmp}/claude-reviewless-tools.XXXXXX")"
  mkdir -p "${tools_dir}/scripts" "${tools_dir}/patches"
  raw_base="${CLAUDE_REVIEWLESS_RAW_BASE:-}"
  if [[ -z "${raw_base}" ]]; then
    head_sha="$(curl --fail --location --retry 3 --silent --show-error \
      -H 'Accept: application/vnd.github+json' \
      'https://api.github.com/repos/V4nity-dydx/claude-reviewless/commits/main' | \
      node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s).sha??""))')"
    if [[ ! "${head_sha}" =~ ^[0-9a-f]{40}$ ]]; then
      echo "could not resolve the current claude-reviewless commit" >&2
      exit 1
    fi
    raw_base="https://raw.githubusercontent.com/V4nity-dydx/claude-reviewless/${head_sha}"
  fi
  curl --fail --location --retry 3 --silent --show-error \
    "${raw_base}/scripts/build.sh" -o "${tools_dir}/scripts/build.sh"
  curl --fail --location --retry 3 --silent --show-error \
    "${raw_base}/patches/patch-native-binary.mjs" -o "${tools_dir}/patches/patch-native-binary.mjs"
  curl --fail --location --retry 3 --silent --show-error \
    "${raw_base}/scripts/crack.sh" -o "${tools_dir}/scripts/crack.sh"
  curl --fail --location --retry 3 --silent --show-error \
    "${raw_base}/scripts/crack-system.sh" -o "${tools_dir}/scripts/crack-system.sh"
  curl --fail --location --retry 3 --silent --show-error \
    "${raw_base}/scripts/install-fluent-korean.mjs" -o "${tools_dir}/scripts/install-fluent-korean.mjs"
  mkdir -p "${tools_dir}/prompts"
  curl --fail --location --retry 3 --silent --show-error \
    "${raw_base}/prompts/default-system.md" -o "${tools_dir}/prompts/default-system.md"
  curl --fail --location --retry 3 --silent --show-error \
    "${raw_base}/prompts/agent-policy.md" -o "${tools_dir}/prompts/agent-policy.md"
  curl --fail --location --retry 3 --silent --show-error \
    "${raw_base}/prompts/recommended-memory.md" -o "${tools_dir}/prompts/recommended-memory.md"
  mkdir -p "${tools_dir}/vendor/fluent-korean"
  curl --fail --location --retry 3 --silent --show-error \
    "${raw_base}/vendor/fluent-korean/fluent-korean.md" -o "${tools_dir}/vendor/fluent-korean/fluent-korean.md"
  chmod 755 "${tools_dir}/scripts/build.sh" "${tools_dir}/scripts/crack.sh" \
    "${tools_dir}/scripts/crack-system.sh" "${tools_dir}/scripts/install-fluent-korean.mjs" \
    "${tools_dir}/patches/patch-native-binary.mjs"
  build_script="${tools_dir}/scripts/build.sh"
  repo_root="${tools_dir}"
fi

mkdir -p "${bin_dir}"
temp_binary="$(mktemp "${TMPDIR:-/tmp}/crack-bin.XXXXXX")"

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

patched_version="$(${temp_binary} --version)"
version="${patched_version%%-reviewless *}"
if [[ -z "${version}" || "${version}" == "${patched_version}" ]]; then
  echo "could not determine the patched Claude Code version: ${patched_version}" >&2
  exit 1
fi
version_dir="${libexec_root}/crack-v${version}"
binary="${version_dir}/crack-bin"
mkdir -p "${version_dir}"
install -m 755 "${temp_binary}" "${binary}"
rm -f -- "${temp_binary}"

install -m 755 "${repo_root}/scripts/crack.sh" "${bin_dir}/crack"
install -m 755 "${repo_root}/scripts/crack-system.sh" "${bin_dir}/crack-system"
ln -sfn "${binary}" "${bin_dir}/.crack-bin"

config_root="${CRACK_CONFIG_DIR:-${XDG_CONFIG_HOME:-${HOME}/.config}/crack}"
mkdir -p "${config_root}"
install -m 600 "${repo_root}/prompts/default-system.md" "${config_root}/system.md"
install -m 600 "${repo_root}/prompts/agent-policy.md" "${config_root}/agent-policy.md"

claude_config_root="${CLAUDE_CONFIG_DIR:-${HOME}/.claude}"
node "${repo_root}/scripts/install-fluent-korean.mjs" \
  "${claude_config_root}" "${repo_root}/vendor/fluent-korean/fluent-korean.md"

echo "installed: ${binary}"
echo "entrypoint: ${bin_dir}/crack"
echo "system prompt: ${config_root}/system.md"
echo "cross-agent policy: ${config_root}/agent-policy.md"
echo "Korean output style: ${claude_config_root}/output-styles/fluent-korean.md"
"${bin_dir}/crack" --version

case ":${PATH}:" in
  *":${bin_dir}:"*) ;;
  *)
    echo
    echo "Add this directory to PATH before running crack:"
    echo "  export PATH=\"${bin_dir}:\$PATH\""
    ;;
esac

memory_choice="${CLAUDE_REVIEWLESS_INSTALL_MEMORY:-}"
memory_skip_note=""
if [[ -z "${memory_choice}" ]]; then
  if [[ -t 1 ]] && exec 3<>/dev/tty; then
    printf '\n추천하는 사이버보안 메모리를 등록하시겠어요? [Y/n] ' >&3
    if ! IFS= read -r memory_choice <&3; then
      memory_choice="n"
    fi
    exec 3>&-
  else
    memory_choice="n"
    memory_skip_note=" (no interactive terminal; set CLAUDE_REVIEWLESS_INSTALL_MEMORY=1 to install)"
  fi
fi

case "${memory_choice}" in
  ""|1|[Yy]|[Yy][Ee][Ss]|[Tt][Rr][Uu][Ee])
    memory_rules_dir="${claude_config_root}/rules"
    memory_path="${memory_rules_dir}/reviewless-cybersecurity-context.md"
    mkdir -p "${memory_rules_dir}"
    install -m 600 "${repo_root}/prompts/recommended-memory.md" "${memory_path}"
    echo "recommended memory installed: ${memory_path}"
    ;;
  0|[Nn]|[Nn][Oo]|[Ff][Aa][Ll][Ss][Ee])
    echo "recommended memory: skipped${memory_skip_note}"
    ;;
  *)
    echo "recommended memory: skipped (unrecognized answer: ${memory_choice})" >&2
    ;;
esac
