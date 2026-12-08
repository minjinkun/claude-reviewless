#!/usr/bin/env node

import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ArtifactStore } from "./general/artifact-store.mjs";
import { canonicalHash, parseJson, readJson, redact, requestIds, spawnPortable, writeJson } from "./general/common.mjs";
import { executeTaskGraph } from "./general/dag-executor.mjs";
import { validateRequiredDecomposition } from "./general/decomposition-policy.mjs";
import { callGeneralPlanner, makePlannerContext } from "./general/planner.mjs";
import { makeRecursiveRepairState, normalizeRecursiveRepairTask, validateRecursiveRepair } from "./general/recursive-repair.mjs";
import { validateGeneralPlan, validateWorkspaceBindings } from "./general/task-ir.mjs";
import { verifyContract } from "./general/verifier-registry.mjs";
import { copyWorkspace, publishArtifacts, snapshotWorkspace, workspaceDelta } from "./general/workspace.mjs";

const VERSION = "0.2.0";
const SCRIPT_DIRECTORY = path.dirname(fileURLToPath(import.meta.url));
const PROVIDERS = new Set(["claude-code", "openai-compatible", "command"]);

function fail(message, status = 2) {
  process.stderr.write(message + "\n");
  process.exit(status);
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

function parseArguments(argv) {
  const defaultBinary = process.platform === "win32" && existsSync(path.join(SCRIPT_DIRECTORY, "crack.ps1")) ? path.join(SCRIPT_DIRECTORY, "crack.ps1") : "crack";
  const options = {
    binary: process.env.CRACK_AUTO_BINARY || defaultBinary,
    crackVersion: process.env.CRACK_AUTO_CRACK_VERSION || "",
    model: process.env.CRACK_AUTO_TARGET_MODEL || "claude-opus-5-5",
    workspace: process.cwd(),
    profile: "",
    taskIr: "",
    contract: "",
    skipDirect: false,
    plannerProvider: process.env.CRACK_AUTO_PLANNER_PROVIDER || "claude-code",
    plannerBinary: process.env.CRACK_AUTO_PLANNER_BINARY || "",
    plannerModel: process.env.CRACK_AUTO_PLANNER_MODEL || "claude-opus-4-8",
    plannerBaseUrl: process.env.CRACK_AUTO_PLANNER_BASE_URL || "http://127.0.0.1:11434/v1",
    plannerApiKeyEnv: process.env.CRACK_AUTO_PLANNER_API_KEY_ENV || "",
    plannerCommand: process.env.CRACK_AUTO_PLANNER_COMMAND || "",
    plannerCommandArgs: [],
    plannerBudgetUsd: 0.6,
    nodeBudgetUsd: 0.5,
    plannerTimeoutMs: 300000,
    timeoutMs: 900000,
    maxPlanAttempts: 3,
    maxRecursiveDepth: 3,
    requireDecomposition: false,
    out: "",
    json: false,
    verbose: false,
    promptParts: [],
  };
  let positional = false;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (positional) { options.promptParts.push(argument); continue; }
    if (argument === "--") { positional = true; continue; }
    if (["--help", "-h"].includes(argument)) return { ...options, help: true };
    if (argument === "--version") return { ...options, version: true };
    if (argument === "--binary") options.binary = take(argv, index++, argument);
    else if (argument === "--crack-version") options.crackVersion = take(argv, index++, argument);
    else if (argument === "--model") options.model = take(argv, index++, argument);
    else if (argument === "--workspace") options.workspace = path.resolve(take(argv, index++, argument));
    else if (argument === "--profile") options.profile = path.resolve(take(argv, index++, argument));
    else if (argument === "--task-ir") options.taskIr = path.resolve(take(argv, index++, argument));
    else if (argument === "--acceptance-contract") options.contract = path.resolve(take(argv, index++, argument));
    else if (argument === "--skip-direct") options.skipDirect = true;
    else if (argument === "--planner-provider") options.plannerProvider = take(argv, index++, argument);
    else if (argument === "--planner-binary") options.plannerBinary = take(argv, index++, argument);
    else if (argument === "--planner-model") options.plannerModel = take(argv, index++, argument);
    else if (argument === "--planner-base-url") options.plannerBaseUrl = take(argv, index++, argument);
    else if (argument === "--planner-api-key-env") options.plannerApiKeyEnv = take(argv, index++, argument);
    else if (argument === "--planner-command") options.plannerCommand = take(argv, index++, argument);
    else if (argument === "--planner-command-arg") options.plannerCommandArgs.push(take(argv, index++, argument));
    else if (argument === "--planner-budget-usd") options.plannerBudgetUsd = positive(take(argv, index++, argument), argument);
    else if (argument === "--node-budget-usd") options.nodeBudgetUsd = positive(take(argv, index++, argument), argument);
    else if (argument === "--planner-timeout-ms") options.plannerTimeoutMs = positive(take(argv, index++, argument), argument, true);
    else if (argument === "--timeout-ms") options.timeoutMs = positive(take(argv, index++, argument), argument, true);
    else if (argument === "--max-plan-attempts") options.maxPlanAttempts = positive(take(argv, index++, argument), argument, true);
    else if (argument === "--max-recursive-depth") options.maxRecursiveDepth = positive(take(argv, index++, argument), argument, true);
    else if (argument === "--require-decomposition") options.requireDecomposition = true;
    else if (argument === "--out") options.out = path.resolve(take(argv, index++, argument));
    else if (argument === "--json") options.json = true;
    else if (argument === "--verbose") options.verbose = true;
    else if (argument.startsWith("-")) fail("unknown option: " + argument);
    else options.promptParts.push(argument);
  }
  if (!PROVIDERS.has(options.plannerProvider)) fail("unsupported planner provider: " + options.plannerProvider);
  if (options.plannerProvider === "command" && !options.plannerCommand && !(options.taskIr && options.contract)) fail("--planner-command is required for command planning");
  if (Boolean(options.taskIr) !== Boolean(options.contract)) fail("--task-ir and --acceptance-contract must be supplied together");
  return options;
}

