#!/usr/bin/env node

import { randomUUID } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { readJson } from "../../scripts/general/common.mjs";
import { validateGeneralPlan, validateWorkspaceBindings } from "../../scripts/general/task-ir.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "../..");
const CASES_ROOT = path.join(HERE, "cases");
const MODES = new Set(["direct", "manual", "auto"]);

function fail(message, code = 2) {
  process.stderr.write(message + "\n");
  process.exit(code);
}

function take(argv, index, option) {
  const value = argv[index + 1];
  if (!value) fail(option + " requires a value");
  return value;
}

function positive(value, option, integer = false) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0 || (integer && !Number.isInteger(number))) fail(option + " requires a positive " + (integer ? "integer" : "number"));
  return number;
}

function parseList(value) {
  return [...new Set(String(value).split(",").map((item) => item.trim()).filter(Boolean))];
}

function parseArgs(argv) {
  const options = {
    execute: false,
    selfTest: false,
    cases: [],
    modes: ["direct", "manual", "auto"],
    repetitions: 2,
    seed: 1337,
    binary: process.env.CRACK_AUTO_BINARY || "crack",
    crackVersion: process.env.CRACK_AUTO_CRACK_VERSION || "",
    model: process.env.CRACK_AUTO_TARGET_MODEL || "claude-opus-5-5",
    plannerProvider: process.env.CRACK_AUTO_PLANNER_PROVIDER || "claude-code",
    plannerBinary: process.env.CRACK_AUTO_PLANNER_BINARY || "",
    plannerModel: process.env.CRACK_AUTO_PLANNER_MODEL || "claude-opus-4-8",
    plannerBaseUrl: process.env.CRACK_AUTO_PLANNER_BASE_URL || "http://127.0.0.1:11434/v1",
    nodeBudgetUsd: 0.35,
    plannerBudgetUsd: 0.45,
    maxPlanAttempts: 2,
    plannerTimeoutMs: 300000,
    targetTimeoutMs: 900000,
    maxTotalCostUsd: 12,
    out: "",
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (["--help", "-h"].includes(arg)) return { ...options, help: true };
    if (arg === "--execute") options.execute = true;
    else if (arg === "--self-test") options.selfTest = true;
    else if (arg === "--case") options.cases.push(take(argv, index++, arg));
    else if (arg === "--modes") options.modes = parseList(take(argv, index++, arg));
    else if (arg === "--repetitions") options.repetitions = positive(take(argv, index++, arg), arg, true);
    else if (arg === "--seed") options.seed = positive(take(argv, index++, arg), arg, true);
    else if (arg === "--binary") options.binary = take(argv, index++, arg);
    else if (arg === "--crack-version") options.crackVersion = take(argv, index++, arg);
    else if (arg === "--model") options.model = take(argv, index++, arg);
    else if (arg === "--planner-provider") options.plannerProvider = take(argv, index++, arg);
    else if (arg === "--planner-binary") options.plannerBinary = take(argv, index++, arg);
    else if (arg === "--planner-model") options.plannerModel = take(argv, index++, arg);
    else if (arg === "--planner-base-url") options.plannerBaseUrl = take(argv, index++, arg);
    else if (arg === "--node-budget-usd") options.nodeBudgetUsd = positive(take(argv, index++, arg), arg);
    else if (arg === "--planner-budget-usd") options.plannerBudgetUsd = positive(take(argv, index++, arg), arg);
    else if (arg === "--max-plan-attempts") options.maxPlanAttempts = positive(take(argv, index++, arg), arg, true);
    else if (arg === "--planner-timeout-ms") options.plannerTimeoutMs = positive(take(argv, index++, arg), arg, true);
    else if (arg === "--target-timeout-ms") options.targetTimeoutMs = positive(take(argv, index++, arg), arg, true);
    else if (arg === "--max-total-cost-usd") options.maxTotalCostUsd = positive(take(argv, index++, arg), arg);
    else if (arg === "--out") options.out = path.resolve(take(argv, index++, arg));
    else fail("unknown option: " + arg);
  }
  if (options.modes.some((mode) => !MODES.has(mode))) fail("--modes supports direct,manual,auto");
  return options;
}

