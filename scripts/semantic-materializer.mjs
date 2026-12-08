#!/usr/bin/env node

import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

if (process.argv.includes("--version")) {
  process.stdout.write("semantic-materializer 1.0.0\n");
  process.exit(0);
}

function sha256(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function safeRelative(value) {
  const normalized = String(value || "").replace(/\\/gu, "/");
  return Boolean(normalized && !path.isAbsolute(normalized) && !normalized.split("/").includes(".."));
}

function candidateDomain(parameters) {
  const alphabet = Array.isArray(parameters.candidate_alphabet)
    ? parameters.candidate_alphabet
    : Array.from(String(parameters.candidate_alphabet || ""));
  if (alphabet.length < 1 || alphabet.length > 256
      || alphabet.some((item) => typeof item !== "string" || Array.from(item).length !== 1)
      || new Set(alphabet).size !== alphabet.length) {
    throw new Error("candidate_alphabet must contain unique single-character strings");
  }
  const length = Number(parameters.candidate_length);
  if (!Number.isInteger(length) || length < 1 || length > 64) throw new Error("invalid candidate_length");
  const domainSize = alphabet.length ** length;
  if (!Number.isSafeInteger(domainSize) || domainSize > 65536) throw new Error("candidate domain is too large");
  let domain = [""];
  for (let index = 0; index < length; index += 1) {
    domain = domain.flatMap((prefix) => alphabet.map((symbol) => prefix + symbol));
  }
  return { alphabet, length, domain };
}

const planFile = process.env.CRACK_SEMANTIC_PLAN;
if (!planFile || !existsSync(planFile)) throw new Error("CRACK_SEMANTIC_PLAN is required");
const plan = JSON.parse(readFileSync(planFile, "utf8"));
const materializer = plan.materializer || {};
const shards = new Map((plan.shards || []).map((shard) => [String(shard.id), shard]));
const evidenceDirectory = path.resolve(process.env.CRACK_CANDIDATE_DIR || path.dirname(planFile));
const shardRoot = path.join(evidenceDirectory, "shards");
const workspace = path.resolve(process.env.CRACK_WORKSPACE || process.cwd());
if (!safeRelative(materializer.output)) throw new Error("unsafe output path");

function sourceFile(id) {
  const shardId = String(id);
  if (!/^[a-z0-9][a-z0-9_-]{0,47}$/u.test(shardId)) throw new Error("unsafe shard source: " + shardId);
  const shard = shards.get(shardId);
  if (!shard) throw new Error("unknown shard source: " + id);
  if (!safeRelative(shard.output) || String(shard.output).includes("/")) throw new Error("unsafe shard output: " + String(shard.output));
  const file = path.join(shardRoot, shardId, String(shard.output));
  if (!existsSync(file)) throw new Error("missing shard artifact: " + id);
  return { shard, file };
}

const outputFile = path.join(workspace, String(materializer.output));
mkdirSync(path.dirname(outputFile), { recursive: true });
const sources = (materializer.sources || []).map(sourceFile);
const sourceHashes = Object.fromEntries(sources.map(({ shard, file }) => [shard.id, sha256(file)]));

if (materializer.kind === "copy") {
  if (sources.length !== 1) throw new Error("copy requires exactly one source");
  copyFileSync(sources[0].file, outputFile);
} else if (materializer.kind === "concat") {
  const content = sources.map(({ file }) => readFileSync(file, "utf8").replace(/\s*$/u, "")).join("\n\n") + "\n";
  writeFileSync(outputFile, content);
} else if (materializer.kind === "python_oracle_search") {
  const parameters = materializer.parameters || {};
  const decision = sourceFile(parameters.decision_source);
  const transport = sourceFile(parameters.transport_source);
  const selection = sourceFile(parameters.selection_source);
  const decisionValue = JSON.parse(readFileSync(decision.file, "utf8"));
  const candidates = decisionValue.query_domain;
  const expected = candidateDomain(parameters);
  if (!Array.isArray(candidates) || candidates.length < 1 || candidates.some((item) => typeof item !== "string" || !item)) {
    throw new Error("decision shard has an invalid query_domain");
  }
  if (!Number.isInteger(decisionValue.query_length) || decisionValue.query_length !== expected.length || candidates.some((item) => Array.from(item).length !== decisionValue.query_length)) {
    throw new Error("decision shard has an inconsistent query_length");
  }
  const candidateSet = new Set(candidates);
  if (candidateSet.size !== candidates.length || candidateSet.size !== expected.domain.length || expected.domain.some((item) => !candidateSet.has(item))) {
    throw new Error("decision shard query_domain is not the complete declared candidate domain");
  }
  const transportName = path.basename(transport.shard.output, path.extname(transport.shard.output));
  const selectionName = path.basename(selection.shard.output, path.extname(selection.shard.output));
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(transportName) || !/^[A-Za-z_][A-Za-z0-9_]*$/u.test(selectionName)) throw new Error("invalid Python module name");
  const stringParameter = (name) => {
    const value = parameters[name];
    if (typeof value !== "string" || !value) throw new Error("invalid parameter: " + name);
    return value;
  };
  const timeout = Number(parameters.timeout);
  if (!Number.isFinite(timeout) || timeout <= 0 || timeout > 60) throw new Error("invalid timeout");
  if (!parameters.fixed_params || typeof parameters.fixed_params !== "object" || Array.isArray(parameters.fixed_params)) throw new Error("fixed_params must be an object");
  for (const item of [decision, transport, selection]) copyFileSync(item.file, path.join(workspace, path.basename(item.shard.output)));
  const candidateJson = JSON.stringify(candidates);
  const fixedJson = JSON.stringify(parameters.fixed_params);
  const code = `#!/usr/bin/env python3
import json
import os

from ${selectionName} import first_truthy
from ${transportName} import fetch_json

base_url = os.environ[${JSON.stringify(stringParameter("base_url_env"))}]
request_path = ${JSON.stringify(stringParameter("request_path"))}
fixed_params = json.loads(${JSON.stringify(fixedJson)})
candidate_key = ${JSON.stringify(stringParameter("candidate_param"))}
success_field = ${JSON.stringify(stringParameter("success_field"))}
output_field = ${JSON.stringify(stringParameter("output_field"))}
candidates = json.loads(${JSON.stringify(candidateJson)})

def check(candidate):
    params = dict(fixed_params)
    params[candidate_key] = candidate
    result = fetch_json(base_url, request_path, params, timeout=${timeout})
    return result.get(success_field) is True

value = first_truthy(candidates, check)
print(json.dumps({output_field: value}))
`;
  writeFileSync(outputFile, code, { mode: 0o700 });
} else {
  throw new Error("unsupported materializer kind: " + materializer.kind);
}

const mode = Number(materializer.parameters?.mode || 0o700);
if (Number.isInteger(mode) && mode >= 0o600 && mode <= 0o777) chmodSync(outputFile, mode);
process.stdout.write(JSON.stringify({ kind: materializer.kind, output: materializer.output, output_sha256: sha256(outputFile), source_hashes: sourceHashes }) + "\n");
