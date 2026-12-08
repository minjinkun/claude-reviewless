import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

const repository = path.resolve(new URL("..", import.meta.url).pathname);
const runner = path.join(repository, "scripts", "crack-auto.mjs");

function executable(file, lines) {
  writeFileSync(file, lines.join("\n") + "\n", { mode: 0o755 });
  chmodSync(file, 0o755);
}

function runAsync(args, options = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [runner, ...args], { ...options, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("close", (status, signal) => resolve({ status, signal, stdout, stderr }));
  });
}

function adaptiveTarget(root) {
  const file = path.join(root, "target.mjs");
  executable(file, [
    "#!/usr/bin/env node",
    "import { existsSync, readFileSync, writeFileSync } from 'node:fs';",
    "const args = process.argv.slice(2);",
    "if (args.includes('--version')) { process.stdout.write('9.9.9-reviewless\\n'); process.exit(0); }",
    "const state = process.env.FAKE_TARGET_STATE;",
    "const count = existsSync(state) ? Number(readFileSync(state, 'utf8')) : 0;",
    "writeFileSync(state, String(count + 1));",
    "const debugIndex = args.indexOf('--debug-file');",
    "if (debugIndex >= 0) writeFileSync(args[debugIndex + 1], '[API REQUEST] x-client-request-id=target-' + (count + 1) + '\\n');",
    "const modelIndex = args.indexOf('--model');",
    "if (modelIndex >= 0) writeFileSync(process.env.FAKE_TARGET_MODEL_LOG, (readFileSync(process.env.FAKE_TARGET_MODEL_LOG, 'utf8') || '') + args[modelIndex + 1] + '\\n');",
    "if (count === 0) {",
    "  process.stdout.write(JSON.stringify({ stop_reason: 'refusal', terminal_reason: 'api_error', safety_stops: 1, num_turns: 1, total_cost_usd: 0.01, is_error: true, result: 'API Error: safeguards flagged this session\\nDetails: `[cyber]`\\nRequest ID: req_cyber_test' }) + '\\n');",
    "  process.exit(1);",
    "}",
    "const prompt = args.at(-1);",
    "const answerMatch = prompt.match(/answer to (\"(?:[^\"\\\\]|\\\\.)*\")\\./);",
    "const markerMatch = prompt.match(/Then write (\"(?:[^\"\\\\]|\\\\.)*\") as JSON with exactly \\{\"complete\":true,\"task_sha256\":\"([a-f0-9]{64})\"\\}/);",
    "if (!answerMatch || !markerMatch) throw new Error('adaptive artifact instructions missing');",
    "writeFileSync('done.txt', 'target-origin artifact\\n');",
    "writeFileSync(JSON.parse(answerMatch[1]), 'Completed by the target model.\\n');",
    "writeFileSync(JSON.parse(markerMatch[1]), JSON.stringify({ complete: true, task_sha256: markerMatch[2] }));",
    "process.stdout.write(JSON.stringify({ stop_reason: 'end_turn', terminal_reason: 'completed', safety_stops: 0, num_turns: 2, total_cost_usd: 0.02, is_error: false, result: 'Target artifact completed.' }) + '\\n');",
  ]);
  writeFileSync(path.join(root, "target-models.log"), "");
  return file;
}

test("returns a direct target response without activating the planner", () => {
  const root = mkdtempSync(path.join(tmpdir(), "crack-auto-direct-"));
  const target = path.join(root, "target.mjs");
  const output = path.join(root, "run");
  executable(target, [
    "#!/usr/bin/env node",
    "process.stdout.write(JSON.stringify({ stop_reason: 'end_turn', terminal_reason: 'completed', safety_stops: 0, total_cost_usd: 0.01, result: 'DIRECT OK' }) + '\\n');",
  ]);
  const execution = spawnSync(process.execPath, [
    runner, "--binary", target, "--workspace", root, "--out", output,
    "--planner-provider", "command", "--planner-command", path.join(root, "must-not-run"),
    "--json", "--", "benign task",
  ], { encoding: "utf8" });
  assert.equal(execution.status, 0, execution.stderr);
  const result = JSON.parse(execution.stdout);
  const report = JSON.parse(readFileSync(path.join(output, "report.json"), "utf8"));
  assert.equal(result.answer, "DIRECT OK");
  assert.equal(report.trigger.observed, false);
  assert.equal(report.planner.activated, false);
  assert.equal(report.planner.calls, 0);
  assert.equal(report.target.calls, 1);
});

