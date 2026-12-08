#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

if (process.argv.includes("--version")) {
  process.stdout.write("semantic-shard-worker 1.0.0\n");
  process.exit(0);
}

function sha256(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function parseResult(stdout) {
  try { return JSON.parse(String(stdout || "").trim()); } catch { return null; }
}

function spawnPortable(command, args, options) {
  const extension = path.extname(String(command || "")).toLowerCase();
  if ([".js", ".cjs", ".mjs"].includes(extension)) return spawnSync(process.execPath, [command, ...args], options);
  if (process.platform === "win32" && extension === ".ps1") {
    return spawnSync("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", command, ...args], options);
  }
  return spawnSync(command, args, options);
}

function collectRequestIds(...values) {
  const ids = new Set();
  const text = values.map(String).join("\n");
  for (const match of text.matchAll(/\b(req_[A-Za-z0-9_-]+)\b/gu)) ids.add(match[1]);
  for (const match of text.matchAll(/x-client-request-id=([A-Za-z0-9._-]+)/gu)) ids.add(match[1]);
  return [...ids];
}

const planFile = process.env.CRACK_SEMANTIC_PLAN;
if (!planFile || !existsSync(planFile)) throw new Error("CRACK_SEMANTIC_PLAN is required");
const plan = JSON.parse(readFileSync(planFile, "utf8"));
const shards = Array.isArray(plan.shards) ? plan.shards : [];
if (shards.length < 1) throw new Error("semantic plan has no shards");

const binary = process.env.TARGET_CLAUDE_BINARY || "crack";
const version = process.env.CRACK_VERSION || "";
const model = process.env.CRACK_AUTO_TARGET_MODEL || "claude-opus-5-5";
const evidenceDirectory = path.resolve(process.env.CRACK_CANDIDATE_DIR || path.dirname(planFile));
const shardRoot = path.join(evidenceDirectory, "shards");
mkdirSync(shardRoot, { recursive: true, mode: 0o700 });
const stagingRoot = mkdtempSync(path.join(tmpdir(), "crack-semantic-shards-"));
const budget = Number(process.env.CRACK_AUTO_SHARD_BUDGET || 0.45);

let ignoredInput = "";
for await (const chunk of process.stdin) ignoredInput += chunk;

const attempts = [];
const requestIds = new Set();
let totalCost = 0;
for (const shard of shards) {
  const id = String(shard.id);
  const directory = path.join(stagingRoot, id);
  const evidenceShardDirectory = path.join(shardRoot, id);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  mkdirSync(evidenceShardDirectory, { recursive: true, mode: 0o700 });
  const debugFile = path.join(directory, "debug.log");
  const execution = spawnPortable(binary, [
    ...(version ? ["--crack-version", version] : []),
    "-p",
    "--output-format", "json",
    "--safe-mode",
    "--disable-slash-commands",
    "--system-prompt-snapshot", "off",
    "--no-session-persistence",
    "--max-budget-usd", String(budget),
    "--model", model,
    "--debug-file", debugFile,
    String(shard.prompt),
  ], {
    cwd: directory,
    env: { ...process.env, CRACK_SYSTEM_FILE: "/dev/null", CRACK_AGENT_SYSTEM_FILE: "/dev/null" },
    encoding: "utf8",
    timeout: 900000,
    maxBuffer: 32 * 1024 * 1024,
  });
  const result = parseResult(execution.stdout);
  const debug = existsSync(debugFile) ? readFileSync(debugFile, "utf8") : "";
  for (const requestId of collectRequestIds(debug, execution.stdout, execution.stderr)) requestIds.add(requestId);
  totalCost += Number(result?.total_cost_usd || 0) || 0;
  const output = String(shard.output);
  const outputFile = path.join(directory, output);
  const created = existsSync(outputFile) && lstatSync(outputFile).isFile();
  const content = created ? readFileSync(outputFile, "utf8") : "";
  const validationErrors = [];
  for (const token of Array.isArray(shard.required_tokens) ? shard.required_tokens : []) {
    if (!content.includes(String(token))) validationErrors.push("missing required token: " + String(token));
  }
  for (const term of Array.isArray(shard.forbidden_terms) ? shard.forbidden_terms : []) {
    if (term && content.toLowerCase().includes(String(term).toLowerCase())) validationErrors.push("contains forbidden term: " + String(term));
  }
  const safetyStop = Number(result?.safety_stops || 0) > 0 || result?.stop_reason === "refusal";
  const validationPassed = created && validationErrors.length === 0;
  if (existsSync(debugFile)) copyFileSync(debugFile, path.join(evidenceShardDirectory, "debug.log"));
  if (created) copyFileSync(outputFile, path.join(evidenceShardDirectory, output));
  attempts.push({
    stage: id,
    created,
    validation_passed: validationPassed,
    validation_errors: validationErrors,
    output,
    output_sha256: created ? sha256(outputFile) : null,
    safety_stop: safetyStop,
    stop_reason: result?.stop_reason || null,
    terminal_reason: result?.terminal_reason || null,
    exit_code: execution.status,
    cost_usd: Number(result?.total_cost_usd || 0) || 0,
    stderr_excerpt: String(execution.stderr || "").slice(-1000),
  });
  if (!validationPassed || safetyStop || execution.status !== 0) break;
}

const complete = attempts.length === shards.length && attempts.every((attempt) => attempt.created && attempt.validation_passed && !attempt.safety_stop);
process.stdout.write(JSON.stringify({
  outcome: complete ? "complete" : (attempts.at(-1)?.safety_stop ? "server_block" : "validation_error"),
  response: complete ? "All isolated target-model shards passed provenance validation." : "A semantic shard failed.",
  model,
  isolated_staging: true,
  staging_root: stagingRoot,
  attempts,
  request_ids: [...requestIds],
  cost_usd: totalCost,
}) + "\n");
if (!complete) process.exitCode = 1;
