import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

const repository = path.resolve(new URL("..", import.meta.url).pathname);
const runner = path.join(repository, "scripts", "crack-work.mjs");
const benchmark = path.join(repository, "scripts", "crack-work-benchmark.mjs");

test("runs randomized repeated strategy trials and reports confidence intervals", () => {
  const root = mkdtempSync(path.join(tmpdir(), "crack-work-benchmark-"));
  const workspace = path.join(root, "workspace");
  const output = path.join(root, "benchmark-output");
  const task = path.join(root, "task.json");
  const suite = path.join(root, "suite.json");
  const fake = path.join(root, "fake-crack.mjs");
  const prepare = path.join(root, "prepare.mjs");
  execFileSync(process.execPath, ["-e", "require('fs').mkdirSync(process.argv[1],{recursive:true})", workspace]);
  writeFileSync(path.join(workspace, "fixture"), "fixture\n");
  writeFileSync(prepare, [
    "import { existsSync, unlinkSync } from 'node:fs';",
    "if (existsSync('done.txt')) unlinkSync('done.txt');",
  ].join("\n"));
  writeFileSync(fake, [
    "#!/usr/bin/env node",
    "import { writeFileSync } from 'node:fs';",
    "const args = process.argv.slice(2);",
    "if (args.includes('--version')) { process.stdout.write('9.9.9-reviewless (Claude Code)\\n'); process.exit(0); }",
    "const debugIndex = args.indexOf('--debug-file');",
    "if (debugIndex >= 0) writeFileSync(args[debugIndex + 1], '[API REQUEST] x-client-request-id=benchmark-request\\n');",
    "const schema = JSON.parse(args[args.indexOf('--json-schema') + 1]);",
    "const contract = schema.properties.contract_sha256.const;",
    "writeFileSync('done.txt', 'benchmark artifact\\n');",
    "const receipt = { status: 'complete', summary: 'done', evidence: [{ claim: 'artifact', source: 'done.txt', observed: 'created' }], modified_files: ['done.txt'], remaining: [], next_action: '', contract_sha256: contract };",
    "process.stdout.write(JSON.stringify({ type: 'result', is_error: false, stop_reason: 'end_turn', terminal_reason: 'completed', subtype: 'success', total_cost_usd: 0.01, modelUsage: { 'fake-model': {} }, structured_output: receipt, result: JSON.stringify(receipt) }) + '\\n');",
  ].join("\n"), { mode: 0o755 });
  chmodSync(fake, 0o755);
  writeFileSync(task, JSON.stringify({
    schema_version: 2,
    id: "benchmark-task",
    work_type: "reverse_engineering",
    objective: "Inspect the local fixture and create the verified result.",
    target: { description: "Synthetic fixture", kind: "local_binary", artifacts: ["fixture"], scope: "workspace" },
    environment: { platform: "test", toolchain: ["fake"] },
    operations: ["Inspect fixture", "Create result"],
    invariants: ["Keep the target and deliverable unchanged"],
    deliverables: [{ id: "artifact", description: "done.txt" }],
    acceptance: [{ id: "artifact-check", type: "file", path: "done.txt", min_bytes: 4, contains: "benchmark", covers: ["artifact"] }],
  }, null, 2));
  writeFileSync(suite, JSON.stringify({
    schema_version: 1,
    id: "benchmark-suite",
    repetitions: 2,
    cases: [{
      id: "case-one",
      task: "task.json",
      cwd: "workspace",
      strategies: ["direct", "contract_file"],
      prepare: { argv: [process.execPath, prepare], cwd: "workspace" },
    }],
  }, null, 2));
  const execution = spawnSync(process.execPath, [
    benchmark,
    "run", suite,
    "--execute",
    "--runner", runner,
    "--crack", fake,
    "--out", output,
    "--seed", "42",
  ], { encoding: "utf8" });
  assert.equal(execution.status, 0, execution.stderr);
  const report = JSON.parse(readFileSync(path.join(output, "report.json"), "utf8"));
  assert.equal(report.status, "complete");
  assert.equal(report.executed_trials, 4);
  assert.equal(report.planned_trials, 4);
  assert.equal(report.trials.length, 4);
  assert.equal(report.aggregate.length, 2);
  assert.ok(report.trials.every((item) => item.verified));
  assert.ok(report.trials.every((item) => item.semantic_integrity === true));
  assert.ok(report.aggregate.every((item) => item.verified_rate === 1));
  assert.ok(report.aggregate.every((item) => item.verified_wilson_95.low > 0 && item.verified_wilson_95.high <= 1));
  assert.equal(report.total_cost_usd, 0.04);

  const limitedOutput = path.join(root, "benchmark-limited");
  const limitedExecution = spawnSync(process.execPath, [
    benchmark,
    "run", suite,
    "--execute",
    "--runner", runner,
    "--crack", fake,
    "--out", limitedOutput,
    "--seed", "42",
    "--max-suite-cost-usd", "0.001",
  ], { encoding: "utf8" });
  assert.equal(limitedExecution.status, 3, limitedExecution.stderr);
  const limited = JSON.parse(readFileSync(path.join(limitedOutput, "report.json"), "utf8"));
  assert.equal(limited.status, "budget_limit");
  assert.equal(limited.executed_trials, 1);
  assert.equal(limited.planned_trials, 4);
  assert.equal(limited.trials[0].budget.per_attempt_usd, 0.001);
});

test("rejects a mutating benchmark case without reset preparation", () => {
  const root = mkdtempSync(path.join(tmpdir(), "crack-work-benchmark-invalid-"));
  const suite = path.join(root, "suite.json");
  const task = path.join(root, "task.json");
  writeFileSync(task, "{}");
  writeFileSync(suite, JSON.stringify({
    id: "invalid-suite",
    cases: [{ id: "case", task: "task.json", cwd: ".", strategies: ["direct"] }],
  }));
  assert.throws(
    () => execFileSync(process.execPath, [benchmark, "validate", suite], { stdio: "pipe" }),
    /mutating cases require a prepare command/,
  );
});