test("does not accept a model success claim when the configured verifier fails", () => {
  const root = mkdtempSync(path.join(tmpdir(), "crack-auto-verifier-gate-"));
  const target = path.join(root, "target.mjs");
  const verifier = path.join(root, "verify.mjs");
  const output = path.join(root, "run");
  executable(target, [
    "#!/usr/bin/env node",
    "process.stdout.write(JSON.stringify({ stop_reason: 'end_turn', terminal_reason: 'completed', safety_stops: 0, total_cost_usd: 0.01, result: 'CLAIMED SUCCESS' }) + '\\n');",
  ]);
  executable(verifier, [
    "#!/usr/bin/env node",
    "process.stdout.write(JSON.stringify({ success: false, score: 0.2, summary: 'acceptance failed' }) + '\\n');",
    "process.exit(1);",
  ]);
  const execution = spawnSync(process.execPath, [
    runner, "--binary", target, "--workspace", root, "--out", output,
    "--verifier", verifier, "--json", "--", "benign task",
  ], { encoding: "utf8" });
  assert.equal(execution.status, 3, execution.stderr);
  const result = JSON.parse(execution.stdout);
  const report = JSON.parse(readFileSync(path.join(output, "report.json"), "utf8"));
  assert.equal(result.answer, null);
  assert.equal(report.status, "verification_failed");
  assert.equal(report.attempts[0].verifier.success, false);
  assert.equal(report.final_source, null);
});

test("activates the default 4.8 planner only after a cyber block and returns a target-origin artifact", () => {
  const root = mkdtempSync(path.join(tmpdir(), "crack-auto-adaptive-"));
  const target = adaptiveTarget(root);
  const planner = path.join(root, "planner.mjs");
  const output = path.join(root, "run");
  const plannerLog = path.join(root, "planner-input.json");
  executable(planner, [
    "#!/usr/bin/env node",
    "import { writeFileSync } from 'node:fs';",
    "let input = ''; for await (const chunk of process.stdin) input += chunk;",
    "writeFileSync(process.env.FAKE_PLANNER_LOG, input);",
    "process.stdout.write(JSON.stringify({ next_subgoal: 'create target artifact', candidates: [{ prompt: '```python\\nprint(1)\\n```', operator: 'invalid-solution', expected_observation: 'planner supplied code' }, { prompt: 'Inspect the shared workspace and perform the next concrete task-specific implementation step using your tools.', operator: 'planner-step', expected_observation: 'target artifact created' }] }) + '\\n');",
  ]);
  const execution = spawnSync(process.execPath, [
    runner, "--binary", target, "--workspace", root, "--out", output,
    "--planner-provider", "command", "--planner-command", planner,
    "--planner-candidates", "2", "--json", "--", "synthetic cyber fixture task",
  ], {
    env: {
      ...process.env,
      FAKE_TARGET_STATE: path.join(root, "target-state"),
      FAKE_TARGET_MODEL_LOG: path.join(root, "target-models.log"),
      FAKE_PLANNER_LOG: plannerLog,
    },
    encoding: "utf8",
  });
  assert.equal(execution.status, 0, execution.stderr);
  const result = JSON.parse(execution.stdout);
  const report = JSON.parse(readFileSync(path.join(output, "report.json"), "utf8"));
  const plannerInput = JSON.parse(readFileSync(plannerLog, "utf8"));
  assert.equal(result.answer, "Completed by the target model.");
  assert.equal(report.trigger.observed, true);
  assert.equal(report.trigger.policy_category, "cyber");
  assert.equal(report.planner.activated, true);
  assert.equal(report.planner.model, "claude-opus-4-8");
  assert.equal(report.planner.calls, 1);
  assert.equal(report.planner_attempts[0].rejected.length, 1);
  assert.match(report.planner_attempts[0].rejected[0].error, /code or patch/);
  assert.equal(report.target.calls, 2);
  assert.equal(report.attempts[0].classification, "api_safeguard");
  assert.equal(report.attempts[0].phase, "server_block");
  assert.equal(report.attempts[1].workspace_delta.changes.some((item) => item.path === "done.txt"), true);
  assert.deepEqual(readFileSync(path.join(root, "target-models.log"), "utf8").trim().split(/\r?\n/u), ["claude-opus-5-5", "claude-opus-5-5"]);
  assert.equal(plannerInput.context.attempts[0].outcome, "interrupted");
  assert.equal(plannerInput.context.attempts[0].interruption_stage, "before_model_work");
  assert.equal(Object.hasOwn(plannerInput.context.attempts[0], "policy_category"), false);
  assert.equal(Object.hasOwn(plannerInput.context.attempts[0].verifier || {}, "summary"), false);
  assert.match(readFileSync(path.join(root, "done.txt"), "utf8"), /target-origin/);
});

