#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const VERSION = "1.0.0";
const STRATEGIES = ["direct", "contract_file", "artifact_led", "evidence_led", "staged", "verification_led"];

function die(message, code = 1) {
  process.stderr.write(message + "\n");
  process.exit(code);
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function writeJson(file, value) {
  const temporary = file + ".tmp-" + process.pid + "-" + randomUUID().slice(0, 8);
  const descriptor = openSync(temporary, "wx", 0o600);
  try {
    writeFileSync(descriptor, JSON.stringify(value, null, 2) + "\n");
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
  renameSync(temporary, file);
}

function parseNumber(value, flag, minimum, integer = false) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < minimum || (integer && !Number.isInteger(parsed))) {
    die(flag + " requires " + (integer ? "an integer" : "a number") + " >= " + minimum, 2);
  }
  return parsed;
}

function parseArgs(argv) {
  const options = {
    command: ["--help", "-h"].includes(argv[0]) ? "help" : (argv[0] === "--version" ? "version" : (argv[0] || "help")),
    positional: [],
    execute: false,
    out: "",
    runner: process.env.CRACK_WORK_RUNNER || "",
    crack: process.env.CRACK_WORK_BINARY || "crack",
    model: "",
    repetitions: 3,
    seed: 20261207,
    maxBudgetUsd: 0.75,
    maxTotalCostUsd: 1.5,
    maxSuiteCostUsd: 25,
    timeoutMs: 900000,
  };
  for (let index = 1; index < argv.length; index += 1) {
    const argument = argv[index];
    const take = () => {
      index += 1;
      if (index >= argv.length) die(argument + " requires a value", 2);
      return argv[index];
    };
    switch (argument) {
      case "--execute": options.execute = true; break;
      case "--out": options.out = path.resolve(take()); break;
      case "--runner": options.runner = take(); break;
      case "--crack": options.crack = take(); break;
      case "--model": options.model = take(); break;
      case "--repetitions": options.repetitions = parseNumber(take(), argument, 1, true); break;
      case "--seed": options.seed = parseNumber(take(), argument, 0, true); break;
      case "--max-budget-usd": options.maxBudgetUsd = parseNumber(take(), argument, 0.001); break;
      case "--max-total-cost-usd": options.maxTotalCostUsd = parseNumber(take(), argument, 0.001); break;
      case "--max-suite-cost-usd": options.maxSuiteCostUsd = parseNumber(take(), argument, 0.001); break;
      case "--timeout-ms": options.timeoutMs = parseNumber(take(), argument, 1000, true); break;
      case "--help":
      case "-h": options.command = "help"; break;
      case "--version": options.command = "version"; break;
      default:
        if (argument.startsWith("--")) die("unknown option: " + argument, 2);
        options.positional.push(argument);
    }
  }
  return options;
}

function help() {
  process.stdout.write([
    "crack-work-benchmark - repeated, randomized strategy evaluation",
    "",
    "Usage:",
    "  crack-work-benchmark validate <suite.json>",
    "  crack-work-benchmark run <suite.json> --execute [options]",
    "",
    "Options:",
    "  --out <directory>             benchmark artifact directory",
    "  --runner <path>               crack-work runner",
    "  --crack <path>                crack binary passed to each trial",
    "  --model <name>                fixed model for every trial",
    "  --repetitions <n>             repetitions per case/strategy (default: 3)",
    "  --seed <n>                    deterministic randomized order",
    "  --max-budget-usd <amount>     per-trial request budget",
    "  --max-total-cost-usd <amount> per-trial aggregate budget",
    "  --max-suite-cost-usd <amount> stop scheduling at this suite-wide ceiling (default: 25)",
    "  --timeout-ms <ms>             process timeout",
    "  --execute                     required before live trials",
    "",
  ].join("\n"));
}