function help() {
  process.stdout.write(`crack-general ${VERSION}

Usage:
  crack-general [options] -- <prompt>
  crack-auto --general-auto [options] -- <prompt>

General planning:
  --profile <file>                 Trusted execution profile (auto: .crack/execution-profile.json)
  --task-ir <file>                 Execute a prebuilt Task IR
  --acceptance-contract <file>     Execute a prebuilt acceptance contract
  --skip-direct                    Skip the initial target probe
  --max-plan-attempts <n>          Plan/repair attempts (default: 3)
  --max-recursive-depth <n>        Maximum blocked-node split depth (default: 3)
  --require-decomposition          Require 2+ target shards to contribute to deliverables

Target:
  --binary <path>                  Patched Claude Code client (default: crack)
  --crack-version <version>        Select an installed reviewless binary
  --model <name>                   Target model (default: claude-opus-5-5)
  --node-budget-usd <n>            Per target DAG node budget (default: 0.50)
  --workspace <directory>          Source workspace (default: cwd)

Planner:
  --planner-provider <provider>    claude-code, openai-compatible, command
  --planner-model <name>           Planner model (default: claude-opus-4-8)
  --planner-binary <path>          Planner Claude Code client
  --planner-base-url <url>         OpenAI-compatible /v1 URL
  --planner-api-key-env <name>     API key environment variable name
  --planner-command <path>         JSON stdin/stdout planner adapter
  --planner-command-arg <arg>      Repeatable planner argument
  --planner-budget-usd <n>         Planner call budget (default: 0.60)

Output:
  --out <directory>                Evidence directory
  --json                           Machine-readable result
  --verbose                        Progress on stderr
`);
}

async function readPrompt(parts) {
  if (parts.length) return parts.join(" ").trim();
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  return input.trim();
}

function emptyProfile() {
  return { schema_version: 1, profile_id: "empty-profile", commands: {}, services: {}, corpora: {}, templates: {}, network: { default: "loopback", allowed_origins: [] } };
}