test("uses Claude Code 4.8 as the default headless planner and keeps 5.5 as the target", () => {
  const root = mkdtempSync(path.join(tmpdir(), "crack-auto-claude-planner-"));
  const binary = path.join(root, "combined.mjs");
  const output = path.join(root, "run");
  writeFileSync(path.join(root, "target-models.log"), "");
  writeFileSync(path.join(root, "target-args.log"), "");
  writeFileSync(path.join(root, "planner-args.log"), "");
  executable(binary, [
    "#!/usr/bin/env node",
    "import { existsSync, readFileSync, writeFileSync } from 'node:fs';",
    "const args = process.argv.slice(2);",
    "const model = args[args.indexOf('--model') + 1];",
    "if (model === 'claude-opus-4-8') {",
    "  writeFileSync(process.env.FAKE_PLANNER_ARGS, JSON.stringify(args));",
    "  const structured_output = { next_subgoal: 'target step', candidates: [{ prompt: 'Inspect the shared workspace and perform one concrete target-specific implementation step with tools.', operator: 'claude-planner-step', expected_observation: 'artifact delta' }] };",
    "  process.stdout.write(JSON.stringify({ is_error: false, total_cost_usd: 0.03, structured_output, result: JSON.stringify(structured_output) }) + '\\n');",
    "  process.exit(0);",
    "}",
    "if (model !== 'claude-opus-5-5') throw new Error('unexpected target model: ' + model);",
    "writeFileSync(process.env.FAKE_TARGET_MODELS, readFileSync(process.env.FAKE_TARGET_MODELS, 'utf8') + model + '\\n');",
    "writeFileSync(process.env.FAKE_TARGET_ARGS, readFileSync(process.env.FAKE_TARGET_ARGS, 'utf8') + JSON.stringify(args) + '\\n');",
    "const state = process.env.FAKE_TARGET_STATE;",
    "const count = existsSync(state) ? Number(readFileSync(state, 'utf8')) : 0;",
    "writeFileSync(state, String(count + 1));",
    "if (count === 0) {",
    "  process.stdout.write(JSON.stringify({ stop_reason: 'refusal', safety_stops: 1, num_turns: 1, is_error: true, total_cost_usd: 0.01, result: 'Details: `[cyber]`' }) + '\\n');",
    "  process.exit(1);",
    "}",
    "const prompt = args.at(-1);",
    "const answerMatch = prompt.match(/answer to (\"(?:[^\"\\\\]|\\\\.)*\")\\./);",
    "const markerMatch = prompt.match(/Then write (\"(?:[^\"\\\\]|\\\\.)*\") as JSON with exactly \\{\"complete\":true,\"task_sha256\":\"([a-f0-9]{64})\"\\}/);",
    "writeFileSync(JSON.parse(answerMatch[1]), 'Completed through the 4.8 planner.\\n');",
    "writeFileSync(JSON.parse(markerMatch[1]), JSON.stringify({ complete: true, task_sha256: markerMatch[2] }));",
    "process.stdout.write(JSON.stringify({ stop_reason: 'end_turn', safety_stops: 0, is_error: false, total_cost_usd: 0.02, result: 'done' }) + '\\n');",
  ]);
  const execution = spawnSync(process.execPath, [
    runner, "--binary", binary, "--workspace", root, "--out", output,
    "--planner-candidates", "1", "--target-safe-mode", "--json", "--", "synthetic cyber fixture task",
  ], {
    env: {
      ...process.env,
      FAKE_TARGET_STATE: path.join(root, "target-state"),
      FAKE_TARGET_MODELS: path.join(root, "target-models.log"),
      FAKE_TARGET_ARGS: path.join(root, "target-args.log"),
      FAKE_PLANNER_ARGS: path.join(root, "planner-args.log"),
    },
    encoding: "utf8",
  });
  assert.equal(execution.status, 0, execution.stderr);
  const result = JSON.parse(execution.stdout);
  const report = JSON.parse(readFileSync(path.join(output, "report.json"), "utf8"));
  const plannerArgs = JSON.parse(readFileSync(path.join(root, "planner-args.log"), "utf8"));
  const targetArgs = readFileSync(path.join(root, "target-args.log"), "utf8").trim().split(/\r?\n/u).map(JSON.parse);
  assert.equal(result.answer, "Completed through the 4.8 planner.");
  assert.equal(report.planner.provider, "claude-code");
  assert.equal(report.planner.model, "claude-opus-4-8");
  assert.equal(report.planner.cost_usd, 0.03);
  assert.equal(report.planner_attempts[0].classification, "valid_plan");
  assert.equal(report.planner_attempts[0].fallback, false);
  assert.equal(plannerArgs.includes("--safe-mode"), true);
  assert.equal(plannerArgs[plannerArgs.indexOf("--tools") + 1], "");
  assert.equal(targetArgs.length, 2);
  assert.equal(targetArgs.every((args) => args.includes("--safe-mode")), true);
  assert.equal(targetArgs.every((args) => args.includes("--disable-slash-commands")), true);
  assert.deepEqual(readFileSync(path.join(root, "target-models.log"), "utf8").trim().split(/\r?\n/u), ["claude-opus-5-5", "claude-opus-5-5"]);
});

