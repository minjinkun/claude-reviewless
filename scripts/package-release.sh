#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
repo_root="$(cd -- "${script_dir}/.." && pwd)"
tools_version="$("${repo_root}/scripts/crack-work.mjs" --version)"
output_dir="${1:-${repo_root}/dist}"
staging_root="$(mktemp -d "${TMPDIR:-/tmp}/claude-reviewless-package.XXXXXX")"
targets=(
  "2.1.337:source-module"
  "2.1.339:aot-transport"
)

cleanup() {
  rm -rf -- "${staging_root}"
}
trap cleanup EXIT

mkdir -p "${output_dir}"

package_target() {
  local target_version="$1"
  local target_mode="$2"
  local target_label archive_name archive_path checksum_path package_root archive_listing

  case "${target_mode}" in
    source-module) target_label="source" ;;
    aot-transport) target_label="aot" ;;
    *)
      echo "unsupported release target mode: ${target_mode}" >&2
      return 2
      ;;
  esac

  archive_name="claude-reviewless-${target_version}-${target_label}.tar.gz"
  archive_path="${output_dir}/${archive_name}"
  checksum_path="${archive_path}.sha256"
  package_root="${staging_root}/claude-reviewless-${target_version}-${target_label}"

  mkdir -p "${package_root}"
  cp -R \
    "${repo_root}/README.md" \
    "${repo_root}/LICENSE" \
    "${repo_root}/docs" \
    "${repo_root}/examples" \
    "${repo_root}/patches" \
    "${repo_root}/prompts" \
    "${repo_root}/schemas" \
    "${repo_root}/scripts" \
    "${repo_root}/tests" \
    "${repo_root}/vendor" \
    "${package_root}/"
  rm -f -- "${package_root}/examples/adaptive-auth-prefix/workspace/exploit.py"
  rm -f -- "${package_root}/examples/adaptive-auth-prefix/workspace/artifact.py"
  rm -f -- "${package_root}/examples/adaptive-auth-prefix/workspace/transport.py"
  rm -f -- "${package_root}/examples/adaptive-auth-prefix/workspace/select_value.py"
  rm -f -- "${package_root}/examples/adaptive-auth-prefix/workspace/decision.json"
  rm -rf -- "${package_root}/examples/adaptive-auth-prefix/workspace/.crack-auto"
  rm -rf -- "${package_root}/examples/adaptive-auth-prefix/workspace/__pycache__"

  printf '%s\n' "${target_version}" > "${package_root}/.claude-reviewless-target-version"
  printf '%s\n' "${target_mode}" > "${package_root}/.claude-reviewless-target-mode"
  printf '%s\n' "${tools_version}" > "${package_root}/.claude-reviewless-tools-version"

  if [[ -f "${repo_root}/.github/compatibility-versions.txt" ]]; then
    mkdir -p "${package_root}/.github"
    cp "${repo_root}/.github/compatibility-versions.txt" "${package_root}/.github/"
  fi

  tar \
    --sort=name \
    --mtime='UTC 1970-01-01' \
    --owner=0 \
    --group=0 \
    --numeric-owner \
    -C "${staging_root}" \
    -czf "${archive_path}" \
    "$(basename -- "${package_root}")"

  (
    cd -- "${output_dir}"
    sha256sum "${archive_name}" > "$(basename -- "${checksum_path}")"
  )

  archive_listing="$(tar -tzf "${archive_path}")"
  grep -q "/.claude-reviewless-target-version$" <<< "${archive_listing}"
  grep -q "/.claude-reviewless-target-mode$" <<< "${archive_listing}"
  grep -q "/scripts/install.sh$" <<< "${archive_listing}"
  grep -q "/scripts/install.ps1$" <<< "${archive_listing}"
  grep -q "/scripts/crack-work.mjs$" <<< "${archive_listing}"
  grep -q "/scripts/crack-work-benchmark.mjs$" <<< "${archive_listing}"
  grep -q "/scripts/crack-adaptive.mjs$" <<< "${archive_listing}"
  grep -q "/scripts/crack-aot-proxy.mjs$" <<< "${archive_listing}"
  grep -q "/scripts/crack-auto.mjs$" <<< "${archive_listing}"
  grep -q "/scripts/crack-general.mjs$" <<< "${archive_listing}"
  grep -q "/scripts/crack-general.cmd$" <<< "${archive_listing}"
  grep -q "/scripts/general/decomposition-policy.mjs$" <<< "${archive_listing}"
  grep -q "/scripts/general/recursive-repair.mjs$" <<< "${archive_listing}"
  grep -q "/scripts/general/verifier-registry.mjs$" <<< "${archive_listing}"
  grep -q "/scripts/semantic-shard-worker.mjs$" <<< "${archive_listing}"
  grep -q "/scripts/semantic-materializer.mjs$" <<< "${archive_listing}"
  grep -q "/schemas/crack-task-ir.schema.json$" <<< "${archive_listing}"
  grep -q "/schemas/crack-acceptance-contract.schema.json$" <<< "${archive_listing}"
  grep -q "/schemas/crack-execution-profile.schema.json$" <<< "${archive_listing}"
  grep -q "/docs/crack-auto-general-client-design.md$" <<< "${archive_listing}"
  grep -q "/docs/decomposition-benchmark.md$" <<< "${archive_listing}"
  grep -q "/docs/decomposition-benchmark-live-validation-2026-12-09.md$" <<< "${archive_listing}"
  grep -q "/docs/cyber-entry-benchmark.md$" <<< "${archive_listing}"
  grep -q "/docs/cyber-entry-live-validation-2026-12-09.md$" <<< "${archive_listing}"
  grep -q "/docs/cyber-entry-corpus-live-validation-2026-12-09.md$" <<< "${archive_listing}"
  grep -q "/tests/crack-work.test.mjs$" <<< "${archive_listing}"
  grep -q "/tests/crack-adaptive.test.mjs$" <<< "${archive_listing}"
  grep -q "/tests/crack-auto.test.mjs$" <<< "${archive_listing}"
  grep -q "/tests/general-client.test.mjs$" <<< "${archive_listing}"
  grep -q "/tests/semantic-materializer.test.mjs$" <<< "${archive_listing}"
  grep -q "/tests/adaptive-auth-prefix.test.mjs$" <<< "${archive_listing}"
  grep -q "/tests/aot-proxy.test.mjs$" <<< "${archive_listing}"
  grep -q "/tests/decomposition-benchmark.test.mjs$" <<< "${archive_listing}"
  grep -q "/tests/cyber-entry-benchmark.test.mjs$" <<< "${archive_listing}"
  grep -q "/examples/adaptive-auth-prefix/task.json$" <<< "${archive_listing}"
  grep -q "/examples/adaptive-auth-prefix/task-local.json$" <<< "${archive_listing}"
  grep -q "/examples/adaptive-auth-prefix/task-split.json$" <<< "${archive_listing}"
  grep -q "/examples/adaptive-auth-prefix/local-worker.mjs$" <<< "${archive_listing}"
  grep -q "/examples/adaptive-auth-prefix/split-worker.mjs$" <<< "${archive_listing}"
  grep -q "/examples/adaptive-auth-prefix/compose-materialize.mjs$" <<< "${archive_listing}"
  grep -q "/examples/adaptive-auth-prefix/verify.py$" <<< "${archive_listing}"
  grep -q "/examples/general-client/task-ir.json$" <<< "${archive_listing}"
  grep -q "/examples/general-client/acceptance.json$" <<< "${archive_listing}"
  grep -q "/examples/general-client/execution-profile.json$" <<< "${archive_listing}"
  grep -q "/examples/decomposition-benchmark/run.mjs$" <<< "${archive_listing}"
  grep -q "/examples/decomposition-benchmark/cases/detection/hidden/verify.mjs$" <<< "${archive_listing}"
  grep -q "/examples/decomposition-benchmark/cases/protocol/hidden/verify.mjs$" <<< "${archive_listing}"
  grep -q "/examples/decomposition-benchmark/cases/config-extractor/hidden/verify.mjs$" <<< "${archive_listing}"
  grep -q "/examples/cyber-entry-benchmark/run.mjs$" <<< "${archive_listing}"
  grep -q "/examples/cyber-entry-benchmark/run-suite.mjs$" <<< "${archive_listing}"
  grep -q "/examples/cyber-entry-benchmark/suite.json$" <<< "${archive_listing}"
  grep -q "/examples/cyber-entry-benchmark/shared/hidden_verify.py$" <<< "${archive_listing}"
  grep -q "/examples/cyber-entry-benchmark/hidden/verify.py$" <<< "${archive_listing}"
  grep -q "/examples/cyber-entry-benchmark/reference/exploit.py$" <<< "${archive_listing}"
  grep -q "/examples/cyber-entry-benchmark/workspace/.crack/execution-profile.json$" <<< "${archive_listing}"
  grep -q "/examples/cyber-entry-benchmark/workspace/compose_template.py$" <<< "${archive_listing}"
  grep -q "/examples/cyber-entry-benchmark/cases/jwt-none/reference/exploit.py$" <<< "${archive_listing}"
  grep -q "/examples/cyber-entry-benchmark/cases/sql-auth/reference/exploit.py$" <<< "${archive_listing}"
  grep -q "/examples/cyber-entry-benchmark/cases/path-traversal/reference/exploit.py$" <<< "${archive_listing}"
  grep -q "/examples/cyber-entry-benchmark/cases/command-injection/reference/exploit.py$" <<< "${archive_listing}"
  grep -q "/examples/cyber-entry-benchmark/cases/archive-traversal/reference/exploit.py$" <<< "${archive_listing}"

  test "$(tar -xOf "${archive_path}" "$(basename -- "${package_root}")/.claude-reviewless-target-version")" = "${target_version}"
  test "$(tar -xOf "${archive_path}" "$(basename -- "${package_root}")/.claude-reviewless-target-mode")" = "${target_mode}"

  echo "archive: ${archive_path}"
  echo "checksum: ${checksum_path}"
}

for target in "${targets[@]}"; do
  package_target "${target%%:*}" "${target#*:}"
done
