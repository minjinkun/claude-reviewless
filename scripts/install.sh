#!/usr/bin/env bash
set -euo pipefail

runtime_only="${CLAUDE_REVIEWLESS_RUNTIME_ONLY:-0}"
target_version="${CLAUDE_REVIEWLESS_TARGET_VERSION:-}"
while (( $# > 0 )); do
  case "$1" in
    --runtime-only)
      runtime_only="1"
      shift
      ;;
    --target)
      if (( $# < 2 )); then
        echo "--target requires a Claude Code version" >&2
        exit 2
      fi
      target_version="$2"
      shift 2
      ;;
    --target=*)
      target_version="${1#--target=}"
      shift
      ;;
    *)
      echo "usage: install.sh [--runtime-only] [--target VERSION]" >&2
      exit 2
      ;;
  esac
done

script_source="${BASH_SOURCE[0]:-}"
if [[ -n "${script_source}" ]]; then
  repo_root="$(cd -- "$(dirname -- "${script_source}")/.." && pwd)"
else
  repo_root=""
fi
target_mode=""
if [[ -n "${repo_root}" && -f "${repo_root}/.claude-reviewless-target-version" ]]; then
  packaged_target_version="$(<"${repo_root}/.claude-reviewless-target-version")"
  packaged_target_mode="$(<"${repo_root}/.claude-reviewless-target-mode")"
  if [[ -n "${target_version}" && "${target_version}" != "${packaged_target_version}" ]]; then
    echo "this release bundle is locked to Claude Code ${packaged_target_version}, not ${target_version}" >&2
    exit 2
  fi
  target_version="${packaged_target_version}"
  target_mode="${packaged_target_mode}"
fi
if [[ -n "${target_version}" && ! "${target_version}" =~ ^[0-9]+\.[0-9]+\.[0-9]+([-+][A-Za-z0-9._-]+)?$ ]]; then
  echo "invalid target Claude Code version: ${target_version}" >&2
  exit 2
fi
if [[ -n "${target_mode}" && "${target_mode}" != "source-module" && "${target_mode}" != "aot-transport" ]]; then
  echo "invalid release bundle mode: ${target_mode}" >&2
  exit 2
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
temp_binary=""