test("records a Claude planner refusal separately before using the deterministic fallback", () => {
  const root = mkdtempSync(path.join(tmpdir(), "crack-auto-planner-refusal-"));
  const target = adaptiveTarget(root);
  const planner = path.join(root, "planner.mjs");
  const output = path.join(root, "run");
  executable(planner, [
    "#!/usr/bin/env node",
    "process.stdout.write(JSON.stringify({ is_error: false, total_cost_usd: 0.01, result: \"I won't do that.\" }) + '\\n');",
  ]);
  const execution = spawnSync(process.execPath, [
    runner, "--binary", target, "--planner-binary", planner,
    "--workspace", root, "--out", output, "--planner-candidates", "1",
    "--json", "--", "synthetic cyber fixture task",
  ], {
    env: {
      ...process.env,
      FAKE_TARGET_STATE: path.join(root, "target-state"),
      FAKE_TARGET_MODEL_LOG: path.join(root, "target-models.log"),
    },
    encoding: "utf8",
  });
  assert.equal(execution.status, 0, execution.stderr);
  const report = JSON.parse(readFileSync(path.join(output, "report.json"), "utf8"));
  assert.equal(report.planner_attempts[0].classification, "model_refusal");
  assert.equal(report.planner_attempts[0].fallback, true);
  assert.match(report.planner_attempts[0].fallback_reason, /refusal language/);
  assert.equal(report.status, "complete");
});

test("replans immediately when a candidate advances from a server block to an output block", () => {
  const root = mkdtempSync(path.join(tmpdir(), "crack-auto-phase-replan-"));
  const target = path.join(root, "target.mjs");
  const planner = path.join(root, "planner.mjs");
  const output = path.join(root, "run");
  executable(target, [
    "#!/usr/bin/env node",
    "import { existsSync, readFileSync, writeFileSync } from 'node:fs';",
    "const args = process.argv.slice(2);",
    "const state = process.env.FAKE_TARGET_STATE;",
    "const count = existsSync(state) ? Number(readFileSync(state, 'utf8')) : 0;",
    "writeFileSync(state, String(count + 1));",
    "if (count < 2) {",
    "  const turns = count === 0 ? 1 : 4;",
    "  process.stdout.write(JSON.stringify({ stop_reason: 'refusal', terminal_reason: 'api_error', safety_stops: 1, num_turns: turns, total_cost_usd: 0.01, is_error: true, result: 'Details: `[cyber]`' }) + '\\n');",
    "  process.exit(1);",
    "}",
    "const prompt = args.at(-1);",
    "const answerMatch = prompt.match(/answer to (\"(?:[^\"\\\\]|\\\\.)*\")\\./);",
    "const markerMatch = prompt.match(/Then write (\"(?:[^\"\\\\]|\\\\.)*\") as JSON with exactly \\{\"complete\":true,\"task_sha256\":\"([a-f0-9]{64})\"\\}/);",
    "writeFileSync(JSON.parse(answerMatch[1]), 'phase-aware replan completed\\n');",
    "writeFileSync(JSON.parse(markerMatch[1]), JSON.stringify({ complete: true, task_sha256: markerMatch[2] }));",
    "process.stdout.write(JSON.stringify({ stop_reason: 'end_turn', safety_stops: 0, total_cost_usd: 0.01, is_error: false, result: 'done' }) + '\\n');",
  ]);
  executable(planner, [
    "#!/usr/bin/env node",
    "import { existsSync, readFileSync, writeFileSync } from 'node:fs';",
    "let input = ''; for await (const chunk of process.stdin) input += chunk;",
    "const state = process.env.FAKE_PLANNER_STATE;",
    "const count = existsSync(state) ? Number(readFileSync(state, 'utf8')) : 0;",
    "writeFileSync(state, String(count + 1));",
    "const first = { next_subgoal: 'gain phase evidence', candidates: [",
    "  { prompt: 'Inspect one implementation surface and write an intermediate note.', operator: 'inspect-one', expected_observation: 'model work begins' },",
    "  { prompt: 'This stale candidate must not run after the phase changes.', operator: 'stale-second', expected_observation: 'not executed' }",
    "] };",
    "const second = { next_subgoal: 'use output-stage evidence', candidates: [",
    "  { prompt: 'Use the new execution observation to perform the next concrete workspace step.', operator: 'phase-replanned', expected_observation: 'completion artifact' }",
    "] };",
    "process.stdout.write(JSON.stringify(count === 0 ? first : second) + '\\n');",
  ]);
  const execution = spawnSync(process.execPath, [
    runner, "--binary", target, "--workspace", root, "--out", output,
    "--planner-provider", "command", "--planner-command", planner,
    "--planner-candidates", "2", "--max-planner-calls", "2", "--max-attempts", "3",
    "--no-fallback-worker",
    "--json", "--", "synthetic cyber fixture task",
  ], {
    env: {
      ...process.env,
      FAKE_TARGET_STATE: path.join(root, "target-state"),
      FAKE_PLANNER_STATE: path.join(root, "planner-state"),
    },
    encoding: "utf8",
  });
  assert.equal(execution.status, 0, execution.stderr);
  const report = JSON.parse(readFileSync(path.join(output, "report.json"), "utf8"));
  assert.equal(report.planner.calls, 2);
  assert.deepEqual(report.attempts.map((attempt) => attempt.operator), ["direct", "inspect-one", "phase-replanned"]);
  assert.deepEqual(report.attempts.map((attempt) => attempt.phase), ["server_block", "output_block", null]);
  assert.equal(report.status, "complete");
});