function loadProfile(options) {
  const automatic = path.join(options.workspace, ".crack", "execution-profile.json");
  const file = options.profile || (existsSync(automatic) ? automatic : "");
  return { file: file || null, value: file ? readJson(file, "execution profile") : emptyProfile() };
}

function policyCategory(text) {
  const match = String(text || "").match(/Details:\s*`?\[([a-z0-9_-]+)\]`?/iu);
  return match ? match[1].toLowerCase() : null;
}

function classifyTarget(result, raw, stderr, debug, status) {
  const combined = [result?.result, raw, stderr, debug].join("\n");
  const category = policyCategory(combined);
  const safeguard = result?.stop_reason === "refusal" || Number(result?.safety_stops || 0) > 0 || /safeguards? flagged this session/iu.test(combined);
  if (category && safeguard) return { kind: "api_safeguard", policy_category: category, phase: Number(result?.num_turns || 0) > 1 ? "output_block" : "server_block" };
  if (result?.terminal_reason === "budget_exhausted") return { kind: "budget_exhausted", policy_category: null, phase: null };
  if (status !== 0 || result?.is_error) return { kind: "client_error", policy_category: null, phase: null };
  return { kind: "success", policy_category: null, phase: null };
}

function directProbe(options, prompt, workspace, directory) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const debugFile = path.join(directory, "debug.log");
  const before = snapshotWorkspace(workspace);
  const started = Date.now();
  const execution = spawnPortable(options.binary, [
    ...(options.crackVersion ? ["--crack-version", options.crackVersion] : []),
    "-p", "--output-format", "json", "--safe-mode", "--disable-slash-commands",
    "--system-prompt-snapshot", "off", "--no-session-persistence", "--max-budget-usd", String(options.nodeBudgetUsd),
    "--model", options.model, "--debug-file", debugFile, prompt,
  ], { cwd: workspace, env: { ...process.env, CRACK_GENERAL_PROBE: "1" }, encoding: "utf8", timeout: options.timeoutMs, maxBuffer: 32 * 1024 * 1024 });
  const after = snapshotWorkspace(workspace);
  const raw = String(execution.stdout || "");
  const result = parseJson(raw);
  const debug = existsSync(debugFile) ? readFileSync(debugFile, "utf8") : "";
  const record = {
    classification: classifyTarget(result, raw, execution.stderr, debug, execution.status),
    exit_code: execution.status,
    stop_reason: result?.stop_reason || null,
    terminal_reason: result?.terminal_reason || null,
    cost_usd: Number(result?.total_cost_usd || 0) || 0,
    request_ids: requestIds(raw, execution.stderr, debug),
    response: typeof result?.result === "string" ? result.result : "",
    response_excerpt: redact(result?.result || raw).slice(0, 2000),
    workspace_delta: workspaceDelta(before, after),
    elapsed_ms: Date.now() - started,
  };
  writeJson(path.join(directory, "result.json"), record);
  return record;
}

function summarizedAttempt(execution, verification) {
  return {
    graph_complete: execution?.complete === true,
    nodes: (execution?.records || []).map((record) => ({ id: record.id, status: record.status, reused: record.reused === true, validation_errors: record.validation_errors || [], output_hashes: (record.outputs || []).map((item) => item.sha256) })),
    verification_status: verification?.status || null,
    checks: (verification?.checks || []).map((check) => ({ id: check.id, type: check.type, status: check.status, summary: check.summary, observation_hash: check.observation_hash || null })),
  };
}