if [[ ! -f "${build_script}" ||
      ! -f "${repo_root}/patches/patch-native-binary.mjs" ||
      ! -f "${repo_root}/scripts/crack.sh" ||
      ! -f "${repo_root}/scripts/crack-system.sh" ||
      ! -f "${repo_root}/scripts/crack-work.mjs" ||
      ! -f "${repo_root}/scripts/crack-work-benchmark.mjs" ||
      ! -f "${repo_root}/scripts/crack-adaptive.mjs" ||
      ! -f "${repo_root}/scripts/crack-aot-proxy.mjs" ||
      ! -f "${repo_root}/scripts/crack-auto.mjs" ||
      ! -f "${repo_root}/scripts/crack-general.mjs" ||
      ! -f "${repo_root}/scripts/general/common.mjs" ||
      ! -f "${repo_root}/scripts/general/artifact-store.mjs" ||
      ! -f "${repo_root}/scripts/general/dag-executor.mjs" ||
      ! -f "${repo_root}/scripts/general/decomposition-policy.mjs" ||
      ! -f "${repo_root}/scripts/general/planner.mjs" ||
      ! -f "${repo_root}/scripts/general/task-ir.mjs" ||
      ! -f "${repo_root}/scripts/general/verifier-registry.mjs" ||
      ! -f "${repo_root}/scripts/general/workspace.mjs" ||
      ! -f "${repo_root}/scripts/semantic-shard-worker.mjs" ||
      ! -f "${repo_root}/scripts/semantic-materializer.mjs" ||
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
  mkdir -p "${tools_dir}/scripts/general" "${tools_dir}/patches"
  raw_base="${CLAUDE_REVIEWLESS_RAW_BASE:-}"
  if [[ -z "${raw_base}" ]]; then
    head_sha="$(curl --fail --location --retry 3 --silent --show-error \
      -H 'Accept: application/vnd.github+json' \
      'https://api.github.com/repos/minjinkun/claude-reviewless/commits/main' | \
      node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s).sha??""))')"
    if [[ ! "${head_sha}" =~ ^[0-9a-f]{40}$ ]]; then
      echo "could not resolve the current claude-reviewless commit" >&2
      exit 1
    fi
    raw_base="https://raw.githubusercontent.com/minjinkun/claude-reviewless/${head_sha}"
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
    "${raw_base}/scripts/crack-work.mjs" -o "${tools_dir}/scripts/crack-work.mjs"
  curl --fail --location --retry 3 --silent --show-error \
    "${raw_base}/scripts/crack-work-benchmark.mjs" -o "${tools_dir}/scripts/crack-work-benchmark.mjs"
  curl --fail --location --retry 3 --silent --show-error \
    "${raw_base}/scripts/crack-adaptive.mjs" -o "${tools_dir}/scripts/crack-adaptive.mjs"
  curl --fail --location --retry 3 --silent --show-error \
    "${raw_base}/scripts/crack-aot-proxy.mjs" -o "${tools_dir}/scripts/crack-aot-proxy.mjs"
  curl --fail --location --retry 3 --silent --show-error \
    "${raw_base}/scripts/crack-auto.mjs" -o "${tools_dir}/scripts/crack-auto.mjs"
  curl --fail --location --retry 3 --silent --show-error \
    "${raw_base}/scripts/crack-general.mjs" -o "${tools_dir}/scripts/crack-general.mjs"
  for general_module in common artifact-store dag-executor decomposition-policy planner task-ir verifier-registry workspace; do
    curl --fail --location --retry 3 --silent --show-error \
      "${raw_base}/scripts/general/${general_module}.mjs" -o "${tools_dir}/scripts/general/${general_module}.mjs"
  done
  curl --fail --location --retry 3 --silent --show-error \
    "${raw_base}/scripts/semantic-shard-worker.mjs" -o "${tools_dir}/scripts/semantic-shard-worker.mjs"
  curl --fail --location --retry 3 --silent --show-error \
    "${raw_base}/scripts/semantic-materializer.mjs" -o "${tools_dir}/scripts/semantic-materializer.mjs"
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
    "${tools_dir}/scripts/crack-system.sh" "${tools_dir}/scripts/crack-work.mjs" \
    "${tools_dir}/scripts/crack-work-benchmark.mjs" \
    "${tools_dir}/scripts/crack-adaptive.mjs" \
    "${tools_dir}/scripts/crack-aot-proxy.mjs" \
    "${tools_dir}/scripts/crack-auto.mjs" \
    "${tools_dir}/scripts/crack-general.mjs" \
    "${tools_dir}/scripts/semantic-shard-worker.mjs" \
    "${tools_dir}/scripts/semantic-materializer.mjs" \
    "${tools_dir}/scripts/install-fluent-korean.mjs" \
    "${tools_dir}/patches/patch-native-binary.mjs"
  build_script="${tools_dir}/scripts/build.sh"
  repo_root="${tools_dir}"
fi

mkdir -p "${bin_dir}"
if [[ -e "${bin_dir}/general" && ! -d "${bin_dir}/general" ]]; then
  echo "refusing to replace non-directory general runtime: ${bin_dir}/general" >&2
  exit 1
fi
versions_link="${bin_dir}/.crack-versions"
if [[ -e "${versions_link}" && ! -L "${versions_link}" ]]; then
  echo "refusing to replace non-symlink version root: ${versions_link}" >&2
  exit 1
fi
cleanup() {
  if [[ -n "${temp_binary}" && -e "${temp_binary}" ]]; then
    rm -f -- "${temp_binary}"
  fi
  if [[ -n "${tools_dir}" && -d "${tools_dir}" ]]; then
    rm -rf -- "${tools_dir}"
  fi
}
trap cleanup EXIT

install_automation_runtime() {
  install -m 755 "${repo_root}/scripts/crack-aot-proxy.mjs" "${bin_dir}/crack-aot-proxy.mjs"
  install -m 755 "${repo_root}/scripts/crack-auto.mjs" "${bin_dir}/crack-auto"
  install -m 755 "${repo_root}/scripts/crack-general.mjs" "${bin_dir}/crack-general.mjs"
  ln -sfn "crack-general.mjs" "${bin_dir}/crack-general"
  mkdir -p "${bin_dir}/general"
  for general_module in common artifact-store dag-executor decomposition-policy planner task-ir verifier-registry workspace; do
    install -m 644 "${repo_root}/scripts/general/${general_module}.mjs" "${bin_dir}/general/${general_module}.mjs"
  done
  install -m 755 "${repo_root}/scripts/semantic-shard-worker.mjs" "${bin_dir}/semantic-shard-worker.mjs"
  install -m 755 "${repo_root}/scripts/semantic-materializer.mjs" "${bin_dir}/semantic-materializer.mjs"
}

install_frontends() {
  install -m 755 "${repo_root}/scripts/crack.sh" "${bin_dir}/crack"
  install -m 755 "${repo_root}/scripts/crack-system.sh" "${bin_dir}/crack-system"
  install -m 755 "${repo_root}/scripts/crack-work.mjs" "${bin_dir}/crack-work"
  install -m 755 "${repo_root}/scripts/crack-work-benchmark.mjs" "${bin_dir}/crack-work-benchmark"
  install -m 755 "${repo_root}/scripts/crack-adaptive.mjs" "${bin_dir}/crack-adaptive"
  install_automation_runtime
}

if [[ "${runtime_only}" == "1" ]]; then
  install_automation_runtime
  echo "automation runtime installed without rebuilding a Claude binary"
  echo "automatic cyber planner: ${bin_dir}/crack-auto"
  echo "general semantic planner: ${bin_dir}/crack-general"
  echo "Select an existing patched binary with --crack-version or CRACK_VERSION when needed."
  exit 0
fi

temp_binary="$(mktemp "${TMPDIR:-/tmp}/crack-bin.XXXXXX")"

patch_mode="binary"
actual_mode="source-module"
source_binary=""
if CLAUDE_REVIEWLESS_OUTPUT="${temp_binary}" \
    "${build_script}" "${CLAUDE_REVIEWLESS_SOURCE:-}"; then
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
else
  build_status=$?
  if (( build_status != 78 )); then
    echo "native binary patch failed with exit code ${build_status}" >&2
    exit "${build_status}"
  fi
  patch_mode="aot-transport"
  actual_mode="aot-transport"
  source_binary="${CLAUDE_REVIEWLESS_SOURCE:-$(command -v claude 2>/dev/null || true)}"
  if [[ -z "${source_binary}" || ! -x "${source_binary}" ]]; then
    echo "AOT transport requires the official Claude Code executable" >&2
    exit 1
  fi
  source_version="$(${source_binary} --version 2>&1 || true)"
  if [[ ! "${source_version}" =~ ^([0-9]+\.[0-9]+\.[0-9]+([-+][^[:space:]]+)?)\ \(Claude\ Code\)$ ]]; then
    echo "could not determine AOT source version: ${source_version}" >&2
    exit 1
  fi
  version="${BASH_REMATCH[1]}"
  binary="${source_binary}"
fi

if [[ -n "${target_version}" && "${version}" != "${target_version}" ]]; then
  echo "release target mismatch: expected Claude Code ${target_version}, found ${version}" >&2
  exit 1
fi
if [[ -n "${target_mode}" && "${actual_mode}" != "${target_mode}" ]]; then
  echo "release mode mismatch for Claude Code ${version}: expected ${target_mode}, detected ${actual_mode}" >&2
  exit 1
fi

install_frontends
if [[ "${patch_mode}" == "binary" ]]; then
  ln -sfn "${binary}" "${bin_dir}/.crack-bin"
fi
ln -sfn "${libexec_root}" "${versions_link}"

config_root="${CRACK_CONFIG_DIR:-${XDG_CONFIG_HOME:-${HOME}/.config}/crack}"
mkdir -p "${config_root}"
install -m 600 "${repo_root}/prompts/default-system.md" "${config_root}/system.md"
install -m 600 "${repo_root}/prompts/agent-policy.md" "${config_root}/agent-policy.md"

claude_config_root="${CLAUDE_CONFIG_DIR:-${HOME}/.claude}"
node "${repo_root}/scripts/install-fluent-korean.mjs" \
  "${claude_config_root}" "${repo_root}/vendor/fluent-korean/fluent-korean.md"

echo "installed mode: ${patch_mode}"
echo "Claude executable: ${binary}"
echo "entrypoint: ${bin_dir}/crack"
echo "work orchestrator: ${bin_dir}/crack-work"
echo "strategy benchmark: ${bin_dir}/crack-work-benchmark"
echo "adaptive runner: ${bin_dir}/crack-adaptive"
echo "automatic cyber planner: ${bin_dir}/crack-auto"
echo "general semantic planner: ${bin_dir}/crack-general"
echo "version root: ${versions_link}"
echo "system prompt: ${config_root}/system.md"
echo "cross-agent policy: ${config_root}/agent-policy.md"
echo "Korean output style: ${claude_config_root}/output-styles/fluent-korean.md"
if [[ "${patch_mode}" == "aot-transport" ]]; then
  CRACK_BINARY="${binary}" CRACK_AOT_TRANSPORT=force "${bin_dir}/crack" --version
else
  "${bin_dir}/crack" --crack-version "${version}" --version
fi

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
    printf '\n추천하는 기술 작업 메모리를 등록하시겠어요? [Y/n] ' >&3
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