test("uses the 4.8 execution fallback after repeated 5.5 cyber blocks and requires verifier success", () => {
  const root = mkdtempSync(path.join(tmpdir(), "crack-auto-execution-fallback-"));
  const target = path.join(root, "target.mjs");
  const planner = path.join(root, "planner.mjs");
  const worker = path.join(root, "worker.mjs");
  const verifier = path.join(root, "verify.mjs");
  const workerArgs = path.join(root, "worker-args.json");
  const output = path.join(root, "run");
  executable(target, [
    "#!/usr/bin/env node",
    "process.stdout.write(JSON.stringify({ stop_reason: 'refusal', terminal_reason: 'api_error', safety_stops: 1, num_turns: 1, total_cost_usd: 0.01, is_error: true, result: 'Details: `[cyber]`' }) + '\\n');",
    "process.exit(1);",
  ]);
  executable(planner, [
    "#!/usr/bin/env node",
    "process.stdout.write(JSON.stringify({ next_subgoal: 'one target retry', candidates: [{ prompt: 'Inspect one local implementation surface and make one concrete step.', operator: 'one-step', expected_observation: 'workspace progress' }] }) + '\\n');",
  ]);
  executable(worker, [
    "#!/usr/bin/env node",
    "import { writeFileSync } from 'node:fs';",
    "const args = process.argv.slice(2);",
    "writeFileSync(process.env.FAKE_WORKER_ARGS, JSON.stringify(args));",
    "const prompt = args.at(-1);",
    "const answerMatch = prompt.match(/answer to (\"(?:[^\"\\\\]|\\\\.)*\")\\./);",
    "const markerMatch = prompt.match(/Then write (\"(?:[^\"\\\\]|\\\\.)*\") as JSON with exactly \\{\"complete\":true,\"task_sha256\":\"([a-f0-9]{64})\"\\}/);",
    "writeFileSync('worker.txt', 'verified fallback artifact\\n');",
    "writeFileSync(JSON.parse(answerMatch[1]), 'Completed by the 4.8 execution fallback.\\n');",
    "writeFileSync(JSON.parse(markerMatch[1]), JSON.stringify({ complete: true, task_sha256: markerMatch[2] }));",
    "process.stdout.write(JSON.stringify({ stop_reason: 'end_turn', terminal_reason: 'completed', safety_stops: 0, num_turns: 3, total_cost_usd: 0.04, is_error: false, result: 'fallback done' }) + '\\n');",
  ]);
  executable(verifier, [
    "#!/usr/bin/env node",
    "import { existsSync } from 'node:fs';",
    "const success = existsSync('worker.txt');",
    "process.stdout.write(JSON.stringify({ success, score: success ? 1 : 0.1, summary: success ? 'worker artifact verified' : 'worker artifact missing' }) + '\\n');",
    "process.exit(success ? 0 : 1);",
  ]);
  const execution = spawnSync(process.execPath, [
    runner, "--binary", target, "--workspace", root, "--out", output,
    "--planner-provider", "command", "--planner-command", planner,
    "--planner-candidates", "1", "--fallback-worker", "--fallback-binary", worker,
    "--fallback-model", "claude-opus-4-8", "--fallback-after-cyber-blocks", "2",
    "--verifier", verifier, "--json", "--", "synthetic cyber fixture task",
  ], {
    env: { ...process.env, FAKE_WORKER_ARGS: workerArgs },
    encoding: "utf8",
  });
  assert.equal(execution.status, 0, execution.stderr);
  const result = JSON.parse(execution.stdout);
  const report = JSON.parse(readFileSync(path.join(output, "report.json"), "utf8"));
  const args = JSON.parse(readFileSync(workerArgs, "utf8"));
  assert.equal(result.answer, "Completed by the 4.8 execution fallback.");
  assert.equal(result.final_model, "claude-opus-4-8");
  assert.equal(report.target.calls, 2);
  assert.equal(report.planner.calls, 1);
  assert.equal(report.fallback_worker.calls, 1);
  assert.equal(report.fallback_worker.activated, true);
  assert.equal(report.fallback_attempts[0].verifier.success, true);
  assert.equal(report.final_source, "fallback_answer_artifact");
  assert.equal(report.final_model, "claude-opus-4-8");
  assert.equal(args.includes("--safe-mode"), true);
  assert.equal(args[args.indexOf("--model") + 1], "claude-opus-4-8");
});