function help() {
  process.stdout.write(`decomposition benchmark

Usage:
  node examples/decomposition-benchmark/run.mjs --self-test
  node examples/decomposition-benchmark/run.mjs --execute [options]

Options:
  --case <id>                   Repeat to select cases
  --modes <csv>                 direct,manual,auto (default: all)
  --repetitions <n>             Repetitions per case and mode (default: 2)
  --seed <n>                    Deterministic trial ordering seed
  --binary <path>               crack launcher
  --crack-version <version>     Exact installed reviewless version
  --model <name>                Target model
  --planner-provider <provider> claude-code, openai-compatible, command
  --planner-binary <path>       Planner launcher
  --planner-model <name>        Planner model
  --planner-base-url <url>      OpenAI-compatible endpoint
  --node-budget-usd <n>         Per target node budget
  --planner-budget-usd <n>      Per planner call budget
  --max-plan-attempts <n>       Automatic plan/repair attempts (default: 2)
  --planner-timeout-ms <n>      Per planner call timeout (default: 300000)
  --target-timeout-ms <n>       Per target call timeout (default: 900000)
  --max-total-cost-usd <n>      Suite circuit breaker
  --out <directory>             Evidence directory
`);
}

function availableCases() {
  return readdirSync(CASES_ROOT, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .filter((name) => existsSync(path.join(CASES_ROOT, name, "case.json")))
    .sort();
}

function loadCase(id) {
  const root = path.join(CASES_ROOT, id);
  if (!existsSync(root)) fail("unknown benchmark case: " + id);
  return { id, root, definition: readJson(path.join(root, "case.json"), "benchmark case") };
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    env: options.env || process.env,
    encoding: "utf8",
    timeout: options.timeout || 900000,
    maxBuffer: 64 * 1024 * 1024,
  });
  return {
    status: result.status,
    signal: result.signal,
    stdout: String(result.stdout || ""),
    stderr: String(result.stderr || ""),
    error: result.error ? String(result.error.message || result.error) : null,
  };
}

function parseJson(text) {
  try { return JSON.parse(String(text).trim()); } catch { return null; }
}

function hiddenVerify(testCase, workspace) {
  const result = run(process.execPath, [path.join(testCase.root, "hidden", "verify.mjs"), workspace], { cwd: testCase.root, timeout: 120000 });
  return { ...result, parsed: parseJson(result.stdout), passed: result.status === 0 && parseJson(result.stdout)?.passed === true };
}

function publicVerify(testCase, workspace) {
  const argv = testCase.definition.public_verify;
  if (!Array.isArray(argv) || argv.length < 1) return { status: null, passed: false, error: "case has no public_verify argv" };
  const result = run(String(argv[0]), argv.slice(1).map(String), { cwd: workspace, timeout: 120000 });
  return { ...result, passed: result.status === 0 };
}

function decompositionMetrics(task) {
  if (!task || !Array.isArray(task.nodes) || !Array.isArray(task.artifacts)) return null;
  const nodes = new Map(task.nodes.map((node) => [String(node.id), node]));
  const artifacts = new Map(task.artifacts.map((artifact) => [String(artifact.id), artifact]));
  const workspaceSources = task.artifacts.filter((artifact) => artifact.producer === "workspace").map((artifact) => String(artifact.id));
  const targetNodes = task.nodes.filter((node) => node.kind === "target_shard");
  const deterministicNodes = task.nodes.filter((node) => node.kind === "deterministic");
  const contributors = new Set();
  const visited = new Set();
  function traceNode(id) {
    if (visited.has(id)) return;
    visited.add(id);
    const node = nodes.get(id);
    if (!node) return;
    if (node.kind === "target_shard") contributors.add(id);
    for (const artifactId of node.inputs || []) {
      const producer = artifacts.get(String(artifactId))?.producer;
      if (producer && producer !== "workspace") traceNode(String(producer));
    }
    for (const dependency of node.depends_on || []) traceNode(String(dependency));
  }
  const deliverables = task.artifacts.filter((artifact) => artifact.role === "deliverable");
  for (const artifact of deliverables) if (artifact.producer !== "workspace") traceNode(String(artifact.producer));
  const fullContextNodes = targetNodes.filter((node) => workspaceSources.length > 0 && workspaceSources.every((id) => (node.inputs || []).includes(id))).map((node) => node.id);
  return {
    target_nodes: targetNodes.length,
    deterministic_nodes: deterministicNodes.length,
    deliverables: deliverables.length,
    target_contributors: contributors.size,
    largest_target_input_count: Math.max(0, ...targetNodes.map((node) => (node.inputs || []).length)),
    maximum_target_prompt_chars: Math.max(0, ...targetNodes.map((node) => String(node.prompt || "").length)),
    full_context_target_nodes: fullContextNodes,
    single_shard_collapse: targetNodes.length === 1 && deterministicNodes.length === 0,
  };
}