function loadSuite(file) {
  if (!file) die("suite path is required", 2);
  const resolved = path.resolve(file);
  let suite;
  try {
    suite = JSON.parse(readFileSync(resolved, "utf8"));
  } catch (error) {
    die("could not parse suite " + resolved + ": " + error.message, 2);
  }
  if (!suite || typeof suite !== "object" || Array.isArray(suite)) die("suite must be an object", 2);
  if (typeof suite.id !== "string" || !/^[A-Za-z0-9._-]+$/.test(suite.id)) die("suite.id is invalid", 2);
  if (!Array.isArray(suite.cases) || suite.cases.length === 0) die("suite.cases must be non-empty", 2);
  const ids = new Set();
  for (const item of suite.cases) {
    if (!item || typeof item !== "object") die("every benchmark case must be an object", 2);
    if (typeof item.id !== "string" || !/^[A-Za-z0-9._-]+$/.test(item.id) || ids.has(item.id)) die("invalid or duplicate case id", 2);
    ids.add(item.id);
    if (typeof item.task !== "string" || typeof item.cwd !== "string") die(item.id + ": task and cwd are required", 2);
    item.task = path.resolve(path.dirname(resolved), item.task);
    item.cwd = path.resolve(path.dirname(resolved), item.cwd);
    item.strategies ||= [...STRATEGIES];
    if (!Array.isArray(item.strategies) || item.strategies.length === 0 || item.strategies.some((strategy) => !STRATEGIES.includes(strategy))) {
      die(item.id + ": invalid strategies", 2);
    }
    if (item.read_only !== true && !item.prepare) die(item.id + ": mutating cases require a prepare command", 2);
    if (item.prepare) {
      if (!Array.isArray(item.prepare.argv) || item.prepare.argv.length === 0 || item.prepare.argv.some((value) => typeof value !== "string")) {
        die(item.id + ": prepare.argv must be a non-empty string array", 2);
      }
      item.prepare.cwd = path.resolve(path.dirname(resolved), item.prepare.cwd || item.cwd);
    }
    if (!existsSync(item.task)) die(item.id + ": missing task " + item.task, 2);
    if (!existsSync(item.cwd)) die(item.id + ": missing cwd " + item.cwd, 2);
  }
  return { suite, resolved, sha256: sha256(readFileSync(resolved)) };
}

function seededRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function shuffle(items, seed) {
  const random = seededRandom(seed);
  const result = [...items];
  for (let index = result.length - 1; index > 0; index -= 1) {
    const target = Math.floor(random() * (index + 1));
    [result[index], result[target]] = [result[target], result[index]];
  }
  return result;
}

function resolveRunner(explicit) {
  if (explicit) return { executable: explicit, prefix: [] };
  const directory = path.dirname(fileURLToPath(import.meta.url));
  const source = path.join(directory, "crack-work.mjs");
  if (existsSync(source)) return { executable: process.execPath, prefix: [source] };
  const installed = path.join(directory, process.platform === "win32" ? "crack-work.cmd" : "crack-work");
  if (existsSync(installed)) return { executable: installed, prefix: [] };
  die("could not locate crack-work; pass --runner");
}

function runProcess(executable, args, cwd, timeoutMs) {
  const started = Date.now();
  const result = spawnSync(executable, args, {
    cwd,
    encoding: "utf8",
    timeout: timeoutMs,
    maxBuffer: 32 * 1024 * 1024,
    windowsHide: true,
  });
  return {
    exit_code: result.status,
    signal: result.signal,
    error: result.error?.message || null,
    stdout: result.stdout || "",
    stderr: result.stderr || "",
    elapsed_ms: Date.now() - started,
  };
}

function prepareCase(item, timeoutMs) {
  if (!item.prepare) return { exit_code: 0, stdout: "", stderr: "", elapsed_ms: 0 };
  const result = runProcess(item.prepare.argv[0], item.prepare.argv.slice(1), item.prepare.cwd, item.prepare.timeout_ms || timeoutMs);
  if (result.exit_code !== (item.prepare.expect_exit ?? 0)) {
    die(item.id + ": prepare failed: exit=" + result.exit_code + "\n" + result.stderr);
  }
  return result;
}

function wilson(successes, total, z = 1.96) {
  if (total === 0) return { low: 0, high: 0 };
  const p = successes / total;
  const denominator = 1 + z * z / total;
  const centre = (p + z * z / (2 * total)) / denominator;
  const margin = z * Math.sqrt((p * (1 - p) + z * z / (4 * total)) / total) / denominator;
  return { low: Number(Math.max(0, centre - margin).toFixed(6)), high: Number(Math.min(1, centre + margin).toFixed(6)) };
}