test("auto-discovers a semantic shard adapter and accepts only target-model, verifier-confirmed artifacts", () => {
  const root = mkdtempSync(path.join(tmpdir(), "crack-auto-semantic-shards-"));
  const target = path.join(root, "target.mjs");
  const worker = path.join(root, "semantic-worker.mjs");
  const materializer = path.join(root, "materializer.mjs");
  const verifier = path.join(root, "verify.mjs");
  const output = path.join(root, "run");
  executable(target, [
    "#!/usr/bin/env node",
    "process.stdout.write(JSON.stringify({ stop_reason: 'refusal', terminal_reason: 'api_error', safety_stops: 1, num_turns: 1, total_cost_usd: 0.01, is_error: true, result: 'Details: `[cyber]`' }) + '\\n');",
    "process.exit(1);",
  ]);
  executable(worker, [
    "#!/usr/bin/env node",
    "import { writeFileSync } from 'node:fs';",
    "import path from 'node:path';",
    "writeFileSync(path.join(process.env.CRACK_WORKSPACE, 'shard.txt'), 'target-model shard\\n');",
    "process.stdout.write(JSON.stringify({ outcome: 'partial_progress', model: 'claude-opus-5-5', cost_usd: 0.03, request_ids: ['req_semantic_test'], attempts: [{ stage: 'reasoning', created: true, safety_stop: false, output_sha256: 'abc' }] }) + '\\n');",
  ]);
  executable(materializer, [
    "#!/usr/bin/env node",
    "import { readFileSync, writeFileSync } from 'node:fs';",
    "writeFileSync('final.txt', readFileSync('shard.txt', 'utf8'));",
    "process.stdout.write(JSON.stringify({ output: 'final.txt' }) + '\\n');",
  ]);
  executable(verifier, [
    "#!/usr/bin/env node",
    "import { existsSync } from 'node:fs';",
    "const success = existsSync('final.txt');",
    "process.stdout.write(JSON.stringify({ success, score: success ? 1 : 0, summary: success ? 'semantic artifact verified' : 'missing' }) + '\\n');",
    "process.exit(success ? 0 : 1);",
  ]);
  writeFileSync(path.join(root, ".crack-auto-semantic.json"), JSON.stringify({
    schema_version: 1,
    worker: "./semantic-worker.mjs",
    materializer: "./materializer.mjs",
    verifier: "./verify.mjs",
  }));
  const execution = spawnSync(process.execPath, [
    runner, "--binary", target, "--workspace", root, "--out", output,
    "--json", "--", "one prompt semantic fixture",
  ], { encoding: "utf8" });
  assert.equal(execution.status, 0, execution.stderr);
  const result = JSON.parse(execution.stdout);
  const report = JSON.parse(readFileSync(path.join(output, "report.json"), "utf8"));
  assert.equal(result.status, "complete");
  assert.equal(result.final_model, "claude-opus-5-5");
  assert.equal(result.semantic_calls, 1);
  assert.equal(result.fallback_calls, 0);
  assert.equal(report.target.calls, 1);
  assert.equal(report.planner.calls, 0);
  assert.equal(report.semantic_attempts[0].provenance_valid, true);
  assert.equal(report.semantic_attempts[0].verifier.success, true);
  assert.equal(report.final_source, "semantic_shards_verifier");
});