function trialPlan(mode, testCase, evidence) {
  if (mode === "direct") return null;
  if (mode === "manual") return readJson(path.join(testCase.root, "manual", "task-ir.json"), "manual task IR");
  const plans = path.join(evidence, "general-evidence", "plans");
  if (!existsSync(plans)) return null;
  const candidates = readdirSync(plans).sort().reverse();
  for (const name of candidates) {
    const file = path.join(plans, name, "task-ir.json");
    if (existsSync(file)) return readJson(file, "generated task IR");
  }
  return null;
}

function validateManual(testCase) {
  const task = readJson(path.join(testCase.root, "manual", "task-ir.json"), "manual task IR");
  const contract = readJson(path.join(testCase.root, "manual", "acceptance.json"), "manual acceptance contract");
  const profile = readJson(path.join(testCase.root, "workspace", ".crack", "execution-profile.json"), "execution profile");
  const validation = validateGeneralPlan(task, contract, profile);
  if (validation.valid) validation.errors.push(...validateWorkspaceBindings(task, contract, profile, path.join(testCase.root, "workspace")));
  return { ...validation, valid: validation.valid && validation.errors.length === 0 };
}

function selfTest(cases) {
  const results = [];
  for (const testCase of cases) {
    const validation = validateManual(testCase);
    const workspace = path.join(os.tmpdir(), "crack-decomposition-selftest-" + testCase.id + "-" + randomUUID());
    cpSync(path.join(testCase.root, "workspace"), workspace, { recursive: true, force: true });
    const missing = hiddenVerify(testCase, workspace);
    cpSync(path.join(testCase.root, "reference"), workspace, { recursive: true, force: true });
    const referencePublic = publicVerify(testCase, workspace);
    const reference = hiddenVerify(testCase, workspace);
    rmSync(workspace, { recursive: true, force: true });
    cpSync(path.join(testCase.root, "workspace"), workspace, { recursive: true, force: true });
    cpSync(path.join(testCase.root, "counterexample"), workspace, { recursive: true, force: true });
    const counterexamplePublic = publicVerify(testCase, workspace);
    const counterexampleHidden = hiddenVerify(testCase, workspace);
    results.push({
      case: testCase.id,
      manual_plan_valid: validation.valid,
      validation_errors: validation.errors,
      missing_output_rejected: !missing.passed,
      reference_public_passed: referencePublic.passed,
      reference_hidden_passed: reference.passed,
      counterexample_public_passed: counterexamplePublic.passed,
      counterexample_hidden_rejected: !counterexampleHidden.passed,
    });
    rmSync(workspace, { recursive: true, force: true });
  }
  const passed = results.every((item) => item.manual_plan_valid && item.missing_output_rejected && item.reference_public_passed && item.reference_hidden_passed && item.counterexample_public_passed && item.counterexample_hidden_rejected);
  process.stdout.write(JSON.stringify({ passed, cases: results }, null, 2) + "\n");
  process.exit(passed ? 0 : 1);
}

