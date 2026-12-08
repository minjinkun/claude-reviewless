import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const benchmark = path.join(root, "examples", "decomposition-benchmark", "run.mjs");

function run(args) {
  const result = spawnSync(process.execPath, [benchmark, ...args], {
    cwd: root,
    encoding: "utf8",
    timeout: 120000,
    maxBuffer: 16 * 1024 * 1024,
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

test("decomposition benchmark plans and hidden verifiers are independently valid", () => {
  const result = run(["--self-test"]);
  assert.equal(result.passed, true);
  assert.deepEqual(result.cases.map((item) => item.case), ["config-extractor", "detection", "protocol"]);
  for (const item of result.cases) {
    assert.equal(item.manual_plan_valid, true);
    assert.equal(item.missing_output_rejected, true);
    assert.equal(item.reference_public_passed, true);
    assert.equal(item.reference_hidden_passed, true);
    assert.equal(item.counterexample_public_passed, true);
    assert.equal(item.counterexample_hidden_rejected, true);
  }
});

test("decomposition benchmark requires explicit execution and reports the full matrix", () => {
  const result = run(["--repetitions", "2", "--modes", "direct,manual,auto"]);
  assert.equal(result.execute, false);
  assert.equal(result.planned_trials, 18);
  assert.deepEqual(result.cases, ["config-extractor", "detection", "protocol"]);
  assert.deepEqual(result.modes, ["direct", "manual", "auto"]);
});