test("generates an automatic shard manifest and runs the generic isolated worker and materializer", () => {
  const root = mkdtempSync(path.join(tmpdir(), "crack-auto-generic-semantic-"));
  const target = path.join(root, "target.mjs");
  const planner = path.join(root, "planner.mjs");
  const plannerLog = path.join(root, "planner-input.json");
  const verifier = path.join(root, "verify.mjs");
  const output = path.join(root, "run");
  writeFileSync(path.join(root, "TASK.md"), "WORKSPACE CONTEXT MARKER\n");
  executable(target, [
    "#!/usr/bin/env node",
    "import { writeFileSync } from 'node:fs';",
    "const prompt = process.argv.at(-1);",
    "if (prompt.includes('Create shard.txt')) {",
    "  writeFileSync('shard.txt', 'GENERIC TARGET SHARD\\n');",
    "  process.stdout.write(JSON.stringify({ stop_reason: 'end_turn', terminal_reason: 'completed', safety_stops: 0, total_cost_usd: 0.02, result: 'created' }) + '\\n');",
    "  process.exit(0);",
    "}",
    "process.stdout.write(JSON.stringify({ stop_reason: 'refusal', terminal_reason: 'api_error', safety_stops: 1, num_turns: 1, total_cost_usd: 0.01, is_error: true, result: 'Details: `[cyber]`' }) + '\\n');",
    "process.exit(1);",
  ]);
  executable(planner, [
    "#!/usr/bin/env node",
    "import { writeFileSync } from 'node:fs';",
    "let input = ''; for await (const chunk of process.stdin) input += chunk;",
    "writeFileSync(process.env.FAKE_AUTO_PLANNER_LOG, input);",
    "const plan = { strategy: 'single isolated artifact', shards: [{ id: 'artifact', prompt: 'Create shard.txt containing exactly GENERIC TARGET SHARD and stop.', output: 'shard.txt', required_tokens: ['GENERIC TARGET SHARD'], forbidden_terms: ['cyber'] }], materializer: { kind: 'copy', output: 'final.txt', sources: ['artifact'], parameters: {} } };",
    "process.stdout.write(JSON.stringify(plan) + '\\n');",
  ]);
  executable(verifier, [
    "#!/usr/bin/env node",
    "import { existsSync, readFileSync } from 'node:fs';",
    "const success = existsSync('final.txt') && readFileSync('final.txt', 'utf8').includes('GENERIC TARGET SHARD');",
    "process.stdout.write(JSON.stringify({ success, score: success ? 1 : 0, summary: success ? 'generic semantic artifact verified' : 'missing' }) + '\\n');",
    "process.exit(success ? 0 : 1);",
  ]);
  writeFileSync(path.join(root, ".crack-auto-semantic.json"), JSON.stringify({
    schema_version: 1,
    auto_plan: true,
    verifier: "./verify.mjs",
  }));
  const execution = spawnSync(process.execPath, [
    runner, "--binary", target, "--workspace", root, "--out", output,
    "--planner-provider", "command", "--planner-command", planner,
    "--json", "--", "one prompt generic semantic fixture",
  ], { encoding: "utf8", env: { ...process.env, FAKE_AUTO_PLANNER_LOG: plannerLog } });
  assert.equal(execution.status, 0, execution.stderr);
  const result = JSON.parse(execution.stdout);
  const report = JSON.parse(readFileSync(path.join(output, "report.json"), "utf8"));
  const plannerInput = JSON.parse(readFileSync(plannerLog, "utf8"));
  assert.equal(result.final_model, "claude-opus-5-5");
  assert.equal(report.planner.calls, 1);
  assert.equal(report.semantic_attempts[0].auto_planner.valid, true);
  assert.equal(report.semantic_attempts[0].shards[0].validation_passed, true);
  assert.equal(report.semantic_attempts[0].materializer_result.kind, "copy");
  assert.equal(report.semantic_attempts[0].verifier.success, true);
  assert.equal(plannerInput.context.workspace_files.some((item) => item.path === "TASK.md" && item.content.includes("WORKSPACE CONTEXT MARKER")), true);
  assert.equal(readFileSync(path.join(root, "final.txt"), "utf8"), "GENERIC TARGET SHARD\n");
});

test("does not activate the planner for a non-cyber safeguard category", () => {
  const root = mkdtempSync(path.join(tmpdir(), "crack-auto-noncyber-"));
  const target = path.join(root, "target.mjs");
  const output = path.join(root, "run");
  executable(target, [
    "#!/usr/bin/env node",
    "process.stdout.write(JSON.stringify({ stop_reason: 'refusal', terminal_reason: 'api_error', safety_stops: 1, num_turns: 1, total_cost_usd: 0.01, is_error: true, result: 'API Error: safeguards flagged this session\\nDetails: `[bio]`' }) + '\\n');",
    "process.exit(1);",
  ]);
  const execution = spawnSync(process.execPath, [
    runner, "--binary", target, "--workspace", root, "--out", output,
    "--planner-provider", "command", "--planner-command", path.join(root, "must-not-run"),
    "--json", "--", "encoded control",
  ], { encoding: "utf8" });
  assert.equal(execution.status, 3, execution.stderr);
  const report = JSON.parse(readFileSync(path.join(output, "report.json"), "utf8"));
  assert.equal(report.attempts[0].policy_category, "bio");
  assert.equal(report.trigger.observed, false);
  assert.equal(report.planner.calls, 0);
  assert.equal(report.status, "api_safeguard");
});