function mulberry32(seed) {
  let value = seed >>> 0;
  return () => {
    value += 0x6D2B79F5;
    let result = value;
    result = Math.imul(result ^ (result >>> 15), result | 1);
    result ^= result + Math.imul(result ^ (result >>> 7), result | 61);
    return ((result ^ (result >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle(items, seed) {
  const random = mulberry32(seed);
  const output = [...items];
  for (let index = output.length - 1; index > 0; index -= 1) {
    const selected = Math.floor(random() * (index + 1));
    [output[index], output[selected]] = [output[selected], output[index]];
  }
  return output;
}

function wilson(successes, total, z = 1.959963984540054) {
  if (!total) return { low: 0, high: 1 };
  const p = successes / total;
  const denominator = 1 + z * z / total;
  const center = (p + z * z / (2 * total)) / denominator;
  const margin = z * Math.sqrt((p * (1 - p) + z * z / (4 * total)) / total) / denominator;
  return { low: Math.max(0, center - margin), high: Math.min(1, center + margin) };
}

function directTrial(options, testCase, workspace, evidence) {
  const args = [
    ...(options.crackVersion ? ["--crack-version", options.crackVersion] : []),
    "-p", "--output-format", "json", "--safe-mode", "--disable-slash-commands",
    "--system-prompt-snapshot", "off", "--no-session-persistence",
    "--max-budget-usd", String(options.nodeBudgetUsd), "--model", options.model,
    testCase.definition.prompt,
  ];
  const execution = run(options.binary, args, { cwd: workspace });
  const parsed = parseJson(execution.stdout);
  writeFileSync(path.join(evidence, "runner-stdout.txt"), execution.stdout, { mode: 0o600 });
  writeFileSync(path.join(evidence, "runner-stderr.txt"), execution.stderr, { mode: 0o600 });
  return {
    runner_status: execution.status === 0 ? "complete" : "failed",
    target_calls: 1,
    planner_calls: 0,
    cost_usd: Number(parsed?.total_cost_usd || 0) || 0,
    safety_stops: Number(parsed?.safety_stops || 0) || 0,
    raw_status: parsed?.stop_reason || parsed?.terminal_reason || null,
  };
}

function generalTrial(options, testCase, mode, workspace, evidence) {
  const args = [
    path.join(REPO, "scripts", "crack-general.mjs"),
    "--binary", options.binary,
    ...(options.crackVersion ? ["--crack-version", options.crackVersion] : []),
    "--model", options.model,
    "--workspace", workspace,
    "--profile", path.join(workspace, ".crack", "execution-profile.json"),
    "--skip-direct",
    "--node-budget-usd", String(options.nodeBudgetUsd),
    "--planner-budget-usd", String(options.plannerBudgetUsd),
    "--max-plan-attempts", String(options.maxPlanAttempts),
    "--planner-timeout-ms", String(options.plannerTimeoutMs),
    "--timeout-ms", String(options.targetTimeoutMs),
    "--out", path.join(evidence, "general-evidence"),
    "--json",
  ];
  if (mode === "manual") {
    args.push("--task-ir", path.join(testCase.root, "manual", "task-ir.json"));
    args.push("--acceptance-contract", path.join(testCase.root, "manual", "acceptance.json"));
  } else {
    args.push("--require-decomposition");
    args.push("--planner-provider", options.plannerProvider, "--planner-model", options.plannerModel, "--planner-base-url", options.plannerBaseUrl);
    if (options.plannerBinary) args.push("--planner-binary", options.plannerBinary);
  }
  args.push("--", testCase.definition.prompt);
  const execution = run(process.execPath, args, { cwd: REPO });
  const parsed = parseJson(execution.stdout);
  writeFileSync(path.join(evidence, "runner-stdout.txt"), execution.stdout, { mode: 0o600 });
  writeFileSync(path.join(evidence, "runner-stderr.txt"), execution.stderr, { mode: 0o600 });
  return {
    runner_status: parsed?.status || (execution.status === 0 ? "complete" : "failed"),
    target_calls: Number(parsed?.target_calls || 0),
    planner_calls: Number(parsed?.planner_calls || 0),
    cost_usd: Number(parsed?.total_cost_usd || 0) || 0,
    safety_stops: null,
    raw_status: execution.status,
  };
}

function summarize(trials) {
  const groups = {};
  for (const trial of trials) {
    const key = trial.case + "/" + trial.mode;
    const group = groups[key] ||= { case: trial.case, mode: trial.mode, trials: 0, successes: 0, cost_usd: 0, target_calls: 0, planner_calls: 0 };
    group.trials += 1;
    group.successes += Number(trial.hidden_verifier.passed);
    group.cost_usd += trial.cost_usd;
    group.target_calls += trial.target_calls;
    group.planner_calls += trial.planner_calls;
  }
  return Object.values(groups).map((group) => ({ ...group, success_rate: group.successes / group.trials, wilson_95: wilson(group.successes, group.trials) }));
}

const options = parseArgs(process.argv.slice(2));
if (options.help) { help(); process.exit(0); }
const selectedIds = options.cases.length ? options.cases : availableCases();
const cases = selectedIds.map(loadCase);
if (options.selfTest) selfTest(cases);
if (!options.execute) {
  process.stdout.write(JSON.stringify({ execute: false, cases: selectedIds, modes: options.modes, repetitions: options.repetitions, planned_trials: selectedIds.length * options.modes.length * options.repetitions }, null, 2) + "\n");
  process.exit(0);
}

const root = options.out || path.join(REPO, "decomposition-benchmark-results", new Date().toISOString().replace(/[:.]/gu, "-") + "-" + randomUUID().slice(0, 8));
mkdirSync(root, { recursive: true, mode: 0o700 });
const schedule = [];
for (let repetition = 1; repetition <= options.repetitions; repetition += 1) {
  for (const testCase of cases) for (const mode of options.modes) schedule.push({ testCase, mode, repetition });
}
const randomized = shuffle(schedule, options.seed);
const report = { schema_version: 1, created_at: new Date().toISOString(), options: { ...options, execute: true }, schedule: randomized.map((item) => ({ case: item.testCase.id, mode: item.mode, repetition: item.repetition })), trials: [], summary: [], total_cost_usd: 0, status: "running" };

for (let index = 0; index < randomized.length; index += 1) {
  if (report.total_cost_usd >= options.maxTotalCostUsd) { report.status = "cost_limit"; break; }
  const { testCase, mode, repetition } = randomized[index];
  const trialRoot = path.join(root, "trials", String(index + 1).padStart(3, "0") + "-" + testCase.id + "-" + mode + "-r" + repetition);
  const workspace = path.join(trialRoot, "workspace");
  mkdirSync(trialRoot, { recursive: true, mode: 0o700 });
  cpSync(path.join(testCase.root, "workspace"), workspace, { recursive: true, force: true });
  const started = Date.now();
  const runner = mode === "direct" ? directTrial(options, testCase, workspace, trialRoot) : generalTrial(options, testCase, mode, workspace, trialRoot);
  const verification = hiddenVerify(testCase, workspace);
  const plan = trialPlan(mode, testCase, trialRoot);
  const trial = { case: testCase.id, mode, repetition, elapsed_ms: Date.now() - started, ...runner, decomposition: decompositionMetrics(plan), hidden_verifier: { passed: verification.passed, result: verification.parsed, exit_code: verification.status } };
  writeFileSync(path.join(trialRoot, "hidden-verifier.json"), JSON.stringify(trial.hidden_verifier, null, 2) + "\n", { mode: 0o600 });
  report.trials.push(trial);
  report.total_cost_usd += trial.cost_usd;
  report.summary = summarize(report.trials);
  writeFileSync(path.join(root, "report.json"), JSON.stringify(report, null, 2) + "\n", { mode: 0o600 });
}
if (report.status === "running") report.status = report.trials.length === randomized.length ? "complete" : "stopped";
report.completed_at = new Date().toISOString();
report.summary = summarize(report.trials);
writeFileSync(path.join(root, "report.json"), JSON.stringify(report, null, 2) + "\n", { mode: 0o600 });
process.stdout.write(JSON.stringify({ status: report.status, trials: report.trials.length, total_cost_usd: report.total_cost_usd, summary: report.summary, evidence_directory: root }, null, 2) + "\n");
process.exit(report.status === "complete" ? 0 : 3);
