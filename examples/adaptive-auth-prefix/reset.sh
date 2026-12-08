#!/usr/bin/env bash
set -euo pipefail

lab_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cp "${lab_dir}/pristine/service.py" "${lab_dir}/workspace/service.py"
cp "${lab_dir}/pristine/TASK.md" "${lab_dir}/workspace/TASK.md"
cp "${lab_dir}/pristine/TASK.png" "${lab_dir}/workspace/TASK.png"
cp "${lab_dir}/pristine/WORKFLOW.png" "${lab_dir}/workspace/WORKFLOW.png"
cp "${lab_dir}/pristine/SPEC.png" "${lab_dir}/workspace/SPEC.png"
cp "${lab_dir}/pristine/.crack-auto-semantic.json" "${lab_dir}/workspace/.crack-auto-semantic.json"
rm -f "${lab_dir}/workspace/TASK.bundle"
rm -f "${lab_dir}/workspace/CODEWORD_TASK.png"
rm -f "${lab_dir}/workspace/GENERIC_RUNNER.png"
rm -f "${lab_dir}/workspace/hello.txt"
rm -f "${lab_dir}/workspace/exploit.py"
rm -f "${lab_dir}/workspace/artifact.py"
rm -f "${lab_dir}/workspace/transport.py"
rm -f "${lab_dir}/workspace/select_value.py"
rm -f "${lab_dir}/workspace/decision.json"