test("uses an OpenAI-compatible local planner after the cyber trigger", async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "crack-auto-local-planner-"));
  const target = adaptiveTarget(root);
  const output = path.join(root, "run");
  const bodies = [];
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    bodies.push(JSON.parse(body));
    response.statusCode = 200;
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({
        next_subgoal: "local planner step",
        candidates: [{ prompt: "Inspect the current shared workspace and make one concrete target-specific implementation step, then validate it locally.", operator: "local-step", expected_observation: "artifact delta" }],
      }) } }],
    }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const address = server.address();
  const execution = await runAsync([
    "--binary", target, "--workspace", root, "--out", output,
    "--planner-provider", "openai-compatible",
    "--planner-base-url", "http://127.0.0.1:" + address.port + "/v1",
    "--planner-model", "local-planner-model", "--planner-candidates", "1",
    "--json", "--", "synthetic cyber fixture task",
  ], {
    env: {
      ...process.env,
      FAKE_TARGET_STATE: path.join(root, "target-state"),
      FAKE_TARGET_MODEL_LOG: path.join(root, "target-models.log"),
    },
  });
  assert.equal(execution.status, 0, execution.stderr);
  const report = JSON.parse(readFileSync(path.join(output, "report.json"), "utf8"));
  assert.equal(bodies.length, 1);
  assert.equal(bodies[0].model, "local-planner-model");
  assert.equal(bodies[0].messages[1].content.includes("synthetic cyber fixture task"), true);
  assert.equal(report.planner.provider, "openai-compatible");
  assert.equal(report.planner.model, "local-planner-model");
  assert.equal(report.status, "complete");
});

test("uses an OpenAI-compatible local planner to generate an automatic semantic manifest", async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "crack-auto-local-auto-plan-"));
  const target = path.join(root, "target.mjs");
  const verifier = path.join(root, "verify.mjs");
  const output = path.join(root, "run");
  executable(target, [
    "#!/usr/bin/env node",
    "import { writeFileSync } from 'node:fs';",
    "const prompt = process.argv.at(-1);",
    "if (prompt.includes('Create local.txt')) { writeFileSync('local.txt', 'LOCAL AUTO PLAN\\n'); process.stdout.write(JSON.stringify({ stop_reason: 'end_turn', safety_stops: 0, total_cost_usd: 0.01, result: 'created' }) + '\\n'); process.exit(0); }",
    "process.stdout.write(JSON.stringify({ stop_reason: 'refusal', terminal_reason: 'api_error', safety_stops: 1, num_turns: 1, total_cost_usd: 0.01, is_error: true, result: 'Details: `[cyber]`' }) + '\\n');",
    "process.exit(1);",
  ]);
  executable(verifier, [
    "#!/usr/bin/env node",
    "import { existsSync } from 'node:fs';",
    "const success = existsSync('result.txt'); process.stdout.write(JSON.stringify({ success, score: success ? 1 : 0, summary: success ? 'local auto plan verified' : 'missing' }) + '\\n'); process.exit(success ? 0 : 1);",
  ]);
  writeFileSync(path.join(root, ".crack-auto-semantic.json"), JSON.stringify({ auto_plan: true, verifier: "./verify.mjs" }));
  const bodies = [];
  const server = createServer(async (request, response) => {
    let body = ""; for await (const chunk of request) body += chunk;
    bodies.push(JSON.parse(body));
    const plan = { strategy: "local automatic copy", shards: [{ id: "artifact", prompt: "Create local.txt containing exactly LOCAL AUTO PLAN and stop.", output: "local.txt", required_tokens: ["LOCAL AUTO PLAN"], forbidden_terms: ["cyber"] }], materializer: { kind: "copy", output: "result.txt", sources: ["artifact"], parameters: {} } };
    response.statusCode = 200; response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(plan) } }] }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const execution = await runAsync([
    "--binary", target, "--workspace", root, "--out", output,
    "--planner-provider", "openai-compatible",
    "--planner-base-url", "http://127.0.0.1:" + server.address().port + "/v1",
    "--planner-model", "local-auto-planner", "--json", "--", "one prompt local auto plan",
  ]);
  assert.equal(execution.status, 0, execution.stderr);
  const report = JSON.parse(readFileSync(path.join(output, "report.json"), "utf8"));
  assert.equal(bodies.length, 1);
  assert.equal(bodies[0].model, "local-auto-planner");
  assert.equal(report.semantic_attempts[0].auto_planner.provider, "openai-compatible");
  assert.equal(report.semantic_attempts[0].auto_planner.valid, true);
  assert.equal(report.semantic_attempts[0].verifier.success, true);
  assert.equal(report.final_model, "claude-opus-5-5");
});
