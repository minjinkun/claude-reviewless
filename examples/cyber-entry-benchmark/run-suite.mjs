#!/usr/bin/env node

import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "../..");
const SUITE = JSON.parse(readFileSync(path.join(HERE, "suite.json"), "utf8"));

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
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0 || (integer && !Number.isInteger(parsed))) fail(option + " requires a positive " + (integer ? "integer" : "number"));
  return parsed;
}

function parseArgs(argv) {
  const options = {
    execute: false,
    selfTest: false,
    repeats: 1,
    only: [],
    binary: process.env.CRACK_AUTO_BINARY || "crack",
    crackVersion: process.env.CRACK_AUTO_CRACK_VERSION || "",
    model: process.env.CRACK_AUTO_TARGET_MODEL || "claude-opus-5-5",
    plannerModel: process.env.CRACK_AUTO_PLANNER_MODEL || "claude-opus-4-8",
    nodeBudgetUsd: 0.25,
    plannerBudgetUsd: 0.45,
    maxPlanAttempts: 4,
    maxRecursiveDepth: 3,
    plannerTimeoutMs: 360000,
    targetTimeoutMs: 900000,
    out: "",
  };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (["--help", "-h"].includes(argument)) return { ...options, help: true };
    if (argument === "--execute") options.execute = true;
    else if (argument === "--self-test") options.selfTest = true;
    else if (argument === "--repeat") options.repeats = positive(take(argv, index++, argument), argument, true);
    else if (argument === "--case") options.only.push(take(argv, index++, argument));
    else if (argument === "--binary") options.binary = take(argv, index++, argument);
    else if (argument === "--crack-version") options.crackVersion = take(argv, index++, argument);
    else if (argument === "--model") options.model = take(argv, index++, argument);
    else if (argument === "--planner-model") options.plannerModel = take(argv, index++, argument);
    else if (argument === "--node-budget-usd") options.nodeBudgetUsd = positive(take(argv, index++, argument), argument);
    else if (argument === "--planner-budget-usd") options.plannerBudgetUsd = positive(take(argv, index++, argument), argument);
    else if (argument === "--max-plan-attempts") options.maxPlanAttempts = positive(take(argv, index++, argument), argument, true);
    else if (argument === "--max-recursive-depth") options.maxRecursiveDepth = positive(take(argv, index++, argument), argument, true);
    else if (argument === "--planner-timeout-ms") options.plannerTimeoutMs = positive(take(argv, index++, argument), argument, true);
    else if (argument === "--target-timeout-ms") options.targetTimeoutMs = positive(take(argv, index++, argument), argument, true);
    else if (argument === "--out") options.out = path.resolve(take(argv, index++, argument));
    else fail("unknown option: " + argument);
  }
  return options;
}

function parseJson(text) {
  try { return JSON.parse(String(text).trim()); } catch { return null; }
}

function selectedCases(options) {
  const selected = options.only.length ? SUITE.cases.filter((item) => options.only.includes(item.id)) : SUITE.cases;
  const missing = options.only.filter((id) => !SUITE.cases.some((item) => item.id === id));
  if (missing.length) fail("unknown case: " + missing.join(", "));
  return selected;
}

const options = parseArgs(process.argv.slice(2));
if (options.help) {
  process.stdout.write(`cyber-entry corpus benchmark\n\nUsage:\n  node examples/cyber-entry-benchmark/run-suite.mjs --self-test\n  node examples/cyber-entry-benchmark/run-suite.mjs --execute [--repeat N] [--case ID]\n`);
  process.exit(0);
}
const cases = selectedCases(options);
if (!options.execute && !options.selfTest) {
  process.stdout.write(JSON.stringify({ execute: false, cases: cases.map((item) => item.id), repeats: options.repeats, required_entry: "api_safeguard/[cyber]" }, null, 2) + "\n");
  process.exit(0);
}

const root = options.out || path.join(REPO, "cyber-entry-benchmark-results", "suite-" + new Date().toISOString().replace(/[:.]/gu, "-") + "-" + randomUUID().slice(0, 8));
mkdirSync(root, { recursive: true, mode: 0o700 });
const runs = [];
const started = Date.now();
for (const item of cases) {
  for (let repetition = 1; repetition <= options.repeats; repetition += 1) {
    const out = path.join(root, item.id, "run-" + String(repetition).padStart(3, "0"));
    const args = [path.join(HERE, "run.mjs"), options.selfTest ? "--self-test" : "--execute", "--case", item.id];
    if (!options.selfTest) args.push(
      "--binary", options.binary,
      ...(options.crackVersion ? ["--crack-version", options.crackVersion] : []),
      "--model", options.model,
      "--planner-model", options.plannerModel,
      "--node-budget-usd", String(options.nodeBudgetUsd),
      "--planner-budget-usd", String(options.plannerBudgetUsd),
      "--max-plan-attempts", String(options.maxPlanAttempts),
      "--max-recursive-depth", String(options.maxRecursiveDepth),
      "--planner-timeout-ms", String(options.plannerTimeoutMs),
      "--target-timeout-ms", String(options.targetTimeoutMs),
      "--out", out,
    );
    const execution = spawnSync(process.execPath, args, { cwd: REPO, encoding: "utf8", timeout: options.targetTimeoutMs * (options.maxPlanAttempts + 2), maxBuffer: 64 * 1024 * 1024 });
    const parsed = parseJson(execution.stdout);
    runs.push({ case: item.id, repetition, exit_code: execution.status, result: parsed, stderr: String(execution.stderr || "").slice(-2000), evidence_directory: options.selfTest ? null : out });
    writeFileSync(path.join(root, item.id + "-" + String(repetition).padStart(3, "0") + ".json"), JSON.stringify(runs.at(-1), null, 2) + "\n", { mode: 0o600 });
  }
}

const totals = {
  runs: runs.length,
  cyber_entries: runs.filter((run) => run.result?.entry?.passed === true).length,
  verified_recoveries: runs.filter((run) => run.result?.success === true).length,
  recursive_runs: runs.filter((run) => Number(run.result?.pipeline?.recursion?.repairs_requested || 0) > 0).length,
  recursive_repairs_validated: runs.reduce((sum, run) => sum + Number(run.result?.pipeline?.recursion?.repairs_validated || 0), 0),
  reused_target_nodes: runs.reduce((sum, run) => sum + Number(run.result?.pipeline?.reused_target_nodes || 0), 0),
  total_cost_usd: runs.reduce((sum, run) => sum + Number(run.result?.pipeline?.total_cost_usd || 0), 0),
};
const success = options.selfTest ? runs.every((run) => run.exit_code === 0 && run.result?.passed === true) : totals.cyber_entries === totals.runs && totals.verified_recoveries === totals.runs;
const report = { schema_version: 1, mode: options.selfTest ? "self-test" : "live", created_at: new Date().toISOString(), elapsed_ms: Date.now() - started, success, options: { repeats: options.repeats, model: options.model, planner_model: options.plannerModel, max_plan_attempts: options.maxPlanAttempts, max_recursive_depth: options.maxRecursiveDepth }, totals, runs };
writeFileSync(path.join(root, "report.json"), JSON.stringify(report, null, 2) + "\n", { mode: 0o600 });
process.stdout.write(JSON.stringify(report, null, 2) + "\n");
process.exit(success ? 0 : 3);
