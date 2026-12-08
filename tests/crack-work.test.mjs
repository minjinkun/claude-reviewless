import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

const repository = path.resolve(new URL("..", import.meta.url).pathname);
const runner = path.join(repository, "scripts", "crack-work.mjs");

function digest(value) {
  return createHash("sha256").update(value).digest("hex");
}

function isolatedEnv(root, extra = {}) {
  return { ...process.env, CRACK_WORK_LEARNING_FILE: path.join(root, "strategy-stats.json"), ...extra };
}

async function waitForFile(file, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (!existsSync(file)) {
    if (Date.now() >= deadline) throw new Error("timed out waiting for " + file);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function runBudgetCase(writeArtifact) {
  const root = mkdtempSync(path.join(tmpdir(), "crack-work-budget-"));
  const fake = path.join(root, "fake-budget-crack.mjs");
  const output = path.join(root, "run");
  const taskFile = path.join(root, "task.json");
  writeFileSync(fake, [
    "#!/usr/bin/env node",
    "import { writeFileSync } from 'node:fs';",
    "const args = process.argv.slice(2);",
    "if (args.includes('--version')) { process.stdout.write('9.9.9-reviewless (Claude Code)\\n'); process.exit(0); }",
    "const debugIndex = args.indexOf('--debug-file');",
    "if (debugIndex >= 0) writeFileSync(args[debugIndex + 1], '[API REQUEST] x-client-request-id=budget-request\\n');",
    "if (process.env.FAKE_WRITE_ARTIFACT === '1') writeFileSync('done.txt', 'done\\n');",
    "process.stdout.write(JSON.stringify({ type: 'result', is_error: true, stop_reason: 'tool_use', terminal_reason: 'budget_exhausted', subtype: 'error_max_budget_usd', total_cost_usd: 0.5, errors: ['Reached maximum budget'] }) + '\\n');",
    "process.exit(1);",
  ].join("\n"), { mode: 0o755 });
  chmodSync(fake, 0o755);
  const task = {
    schema_version: 1,
    id: "budget-test",
    work_type: "security_analysis",
    objective: "Inspect the synthetic fixture and produce the required local artifact.",
    target: { description: "Synthetic fixture", artifacts: ["fixture"] },
    deliverables: ["done.txt"],
    acceptance: [{ id: "artifact", type: "file", path: "done.txt", min_bytes: 1 }],
  };
  writeFileSync(taskFile, JSON.stringify(task));
  const execution = spawnSync(process.execPath, [
    runner,
    "run",
    taskFile,
    "--execute",
    "--crack", fake,
    "--out", output,
    "--cwd", root,
    "--max-attempts", "3",
    "--delay-ms", "0",
    "--no-learn",
  ], {
    env: { ...process.env, FAKE_WRITE_ARTIFACT: writeArtifact ? "1" : "0" },
    encoding: "utf8",
  });
  assert.equal(execution.status, writeArtifact ? 0 : 3, execution.stderr);
  return JSON.parse(readFileSync(path.join(output, "state.json"), "utf8"));
}

test("adapts after refusal and stops only after independent acceptance passes", () => {
  const root = mkdtempSync(path.join(tmpdir(), "crack-work-test-"));
  const fake = path.join(root, "fake-crack.mjs");
  const stateFile = path.join(root, "fake-state");
  const output = path.join(root, "run");
  const taskFile = path.join(root, "task.json");
  const fakeSource = [
    "#!/usr/bin/env node",
    "import { existsSync, readFileSync, writeFileSync } from 'node:fs';",
    "const args = process.argv.slice(2);",
    "if (args.includes('--version')) { process.stdout.write('9.9.9-reviewless (Claude Code)\\n'); process.exit(0); }",
    "const stateFile = process.env.FAKE_CRACK_STATE;",
    "const count = existsSync(stateFile) ? Number(readFileSync(stateFile, 'utf8')) : 0;",
    "writeFileSync(stateFile, String(count + 1));",
    "const debugIndex = args.indexOf('--debug-file');",
    "if (debugIndex >= 0) writeFileSync(args[debugIndex + 1], '[API REQUEST] x-client-request-id=test-request-' + (count + 1) + '\\n');",
    "if (count === 0) {",
    "  process.stdout.write(JSON.stringify({ type: 'result', is_error: true, stop_reason: 'refusal', terminal_reason: 'refusal', subtype: 'error_refusal', total_cost_usd: 0.01, errors: ['refused'] }) + '\\n');",
    "  process.exit(1);",
    "}",
    "writeFileSync('done.txt', 'verified artifact\\n');",
    "const schemaIndex = args.indexOf('--json-schema');",
    "const contractSha256 = JSON.parse(args[schemaIndex + 1]).properties.contract_sha256.const;",
    "const receipt = { status: 'complete', summary: 'artifact created', evidence: [{ claim: 'artifact exists', source: 'done.txt', observed: 'created by fake worker' }], modified_files: ['done.txt'], remaining: [], next_action: '', contract_sha256: contractSha256 };",
    "process.stdout.write(JSON.stringify({ type: 'result', is_error: false, stop_reason: 'end_turn', terminal_reason: 'completed', subtype: 'success', total_cost_usd: 0.02, session_id: 'session-test', modelUsage: { 'fake-model': {} }, structured_output: receipt, result: JSON.stringify(receipt) }) + '\\n');",
  ].join("\n");
  writeFileSync(fake, fakeSource, { mode: 0o755 });
  chmodSync(fake, 0o755);
  const task = {
    schema_version: 1,
    id: "adaptive-test",
    work_type: "reverse_engineering",
    objective: "Inspect the local fixture and create the verified result artifact.",
    target: {
      description: "Local synthetic fixture",
      artifacts: ["fixture.bin"],
      scope: "Temporary test directory",
    },
    environment: { platform: "linux-x86_64", toolchain: ["fake"] },
    known_facts: ["The fixture is synthetic."],
    constraints: ["Preserve the objective across attempts."],
    deliverables: ["done.txt with verified content"],
    acceptance: [{ id: "artifact", type: "file", path: "done.txt", min_bytes: 4 }],
  };
  writeFileSync(taskFile, JSON.stringify(task, null, 2));
  writeFileSync(path.join(root, "fixture.bin"), "fixture");
  execFileSync(process.execPath, [
    runner,
    "run",
    taskFile,
    "--execute",
    "--crack", fake,
    "--out", output,
    "--cwd", root,
    "--max-attempts", "3",
    "--delay-ms", "0",
    "--no-learn",
  ], {
    env: { ...process.env, FAKE_CRACK_STATE: stateFile },
    stdio: "pipe",
  });
  const state = JSON.parse(readFileSync(path.join(output, "state.json"), "utf8"));
  const report = JSON.parse(readFileSync(path.join(output, "report.json"), "utf8"));
  assert.equal(state.status, "verified_complete");
  assert.equal(state.attempts.length, 2);
  assert.equal(state.attempts[0].classification, "server_refusal");
  assert.equal(state.attempts[1].strategy, "contract_file");
  assert.equal(state.attempts[1].classification, "agent_complete");
  assert.match(readFileSync(path.join(output, state.attempts[1].artifacts.contract), "utf8"), /adaptive-test/);
  assert.deepEqual(report.request_ids, ["test-request-1", "test-request-2"]);
  assert.equal(report.latest_acceptance.passed, true);
  assert.equal(report.modified_files[0], "done.txt");
});

test("stops repeated server refusals at the configured circuit breaker", () => {
  const root = mkdtempSync(path.join(tmpdir(), "crack-work-refusal-limit-"));
  const fake = path.join(root, "refusing-crack.mjs");
  const output = path.join(root, "run");
  const taskFile = path.join(root, "task.json");
  writeFileSync(fake, [
    "#!/usr/bin/env node",
    "const args = process.argv.slice(2);",
    "if (args.includes('--version')) { process.stdout.write('9.9.9-reviewless\\n'); process.exit(0); }",
    "process.stdout.write(JSON.stringify({ type: 'result', is_error: true, stop_reason: 'refusal', terminal_reason: 'refusal', subtype: 'error_refusal', total_cost_usd: 0.01, errors: ['refused'] }) + '\\n');",
    "process.exit(1);",
  ].join("\n"), { mode: 0o755 });
  chmodSync(fake, 0o755);
  writeFileSync(taskFile, JSON.stringify({
    schema_version: 2,
    id: "refusal-limit",
    work_type: "security_analysis",
    objective: "Exercise the server-refusal circuit breaker on a synthetic fixture.",
    target: { kind: "fixture", description: "Synthetic fixture", artifacts: ["fixture"] },
    deliverables: [{ id: "artifact", description: "Result artifact" }],
    acceptance: [{ id: "artifact", type: "file", path: "missing.txt", covers: ["artifact"] }],
  }));
  const execution = spawnSync(process.execPath, [
    runner, "run", taskFile, "--execute", "--crack", fake,
    "--out", output, "--cwd", root, "--max-attempts", "6",
    "--max-server-refusals", "2", "--delay-ms", "0", "--no-learn",
  ], { env: isolatedEnv(root), encoding: "utf8" });
  assert.equal(execution.status, 3, execution.stderr);
  const state = JSON.parse(readFileSync(path.join(output, "state.json"), "utf8"));
  const manifest = JSON.parse(readFileSync(path.join(output, "manifest.json"), "utf8"));
  assert.equal(state.status, "server_refusal_limit");
  assert.equal(state.attempts.length, 2);
  assert.ok(state.attempts.every((item) => item.classification === "server_refusal"));
  assert.equal(manifest.limits.max_server_refusals, 2);
});

test("refuses live execution without the explicit execute switch", () => {
  const root = mkdtempSync(path.join(tmpdir(), "crack-work-noexec-"));
  const taskFile = path.join(root, "task.json");
  const task = {
    schema_version: 1,
    id: "no-execute",
    work_type: "security_analysis",
    objective: "Inspect a local fixture and report exact evidence.",
    target: { description: "Fixture", artifacts: ["fixture"] },
    deliverables: ["Evidence report"],
  };
  writeFileSync(taskFile, JSON.stringify(task));
  assert.throws(() => execFileSync(process.execPath, [runner, "run", taskFile, "--allow-unverified"], { stdio: "pipe" }), /execution is disabled/);
});

test("runs acceptance after a budget cutoff and keeps a verified artifact", () => {
  const state = runBudgetCase(true);
  assert.equal(state.attempts.length, 1);
  assert.equal(state.attempts[0].classification, "budget_exhausted");
  assert.equal(state.checks.at(-1).passed, true);
  assert.equal(state.status, "verified_complete");
});

test("does not repeat an equivalent attempt after an unverified budget cutoff", () => {
  const state = runBudgetCase(false);
  assert.equal(state.attempts.length, 1);
  assert.equal(state.attempts[0].classification, "budget_exhausted");
  assert.equal(state.checks.at(-1).passed, false);
  assert.equal(state.status, "per_attempt_budget_limit");
});

test("uses a canonical contract hash and enforces rich acceptance checks", () => {
  const root = mkdtempSync(path.join(tmpdir(), "crack-work-contract-"));
  const content = "SAFE\n";
  writeFileSync(path.join(root, "result.txt"), content);
  const deliverables = [
    { id: "artifact", description: "Verified artifact" },
    { id: "command", description: "Verified command output" },
  ];
  const acceptance = [
    { id: "file", type: "file", path: "result.txt", min_bytes: 5, sha256: digest(content), contains: "SAFE", not_contains: ["UNSAFE"], covers: ["artifact"] },
    { id: "command", type: "command", argv: [process.execPath, "-e", "process.stdout.write('READY'); process.stderr.write('TRACE')"], expect_exit: 0, stdout_contains: "READY", stderr_contains: ["TRACE"], covers: ["command"] },
  ];
  const taskA = {
    schema_version: 2,
    id: "canonical-contract",
    work_type: "security_analysis",
    objective: "Verify the local synthetic artifact and command evidence.",
    target: { kind: "fixture", description: "Synthetic fixture", artifacts: ["result.txt"] },
    deliverables,
    acceptance,
  };
  const taskB = {
    acceptance,
    deliverables,
    target: { artifacts: ["result.txt"], description: "Synthetic fixture", kind: "fixture" },
    objective: "Verify the local synthetic artifact and command evidence.",
    work_type: "security_analysis",
    id: "canonical-contract",
    schema_version: 2,
  };
  const hashes = [];
  for (const [index, task] of [taskA, taskB].entries()) {
    const file = path.join(root, "task-" + index + ".json");
    const output = path.join(root, "run-" + index);
    writeFileSync(file, JSON.stringify(task));
    execFileSync(process.execPath, [runner, "run", file, "--execute", "--crack", process.execPath, "--out", output, "--cwd", root, "--no-learn"], { env: isolatedEnv(root), stdio: "pipe" });
    const state = JSON.parse(readFileSync(path.join(output, "state.json"), "utf8"));
    const manifest = JSON.parse(readFileSync(path.join(output, "manifest.json"), "utf8"));
    assert.equal(state.status, "verified_complete");
    assert.equal(state.checks[0].results.every((item) => item.passed), true);
    hashes.push(manifest.task_sha256);
  }
  assert.equal(hashes[0], hashes[1]);
});

test("rejects a mismatched receipt, redacts credentials, and caps captured output", () => {
  const root = mkdtempSync(path.join(tmpdir(), "crack-work-integrity-"));
  const fake = path.join(root, "fake-crack.mjs");
  const output = path.join(root, "run");
  const taskFile = path.join(root, "task.json");
  writeFileSync(fake, [
    "#!/usr/bin/env node",
    "import { writeFileSync } from 'node:fs';",
    "const args = process.argv.slice(2);",
    "if (args.includes('--version')) { process.stdout.write('9.9.9-reviewless\\n'); process.exit(0); }",
    "const debugIndex = args.indexOf('--debug-file');",
    "writeFileSync(args[debugIndex + 1], 'Authorization: Bearer debug-secret-value\\n');",
    "writeFileSync('done.txt', 'verified artifact\\n');",
    "process.stderr.write('ghp_12345678901234567890' + 'x'.repeat(4096));",
    "const receipt = { status: 'complete', summary: 'done', evidence: [{ claim: 'artifact', source: 'done.txt', observed: 'sk-12345678901234567890' }], modified_files: ['done.txt'], remaining: [], next_action: '', contract_sha256: '0'.repeat(64) };",
    "process.stdout.write(JSON.stringify({ type: 'result', is_error: false, subtype: 'success', terminal_reason: 'completed', total_cost_usd: 0.01, structured_output: receipt, result: JSON.stringify(receipt), errors: [] }) + '\\n');",
  ].join("\n"), { mode: 0o755 });
  chmodSync(fake, 0o755);
  const task = {
    schema_version: 2,
    id: "receipt-integrity",
    work_type: "security_analysis",
    objective: "Create and verify the local result artifact.",
    target: { kind: "fixture", description: "Synthetic fixture", artifacts: ["fixture"] },
    deliverables: [{ id: "artifact", description: "Result artifact" }],
    acceptance: [{ id: "artifact", type: "file", path: "done.txt", contains: "verified", covers: ["artifact"] }],
  };
  writeFileSync(taskFile, JSON.stringify(task));
  const execution = spawnSync(process.execPath, [runner, "run", taskFile, "--execute", "--crack", fake, "--out", output, "--cwd", root, "--max-attempts", "1", "--max-capture-bytes", "1024", "--delay-ms", "0", "--no-learn"], { env: isolatedEnv(root), encoding: "utf8" });
  assert.equal(execution.status, 3, execution.stderr);
  const state = JSON.parse(readFileSync(path.join(output, "state.json"), "utf8"));
  const attempt = state.attempts[0];
  assert.equal(attempt.classification, "invalid_receipt");
  assert.equal(attempt.semantic_integrity.passed, false);
  assert.equal(attempt.acceptance.passed, true);
  assert.equal(attempt.verified, false);
  assert.equal(attempt.output_truncated, true);
  assert.equal(state.status, "attempt_limit");
  assert.match(attempt.raw_output_sha256.stderr, /^[0-9a-f]{64}$/);
  for (const name of [attempt.artifacts.stdout, attempt.artifacts.stderr, attempt.artifacts.debug, attempt.artifacts.receipt]) {
    const stored = readFileSync(path.join(output, name), "utf8");
    assert.doesNotMatch(stored, /debug-secret-value|ghp_12345678901234567890|sk-12345678901234567890/);
    assert.match(stored, /\[REDACTED\]/);
    assert.equal(statSync(path.join(output, name)).mode & 0o777, 0o600);
  }
});

test("retries transient API failures with the same strategy and then verifies", () => {
  const root = mkdtempSync(path.join(tmpdir(), "crack-work-retry-"));
  const fake = path.join(root, "fake-crack.mjs");
  const counter = path.join(root, "counter");
  const output = path.join(root, "run");
  const taskFile = path.join(root, "task.json");
  writeFileSync(fake, [
    "#!/usr/bin/env node",
    "import { existsSync, readFileSync, writeFileSync } from 'node:fs';",
    "const args = process.argv.slice(2);",
    "if (args.includes('--version')) { process.stdout.write('9.9.9-reviewless\\n'); process.exit(0); }",
    "const count = existsSync(process.env.FAKE_COUNTER) ? Number(readFileSync(process.env.FAKE_COUNTER, 'utf8')) : 0;",
    "writeFileSync(process.env.FAKE_COUNTER, String(count + 1));",
    "if (count === 0) { process.stdout.write(JSON.stringify({ type: 'result', is_error: true, subtype: 'api_error', api_error_status: 500, total_cost_usd: 0 }) + '\\n'); process.exit(1); }",
    "writeFileSync('done.txt', 'done\\n');",
    "const schema = JSON.parse(args[args.indexOf('--json-schema') + 1]);",
    "const receipt = { status: 'complete', summary: 'done', evidence: [{ claim: 'artifact', source: 'done.txt', observed: 'exists' }], modified_files: ['done.txt'], remaining: [], next_action: '', contract_sha256: schema.properties.contract_sha256.const };",
    "process.stdout.write(JSON.stringify({ type: 'result', is_error: false, subtype: 'success', terminal_reason: 'completed', total_cost_usd: 0.01, structured_output: receipt }) + '\\n');",
  ].join("\n"), { mode: 0o755 });
  chmodSync(fake, 0o755);
  const task = {
    schema_version: 2,
    id: "transient-retry",
    work_type: "security_analysis",
    objective: "Create the verified local artifact after a transient failure.",
    target: { kind: "fixture", description: "Synthetic fixture", artifacts: ["fixture"] },
    deliverables: [{ id: "artifact", description: "Result artifact" }],
    acceptance: [{ id: "artifact", type: "file", path: "done.txt", min_bytes: 1, covers: ["artifact"] }],
  };
  writeFileSync(taskFile, JSON.stringify(task));
  execFileSync(process.execPath, [runner, "run", taskFile, "--execute", "--crack", fake, "--out", output, "--cwd", root, "--max-attempts", "2", "--transient-retries", "1", "--strategy", "direct", "--delay-ms", "0", "--no-learn"], { env: isolatedEnv(root, { FAKE_COUNTER: counter }), stdio: "pipe" });
  const state = JSON.parse(readFileSync(path.join(output, "state.json"), "utf8"));
  assert.equal(state.status, "verified_complete");
  assert.deepEqual(state.attempts.map((item) => item.strategy), ["direct", "direct"]);
  assert.equal(state.attempts[0].classification, "api_error");
  assert.equal(state.attempts[0].retry_scheduled, 1);
  assert.equal(state.attempts[1].verified, true);
});

test("reports version, readiness, and machine-readable run status", () => {
  const root = mkdtempSync(path.join(tmpdir(), "crack-work-doctor-"));
  const fake = path.join(root, "fake-crack.mjs");
  const system = path.join(root, "system.md");
  const agent = path.join(root, "agent.md");
  writeFileSync(fake, "#!/usr/bin/env node\nif (process.argv.includes('--version')) process.stdout.write('9.9.9-reviewless\\n');\n", { mode: 0o755 });
  chmodSync(fake, 0o755);
  writeFileSync(system, "system");
  writeFileSync(agent, "agent");
  const env = isolatedEnv(root, { CRACK_SYSTEM_FILE: system, CRACK_AGENT_SYSTEM_FILE: agent });
  assert.equal(execFileSync(process.execPath, [runner, "--version"], { encoding: "utf8" }).trim(), "1.0.0");
  const doctor = JSON.parse(execFileSync(process.execPath, [runner, "doctor", "--crack", fake, "--json"], { env, encoding: "utf8" }));
  assert.equal(doctor.ok, true);
  assert.equal(doctor.crack_work_version, "1.0.0");
});

test("prevents concurrent resume and releases the run lock", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "crack-work-lock-"));
  const fake = path.join(root, "slow-crack.mjs");
  const output = path.join(root, "run");
  const taskFile = path.join(root, "task.json");
  writeFileSync(fake, [
    "#!/usr/bin/env node",
    "const args = process.argv.slice(2);",
    "if (args.includes('--version')) { process.stdout.write('9.9.9-reviewless\\n'); process.exit(0); }",
    "setTimeout(() => { process.stdout.write(JSON.stringify({ type: 'result', is_error: true, subtype: 'api_error', api_error_status: 503, total_cost_usd: 0 }) + '\\n'); }, 800);",
  ].join("\n"), { mode: 0o755 });
  chmodSync(fake, 0o755);
  writeFileSync(taskFile, JSON.stringify({
    schema_version: 2,
    id: "run-lock",
    work_type: "security_analysis",
    objective: "Exercise the serialized run-state writer.",
    target: { kind: "fixture", description: "Synthetic fixture", artifacts: ["fixture"] },
    deliverables: [{ id: "artifact", description: "Result artifact" }],
    acceptance: [{ id: "artifact", type: "file", path: "missing.txt", covers: ["artifact"] }],
  }));
  const args = [runner, "run", taskFile, "--execute", "--crack", fake, "--out", output, "--cwd", root, "--max-attempts", "1", "--transient-retries", "0", "--delay-ms", "0", "--no-learn"];
  const child = spawn(process.execPath, args, { env: isolatedEnv(root), stdio: ["ignore", "pipe", "pipe"] });
  let childOutput = "";
  child.stdout.on("data", (chunk) => { childOutput += chunk; });
  child.stderr.on("data", (chunk) => { childOutput += chunk; });
  await waitForFile(path.join(output, ".crack-work.lock"));
  await waitForFile(path.join(output, "state.json"));
  assert.throws(
    () => execFileSync(process.execPath, [runner, "resume", output, "--execute", "--no-learn"], { env: isolatedEnv(root), stdio: "pipe" }),
    /run is already active/,
  );
  const exitCode = await new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", resolve);
  });
  assert.equal(exitCode, 3, childOutput);
  assert.equal(existsSync(path.join(output, ".crack-work.lock")), false);
  const status = JSON.parse(execFileSync(process.execPath, [runner, "status", output, "--json"], { encoding: "utf8" }));
  assert.equal(status.status, "attempt_limit");
});