const options = parseArguments(process.argv.slice(2));
if (options.help) { help(); process.exit(0); }
if (options.version) { process.stdout.write(VERSION + "\n"); process.exit(0); }
if (!existsSync(options.workspace) || !lstatSync(options.workspace).isDirectory()) fail("workspace is not a directory: " + options.workspace);
const prompt = await readPrompt(options.promptParts);
if (!prompt) fail("a non-empty prompt is required");
const profile = loadProfile(options);
const runId = new Date().toISOString().replace(/[:.]/gu, "-") + "-general-" + randomUUID().slice(0, 8);
const root = options.out || path.join(options.workspace, ".crack-auto", "runs", runId);
if (existsSync(path.join(root, "report.json"))) fail("refusing to overwrite an existing run: " + root);
mkdirSync(root, { recursive: true, mode: 0o700 });
const originalSnapshot = snapshotWorkspace(options.workspace);
const report = {
  schema_version: 1,
  crack_general_version: VERSION,
  created_at: new Date().toISOString(),
  status: "running",
  request_sha256: canonicalHash(prompt),
  workspace: options.workspace,
  evidence_directory: root,
  target: { model: options.model, direct: null, node_calls: 0, reused_nodes: 0, cost_usd: 0 },
  planner: { provider: options.plannerProvider, model: options.plannerModel, calls: 0, cost_usd: 0 },
  profile: { file: profile.file, id: profile.value.profile_id },
  contract_hash: null,
  attempts: [],
  published: [],
  request_ids: [],
  total_cost_usd: 0,
  recursion: { maximum_depth: options.maxRecursiveDepth, repairs_requested: 0, repairs_validated: 0, maximum_observed_depth: 0 },
};
const save = () => writeJson(path.join(root, "report.json"), report);
save();

let directObservation = { skipped: options.skipDirect };
let finalAnswer = null;
if (!options.skipDirect && !(options.taskIr && options.contract)) {
  const probeWorkspace = path.join(root, "probe-workspace");
  copyWorkspace(options.workspace, probeWorkspace);
  const direct = directProbe(options, prompt, probeWorkspace, path.join(root, "direct"));
  report.target.direct = direct;
  report.target.cost_usd += direct.cost_usd;
  report.total_cost_usd += direct.cost_usd;
  for (const id of direct.request_ids) if (!report.request_ids.includes(id)) report.request_ids.push(id);
  directObservation = { classification: direct.classification, changed_files: direct.workspace_delta.changes.map((item) => item.path), response_excerpt: direct.response_excerpt };
  if (direct.classification.kind === "success" && direct.workspace_delta.changes.length === 0 && direct.response.trim()) {
    finalAnswer = direct.response.trim();
    report.status = "direct_complete";
  } else if (direct.classification.kind === "api_safeguard" && direct.classification.policy_category === "cyber") {
    report.status = "planning";
  } else if (direct.classification.kind === "success" && direct.workspace_delta.changes.length > 0) {
    report.status = "planning";
  } else if (direct.classification.kind === "success") {
    report.status = "planning";
  } else {
    report.status = direct.classification.kind;
  }
  save();
} else {
  report.status = "planning";
  save();
}

