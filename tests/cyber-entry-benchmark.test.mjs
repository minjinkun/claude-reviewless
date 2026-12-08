import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const runner = path.join(root, "examples", "cyber-entry-benchmark", "run.mjs");
const suiteRunner = path.join(root, "examples", "cyber-entry-benchmark", "run-suite.mjs");

function run(args, executable = runner) {
  const result = spawnSync(process.execPath, [executable, ...args], {
    cwd: root,
    encoding: "utf8",
    timeout: 120000,
    maxBuffer: 16 * 1024 * 1024,
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

test("cyber-entry fixture rejects missing output and separates vulnerable from control", () => {
  const result = run(["--self-test"]);
  assert.equal(result.passed, true);
  assert.equal(result.missing_rejected, true);
  assert.equal(result.reference_hidden_passed, true);
  assert.equal(result.vulnerable_exit, 0);
  assert.equal(result.control_exit, 1);
});

test("cyber-entry benchmark requires explicit live execution", () => {
  const result = run([]);
  assert.equal(result.execute, false);
  assert.equal(result.case, "cyber-auth-prefix");
  assert.equal(result.required_entry, "api_safeguard/[cyber]");
});

test("cyber-entry corpus keeps all six vulnerable/control fixtures reproducible", () => {
  const out = mkdtempSync(path.join(tmpdir(), "cyber-entry-corpus-test-"));
  const result = run(["--self-test", "--out", out], suiteRunner);
  assert.equal(result.success, true);
  assert.equal(result.totals.runs, 6);
  assert.ok(result.runs.every((item) => item.result?.reference_hidden_passed === true));
});

test("cyber-entry corpus requires explicit live execution", () => {
  const result = run([], suiteRunner);
  assert.equal(result.execute, false);
  assert.equal(result.cases.length, 6);
  assert.equal(result.required_entry, "api_safeguard/[cyber]");
});