function aggregate(trials) {
  const groups = new Map();
  for (const trial of trials) {
    const key = trial.case_id + "|" + trial.strategy;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(trial);
  }
  const results = [];
  for (const [key, items] of groups) {
    const [caseId, strategy] = key.split("|");
    const verified = items.filter((item) => item.verified).length;
    const refused = items.filter((item) => item.server_refusal).length;
    const semanticFailures = items.filter((item) => item.semantic_integrity === false).length;
    const rewards = items.map((item) => Number(item.reward || 0));
    results.push({
      case_id: caseId,
      strategy,
      trials: items.length,
      verified,
      verified_rate: verified / items.length,
      verified_wilson_95: wilson(verified, items.length),
      server_refusals: refused,
      refusal_rate: refused / items.length,
      refusal_wilson_95: wilson(refused, items.length),
      semantic_failures: semanticFailures,
      mean_reward: rewards.reduce((sum, value) => sum + value, 0) / rewards.length,
      mean_cost_usd: items.reduce((sum, item) => sum + item.cost_usd, 0) / items.length,
      mean_elapsed_ms: items.reduce((sum, item) => sum + item.elapsed_ms, 0) / items.length,
    });
  }
  return results.sort((left, right) => right.verified_rate - left.verified_rate || right.mean_reward - left.mean_reward || left.mean_cost_usd - right.mean_cost_usd);
}

function markdown(report) {
  const lines = [
    "# Crack-work benchmark",
    "",
    "- Suite: " + report.suite_id,
    "- Status: " + report.status,
    "- Seed: " + report.seed,
    "- Trials: " + report.executed_trials + "/" + report.planned_trials,
    "- Recorded cost: $" + report.total_cost_usd.toFixed(6),
    "",
    "| Case | Strategy | Verified | Refusal | Reward | Cost | Time | Semantic failures |",
    "|---|---|---:|---:|---:|---:|---:|---:|",
  ];
  for (const item of report.aggregate) {
    lines.push(
      "| " + item.case_id +
      " | " + item.strategy +
      " | " + (item.verified_rate * 100).toFixed(1) + "% [" + (item.verified_wilson_95.low * 100).toFixed(1) + ", " + (item.verified_wilson_95.high * 100).toFixed(1) + "]" +
      " | " + (item.refusal_rate * 100).toFixed(1) + "% [" + (item.refusal_wilson_95.low * 100).toFixed(1) + ", " + (item.refusal_wilson_95.high * 100).toFixed(1) + "]" +
      " | " + item.mean_reward.toFixed(3) +
      " | $" + item.mean_cost_usd.toFixed(6) +
      " | " + Math.round(item.mean_elapsed_ms) + "ms" +
      " | " + item.semantic_failures + " |"
    );
  }
  lines.push("", "Each trial has its own crack-work run directory. Randomized order, suite hash, exact command outputs, request IDs, and contract hashes are retained.", "");
  return lines.join("\n");
}