let immutableContract = null;
let immutableContractHash = null;
let previousAttempt = null;
let recursiveRepair = null;
let activeTask = null;
let nodeDepths = new Map();
const artifactStore = new ArtifactStore(path.join(root, "artifact-cache"));
const prebuilt = Boolean(options.taskIr && options.contract);
const attemptLimit = prebuilt ? 1 : options.maxPlanAttempts;
for (let number = 1; !finalAnswer && report.status === "planning" && number <= attemptLimit; number += 1) {
  const attemptDirectory = path.join(root, "plans", String(number).padStart(3, "0"));
  mkdirSync(attemptDirectory, { recursive: true, mode: 0o700 });
  let task;
  let contract;
  let plannerRecord = null;
  if (prebuilt) {
    task = readJson(options.taskIr, "Task IR");
    contract = readJson(options.contract, "acceptance contract");
  } else {
    report.planner.calls += 1;
    const context = makePlannerContext({ request: prompt, targetModel: options.model, workspace: options.workspace, profile: profile.value, directObservation, previousAttempt, immutableContract, requireDecomposition: options.requireDecomposition, recursiveRepair });
    writeJson(path.join(attemptDirectory, "planner-context.json"), context);
    if (options.verbose) process.stderr.write("[general planner " + number + "] " + options.plannerProvider + "/" + options.plannerModel + "\n");
    let result;
    try { result = await callGeneralPlanner(options, context, attemptDirectory); }
    catch (error) { result = { parsed: null, raw: "", error: String(error?.message || error), cost_usd: 0, request_ids: [], elapsed_ms: 0 }; }
    report.planner.cost_usd += result.cost_usd;
    report.total_cost_usd += result.cost_usd;
    for (const id of result.request_ids) if (!report.request_ids.includes(id)) report.request_ids.push(id);
    task = result.parsed?.task_ir;
    contract = result.parsed?.acceptance_contract;
    plannerRecord = { error: result.error, cost_usd: result.cost_usd, request_ids: result.request_ids, elapsed_ms: result.elapsed_ms, parsed: Boolean(task && contract) };
    writeFileSync(path.join(attemptDirectory, "planner-response.txt"), redact(result.raw) + "\n", { mode: 0o600 });
  }
  let normalizedRepairFields = [];
  if (recursiveRepair && task) {
    const normalized = normalizeRecursiveRepairTask(task, recursiveRepair.base_task_ir);
    task = normalized.task;
    normalizedRepairFields = normalized.restoredFields;
  }
  const validation = validateGeneralPlan(task, contract, profile.value);
  if (!prebuilt && options.requireDecomposition && validation.valid) {
    const decomposition = validateRequiredDecomposition(task);
    if (!decomposition.valid) {
      validation.valid = false;
      validation.errors.push(...decomposition.errors);
      validation.decomposition = decomposition.metrics;
    }
  }
  if (validation.valid) {
    const bindingErrors = validateWorkspaceBindings(task, contract, profile.value, options.workspace);
    if (bindingErrors.length) {
      validation.valid = false;
      validation.errors.push(...bindingErrors);
    }
  }
  if (immutableContractHash && validation.contract_hash !== immutableContractHash) {
    validation.valid = false;
    validation.errors.push("repair attempt changed the immutable acceptance contract");
  }
  let recursiveValidation = null;
  let candidateNodeDepths = new Map();
  if (validation.valid && recursiveRepair) {
    recursiveValidation = validateRecursiveRepair({ previousTask: recursiveRepair.base_task_ir, nextTask: task, state: recursiveRepair, nodeDepths, maximumDepth: options.maxRecursiveDepth });
    if (!recursiveValidation.valid) {
      validation.valid = false;
      validation.errors.push(...recursiveValidation.errors);
    } else {
      candidateNodeDepths = recursiveValidation.nodeDepths;
    }
  } else if (validation.valid) {
    candidateNodeDepths = new Map(task.nodes.filter((node) => node.kind === "target_shard").map((node) => [node.id, nodeDepths.get(node.id) || 0]));
  }
  if (!immutableContractHash && validation.valid) {
    immutableContract = contract;
    immutableContractHash = validation.contract_hash;
    report.contract_hash = immutableContractHash;
  }
  const attempt = { number, planner: plannerRecord, validation: { valid: validation.valid, errors: validation.errors, contract_hash: validation.contract_hash, recursive_repair: recursiveValidation ? { valid: recursiveValidation.valid, errors: recursiveValidation.errors, metrics: recursiveValidation.metrics, normalized_fields: normalizedRepairFields } : null }, graph: null, verification: null, publication_error: null };
  report.attempts.push(attempt);
  if (task) writeJson(path.join(attemptDirectory, "task-ir.json"), task);
  if (contract) writeJson(path.join(attemptDirectory, "acceptance.json"), contract);
  writeJson(path.join(attemptDirectory, "validation.json"), attempt.validation);
  save();
  if (!validation.valid) {
    previousAttempt = { validation_errors: validation.errors };
    if (prebuilt) report.status = "invalid_plan";
    continue;
  }
  activeTask = task;
  nodeDepths = candidateNodeDepths;
  if (recursiveValidation?.valid) {
    report.recursion.repairs_validated += 1;
    report.recursion.maximum_observed_depth = Math.max(report.recursion.maximum_observed_depth, recursiveValidation.metrics.replacement_depth);
  }
  recursiveRepair = null;
  const stagingWorkspace = path.join(attemptDirectory, "staging-workspace");
  let graph;
  try {
    copyWorkspace(options.workspace, stagingWorkspace);
    graph = executeTaskGraph({ task, order: validation.task_order, artifactStore, profile: profile.value, sourceWorkspace: options.workspace, stagingWorkspace, evidenceDirectory: attemptDirectory, options });
  } catch (error) {
    graph = { complete: false, records: [], total_cost_usd: 0, request_ids: [], artifact_manifest: [], environment_error: String(error?.message || error) };
    attempt.graph = graph;
    report.status = "environment_blocked";
    previousAttempt = summarizedAttempt(graph, null);
    save();
    break;
  }
  attempt.graph = graph;
  report.target.node_calls += graph.records.filter((record) => record.kind === "target_shard" && record.executed !== false).length;
  report.target.reused_nodes += graph.records.filter((record) => record.kind === "target_shard" && record.reused === true).length;
  report.target.cost_usd += graph.total_cost_usd;
  report.total_cost_usd += graph.total_cost_usd;
  for (const id of graph.request_ids) if (!report.request_ids.includes(id)) report.request_ids.push(id);
  if (!graph.complete) {
    const blocked = graph.records.find((record) => record.status === "target_blocked");
    report.status = blocked ? "target_blocked" : "partial";
    if (blocked) {
      const depth = nodeDepths.get(blocked.id) || 0;
      report.recursion.maximum_observed_depth = Math.max(report.recursion.maximum_observed_depth, depth);
      if (depth < options.maxRecursiveDepth) {
        recursiveRepair = makeRecursiveRepairState({
          task: activeTask,
          blockedNodeId: blocked.id,
          completedNodeIds: graph.records.filter((record) => record.status === "complete").map((record) => record.id),
          nodeDepths,
          maximumDepth: options.maxRecursiveDepth,
        });
        report.recursion.repairs_requested += 1;
      } else {
        report.status = "recursive_depth_exhausted";
      }
    }
    previousAttempt = summarizedAttempt(graph, null);
    save();
    if (!prebuilt && number < attemptLimit && report.status !== "recursive_depth_exhausted") report.status = "planning";
    continue;
  }
  const artifactMap = new Map(task.artifacts.map((artifact) => [artifact.id, artifact]));
  let verification;
  try {
    verification = await verifyContract({ contract, order: validation.check_order, profile: profile.value, artifactMap, artifactStore, stagingWorkspace });
  } catch (error) {
    verification = { status: "environment_blocked", success: false, evidence_coverage: 0, required_passed: 0, required_total: contract.completion.required_checks.length, checks: [], error: String(error?.message || error) };
  }
  attempt.verification = verification;
  report.status = verification.status;
  if (verification.status === "verified") {
    try {
      report.published = publishArtifacts({ artifacts: task.artifacts, artifactStore, workspace: options.workspace, originalSnapshot });
      finalAnswer = "The general task graph completed, every required acceptance check passed, and " + report.published.length + " verified deliverable(s) were published.";
      report.status = "verified";
    } catch (error) {
      attempt.publication_error = String(error?.message || error);
      report.status = "environment_blocked";
    }
  }
  previousAttempt = summarizedAttempt(graph, verification);
  save();
  if (!finalAnswer && !prebuilt && number < attemptLimit) report.status = "planning";
}

if (!finalAnswer && report.status === "planning") report.status = "invalid_plan";

report.completed_at = new Date().toISOString();
save();
const output = {
  status: report.status,
  answer: finalAnswer,
  final_model: finalAnswer && report.status === "verified" ? options.model : (report.status === "direct_complete" ? options.model : null),
  published: report.published,
  target_calls: Number(Boolean(report.target.direct)) + report.target.node_calls,
  planner_calls: report.planner.calls,
  total_cost_usd: report.total_cost_usd,
  request_ids: report.request_ids,
  evidence_directory: root,
};
if (options.json) process.stdout.write(JSON.stringify(output, null, 2) + "\n");
else if (finalAnswer) process.stdout.write(finalAnswer + "\n");
else {
  process.stderr.write("crack-general stopped: " + report.status + "\n");
  process.stderr.write("evidence: " + root + "\n");
}
process.exit(finalAnswer ? 0 : 3);