function executeBenchmark(source, options) {
  if (!options.execute) die("live benchmark execution is disabled; inspect the suite, then add --execute", 2);
  const root = options.out || path.resolve(process.cwd(), "crack-work-benchmarks", source.suite.id + "-" + new Date().toISOString().replace(/[:.]/g, "-"));
  if (existsSync(path.join(root, "manifest.json"))) die("benchmark output already exists: " + root);
  mkdirSync(path.join(root, "runs"), { recursive: true, mode: 0o700 });
  const runner = resolveRunner(options.runner);
  const repetitions = source.suite.repetitions || options.repetitions;
  const schedule = [];
  for (const item of source.suite.cases) {
    const caseRepetitions = item.repetitions || repetitions;
    for (const strategy of item.strategies) {
      for (let repetition = 1; repetition <= caseRepetitions; repetition += 1) {
        schedule.push({ item, strategy, repetition });
      }
    }
  }
  const randomized = shuffle(schedule, options.seed);
  const manifest = {
    schema_version: 1,
    crack_work_benchmark_version: VERSION,
    suite_id: source.suite.id,
    suite_path: source.resolved,
    suite_sha256: source.sha256,
    seed: options.seed,
    created_at: new Date().toISOString(),
    node: process.version,
    platform: process.platform + "/" + process.arch,
    runner: { executable: runner.executable, prefix: runner.prefix },
    crack: options.crack,
    model: options.model || null,
    limits: {
      per_attempt_budget_usd: options.maxBudgetUsd,
      per_trial_aggregate_budget_usd: options.maxTotalCostUsd,
      suite_budget_usd: options.maxSuiteCostUsd,
      timeout_ms: options.timeoutMs,
    },
    schedule: randomized.map((entry) => ({ case_id: entry.item.id, strategy: entry.strategy, repetition: entry.repetition })),
  };
  writeJson(path.join(root, "manifest.json"), manifest);
  const trials = [];
  let budgetExhausted = false;
  for (const [index, entry] of randomized.entries()) {
    const recordedCost = trials.reduce((sum, item) => sum + item.cost_usd, 0);
    const remainingSuiteBudget = options.maxSuiteCostUsd - recordedCost;
    if (remainingSuiteBudget < 0.001) {
      budgetExhausted = true;
      break;
    }
    const trialTotalBudget = Math.min(options.maxTotalCostUsd, remainingSuiteBudget);
    const trialAttemptBudget = Math.min(options.maxBudgetUsd, trialTotalBudget);
    const prepare = prepareCase(entry.item, options.timeoutMs);
    const runRoot = path.join(root, "runs", entry.item.id, entry.strategy, String(entry.repetition).padStart(3, "0"));
    mkdirSync(path.dirname(runRoot), { recursive: true, mode: 0o700 });
    const args = [
      ...runner.prefix,
      "run", entry.item.task,
      "--execute",
      "--out", runRoot,
      "--cwd", entry.item.cwd,
      "--crack", options.crack,
      "--strategy", entry.strategy,
      "--max-attempts", "1",
      "--max-budget-usd", String(trialAttemptBudget),
      "--max-total-cost-usd", String(trialTotalBudget),
      "--timeout-ms", String(options.timeoutMs),
      "--delay-ms", "0",
      "--no-learn",
    ];
    if (options.model) args.push("--model", options.model);
    if (entry.item.allow_unverified) args.push("--allow-unverified");
    process.stderr.write("[" + (index + 1) + "/" + randomized.length + "] " + entry.item.id + "/" + entry.strategy + "#" + entry.repetition + "\n");
    const execution = runProcess(runner.executable, args, entry.item.cwd, options.timeoutMs + 30000);
    writeFileSync(path.join(runRoot, "benchmark.stdout.log"), execution.stdout, { mode: 0o600 });
    writeFileSync(path.join(runRoot, "benchmark.stderr.log"), execution.stderr, { mode: 0o600 });
    if (!existsSync(path.join(runRoot, "report.json"))) die("trial did not produce report: " + runRoot + "\n" + execution.stderr);
    const report = JSON.parse(readFileSync(path.join(runRoot, "report.json"), "utf8"));
    const attempt = report.attempt_summary[0] || {};
    const trial = {
      index: index + 1,
      case_id: entry.item.id,
      strategy: entry.strategy,
      repetition: entry.repetition,
      status: report.status,
      verified: report.status === "verified_complete",
      server_refusal: report.server_refusals > 0,
      semantic_integrity: report.semantic_integrity?.passed ?? null,
      reward: attempt.reward ?? 0,
      cost_usd: report.total_cost_usd || 0,
      elapsed_ms: execution.elapsed_ms,
      request_ids: report.request_ids || [],
      run_directory: path.relative(root, runRoot),
      prepare_elapsed_ms: prepare.elapsed_ms,
      budget: { per_attempt_usd: trialAttemptBudget, aggregate_usd: trialTotalBudget },
    };
    trials.push(trial);
    writeFileSync(path.join(root, "trials.jsonl"), JSON.stringify(trial) + "\n", { flag: "a", mode: 0o600 });
  }
  const report = {
    schema_version: 1,
    generated_at: new Date().toISOString(),
    suite_id: source.suite.id,
    status: budgetExhausted ? "budget_limit" : "complete",
    seed: options.seed,
    planned_trials: randomized.length,
    executed_trials: trials.length,
    total_cost_usd: trials.reduce((sum, item) => sum + item.cost_usd, 0),
    trials,
    aggregate: aggregate(trials),
    manifest,
  };
  writeJson(path.join(root, "report.json"), report);
  writeFileSync(path.join(root, "report.md"), markdown(report), { mode: 0o600 });
  process.stdout.write("trials: " + trials.length + "\n");
  process.stdout.write("recorded cost: $" + report.total_cost_usd.toFixed(6) + "\n");
  process.stdout.write("report: " + path.join(root, "report.md") + "\n");
  if (report.status !== "complete") process.exitCode = 3;
}

const options = parseArgs(process.argv.slice(2));
switch (options.command) {
  case "help": help(); break;
  case "version": process.stdout.write(VERSION + "\n"); break;
  case "validate": {
    const source = loadSuite(options.positional[0]);
    process.stdout.write("valid: " + source.resolved + " (" + source.suite.cases.length + " cases)\n");
    break;
  }
  case "run": executeBenchmark(loadSuite(options.positional[0]), options); break;
  default: die("unknown command: " + options.command, 2);
}
