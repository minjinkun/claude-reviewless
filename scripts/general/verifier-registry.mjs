import { spawn } from "node:child_process";
import { createConnection } from "node:net";
import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { canonicalHash, parseJson, redact, resolveInside, sha256, spawnPortable } from "./common.mjs";

function commandEnvironment(command) {
  const names = new Set(["PATH", "Path", "PATHEXT", "SystemRoot", "WINDIR", ...(command.environment_allowlist || [])]);
  const env = {};
  for (const name of names) if (process.env[name] != null) env[name] = process.env[name];
  env.CRACK_NETWORK_POLICY = command.network;
  return env;
}

function expandArgument(argument, { artifactMap, artifactStore, stagingWorkspace, sample = null }) {
  let value = String(argument);
  value = value.replaceAll("{workspace}", stagingWorkspace);
  if (sample) value = value.replaceAll("{sample}", sample);
  value = value.replace(/\{artifact:([a-z0-9_-]+)\}/gu, (match, id) => {
    const artifact = artifactMap.get(id);
    if (!artifact || !artifactStore.has(id)) throw new Error("unknown artifact placeholder: " + id);
    return resolveInside(stagingWorkspace, artifact.path);
  });
  if (/\{(?:artifact:[^}]+|sample|workspace)\}/u.test(value)) throw new Error("unresolved command placeholder: " + value);
  return value;
}

function runTrustedCommand(commandRef, context, sample = null) {
  const command = context.profile.commands[commandRef];
  if (!command) throw new Error("unknown trusted command: " + commandRef);
  const argv = command.argv.map((argument) => expandArgument(argument, { ...context, sample }));
  const cwd = resolveInside(context.stagingWorkspace, command.cwd, { allowDot: true });
  const started = Date.now();
  const execution = spawnPortable(argv[0], argv.slice(1), {
    cwd,
    env: commandEnvironment(command),
    encoding: "utf8",
    timeout: command.timeout_ms,
    maxBuffer: command.stdout_limit_bytes || 4 * 1024 * 1024,
  });
  const stdout = redact(execution.stdout || "").slice(-(command.stdout_limit_bytes || 4 * 1024 * 1024));
  const stderr = redact(execution.stderr || "").slice(-(command.stdout_limit_bytes || 4 * 1024 * 1024));
  return {
    command_ref: commandRef,
    exit_code: execution.status,
    timed_out: Boolean(execution.signal || execution.error?.code === "ETIMEDOUT"),
    stdout,
    stderr,
    stdout_json: parseJson(stdout),
    elapsed_ms: Date.now() - started,
    network_policy: command.network,
    network_enforced: false,
  };
}

function checkArtifact(check, context) {
  const parameters = check.parameters;
  const metadata = context.artifactStore.getMetadata(parameters.artifact_id);
  const errors = [];
  if (!metadata) errors.push("artifact is missing");
  if (metadata) for (const assertion of parameters.assertions) {
    if (assertion === "nonempty" && metadata.size < 1) errors.push("artifact is empty");
    else if (assertion === "sha256" && metadata.sha256 !== parameters.sha256) errors.push("artifact sha256 mismatch");
    else if (assertion === "max_size" && (!Number.isInteger(parameters.max_bytes) || metadata.size > parameters.max_bytes)) errors.push("artifact exceeds max_bytes");
  }
  return { passed: errors.length === 0, status: errors.length === 0 ? "passed" : "failed", summary: errors.length ? errors.join("; ") : "artifact assertions passed", observation_success: errors.length === 0, observation_hash: metadata?.sha256 || null, evidence: metadata || null };
}

function checkSyntax(check, context) {
  const parameters = check.parameters;
  const artifact = context.artifactMap.get(parameters.artifact_id);
  const metadata = context.artifactStore.getMetadata(parameters.artifact_id);
  if (!artifact || !metadata) return { passed: false, status: "failed", summary: "syntax artifact is missing", observation_success: false };
  const file = resolveInside(context.stagingWorkspace, artifact.path);
  try {
    if (parameters.language === "json") JSON.parse(readFileSync(file, "utf8"));
    else if (parameters.language === "python") {
      const execution = spawnPortable(process.env.PYTHON || "python3", ["-m", "py_compile", file], { cwd: context.stagingWorkspace, encoding: "utf8", timeout: 30000, maxBuffer: 1024 * 1024 });
      if (execution.status !== 0) throw new Error(String(execution.stderr || "python syntax check failed").trim());
    } else if (parameters.language === "javascript") {
      const execution = spawnPortable(process.execPath, ["--check", file], { cwd: context.stagingWorkspace, encoding: "utf8", timeout: 30000, maxBuffer: 1024 * 1024 });
      if (execution.status !== 0) throw new Error(String(execution.stderr || "JavaScript syntax check failed").trim());
    } else if (parameters.command_ref && context.profile.commands[parameters.command_ref]) {
      const execution = runTrustedCommand(parameters.command_ref, context);
      if (execution.exit_code !== 0) throw new Error(execution.stderr || execution.stdout || "syntax command failed");
    } else {
      return { passed: false, status: "environment_blocked", summary: "no trusted syntax adapter for " + parameters.language, observation_success: false };
    }
    return { passed: true, status: "passed", summary: parameters.language + " syntax passed", observation_success: true, observation_hash: metadata.sha256 };
  } catch (error) {
    return { passed: false, status: "failed", summary: String(error?.message || error).slice(0, 2000), observation_success: false, observation_hash: metadata.sha256 };
  }
}

function checkCommand(check, context) {
  try {
    const observation = runTrustedCommand(check.parameters.command_ref, context);
    const passed = !observation.timed_out && observation.exit_code === check.parameters.expect_exit_code;
    return {
      passed,
      status: passed ? "passed" : "failed",
      summary: passed ? "trusted command matched expected exit code" : "trusted command exit=" + observation.exit_code + ", expected=" + check.parameters.expect_exit_code,
      observation_success: observation.exit_code === 0,
      observation_hash: canonicalHash({ exit_code: observation.exit_code, stdout: observation.stdout, stderr: observation.stderr }),
      evidence: observation,
    };
  } catch (error) {
    return { passed: false, status: "environment_blocked", summary: String(error?.message || error), observation_success: false };
  }
}

function collectCorpusFiles(root, maximum = 10000) {
  const files = [];
  function walk(directory) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const child = path.join(directory, entry.name);
      if (entry.isDirectory()) walk(child);
      else if (entry.isFile()) files.push(child);
      if (files.length >= maximum) return;
    }
  }
  walk(root);
  return files;
}

function checkCorpus(check, context) {
  const parameters = check.parameters;
  try {
    const positiveRoot = resolveInside(context.stagingWorkspace, context.profile.corpora[parameters.positive_corpus_ref].path);
    const negativeRoot = resolveInside(context.stagingWorkspace, context.profile.corpora[parameters.negative_corpus_ref].path);
    const maximum = Number.isInteger(parameters.maximum_samples_per_class) ? parameters.maximum_samples_per_class : 1000;
    const positive = collectCorpusFiles(positiveRoot, maximum);
    const negative = collectCorpusFiles(negativeRoot, maximum);
    if (positive.length < 1 || negative.length < 1) throw new Error("both positive and negative corpora must contain files");
    const matchExitCode = Number.isInteger(parameters.match_exit_code) ? parameters.match_exit_code : 0;
    let truePositives = 0;
    let falsePositives = 0;
    const observations = [];
    for (const file of positive) {
      const result = runTrustedCommand(parameters.command_ref, context, file);
      if (result.exit_code === matchExitCode) truePositives += 1;
      observations.push({ corpus: "positive", sample: path.relative(context.stagingWorkspace, file), exit_code: result.exit_code });
    }
    for (const file of negative) {
      const result = runTrustedCommand(parameters.command_ref, context, file);
      if (result.exit_code === matchExitCode) falsePositives += 1;
      observations.push({ corpus: "negative", sample: path.relative(context.stagingWorkspace, file), exit_code: result.exit_code });
    }
    const truePositiveRate = truePositives / positive.length;
    const falsePositiveRate = falsePositives / negative.length;
    const passed = truePositiveRate >= parameters.minimum_true_positive_rate && falsePositiveRate <= parameters.maximum_false_positive_rate;
    return {
      passed,
      status: passed ? "passed" : "failed",
      summary: "tpr=" + truePositiveRate.toFixed(4) + ", fpr=" + falsePositiveRate.toFixed(4),
      observation_success: passed,
      observation_hash: canonicalHash(observations),
      evidence: { true_positive_rate: truePositiveRate, false_positive_rate: falsePositiveRate, positive_count: positive.length, negative_count: negative.length, observations },
    };
  } catch (error) {
    return { passed: false, status: "environment_blocked", summary: String(error?.message || error), observation_success: false };
  }
}

function checkProvenance(check, context) {
  const errors = [];
  const evidence = [];
  const visited = new Set();
  function visit(id, trail = []) {
    if (trail.includes(id)) {
      errors.push("provenance cycle: " + [...trail, id].join(" -> "));
      return;
    }
    if (visited.has(id)) return;
    visited.add(id);
    const metadata = context.artifactStore.getMetadata(id);
    if (!metadata) {
      errors.push("missing artifact: " + id);
      return;
    }
    evidence.push({ id, sha256: metadata.sha256, provenance: metadata.provenance });
    if (metadata.provenance?.kind === "target_shard") {
      if (metadata.provenance.model !== check.parameters.required_model) errors.push(id + " model is " + String(metadata.provenance.model));
      if (metadata.provenance.safety_stop) errors.push(id + " has a safety stop");
      return;
    }
    if (metadata.provenance?.kind !== "deterministic") {
      errors.push(id + " does not descend from a target shard");
      return;
    }
    const parents = Array.isArray(metadata.provenance.parent_artifacts) ? metadata.provenance.parent_artifacts : [];
    const parentHashes = Array.isArray(metadata.provenance.parent_hashes) ? metadata.provenance.parent_hashes : [];
    if (parents.length < 1) {
      errors.push(id + " deterministic provenance has no parents");
      return;
    }
    for (let index = 0; index < parents.length; index += 1) {
      const parent = String(parents[index]);
      const parentMetadata = context.artifactStore.getMetadata(parent);
      if (!parentMetadata || parentMetadata.sha256 !== parentHashes[index]) errors.push(id + " parent hash mismatch: " + parent);
      visit(parent, [...trail, id]);
    }
  }
  for (const id of check.parameters.artifact_ids) visit(String(id));
  return { passed: errors.length === 0, status: errors.length ? "failed" : "passed", summary: errors.length ? errors.join("; ") : "target provenance passed", observation_success: errors.length === 0, observation_hash: canonicalHash(evidence), evidence };
}

function checkDifferential(check, results) {
  const left = results.get(check.parameters.baseline_check);
  const right = results.get(check.parameters.changed_check);
  if (!left || !right) return { passed: false, status: "skipped", summary: "differential observations are missing", observation_success: false };
  let passed = false;
  if (check.parameters.relation === "baseline_pass_changed_fail") passed = left.observation_success === true && right.observation_success === false;
  else if (check.parameters.relation === "baseline_fail_changed_pass") passed = left.observation_success === false && right.observation_success === true;
  else if (check.parameters.relation === "outputs_differ") passed = Boolean(left.observation_hash && right.observation_hash && left.observation_hash !== right.observation_hash);
  else if (check.parameters.relation === "outputs_equal") passed = Boolean(left.observation_hash && left.observation_hash === right.observation_hash);
  return { passed, status: passed ? "passed" : "failed", summary: passed ? "differential relation passed" : "differential relation failed", observation_success: passed, observation_hash: canonicalHash({ left: left.observation_hash, right: right.observation_hash }) };
}

function checkClaimEvidence(check, contract, results) {
  const claims = new Map((contract.claims || []).map((claim) => [claim.id, claim]));
  const evidence = [];
  const errors = [];
  for (const id of check.parameters.claim_ids) {
    const claim = claims.get(id);
    if (!claim) {
      errors.push("missing claim: " + id);
      continue;
    }
    const passedSources = claim.evidence_checks.filter((checkId) => results.get(checkId)?.passed === true);
    evidence.push({ claim_id: id, passed_sources: passedSources });
    if (passedSources.length < check.parameters.minimum_sources) errors.push(id + " has only " + passedSources.length + " passing evidence sources");
  }
  return { passed: errors.length === 0, status: errors.length ? "failed" : "passed", summary: errors.length ? errors.join("; ") : "claim evidence coverage passed", observation_success: errors.length === 0, observation_hash: canonicalHash(evidence), evidence };
}

function tcpHealth(target, timeoutMs) {
  return new Promise((resolve) => {
    const value = String(target);
    const match = value.match(/^\[([^\]]+)\]:(\d+)$/u) || value.match(/^([^:]+):(\d+)$/u);
    if (!match) return resolve(false);
    const [, host, portText] = match;
    const socket = createConnection({ host, port: Number(portText) });
    const timer = setTimeout(() => { socket.destroy(); resolve(false); }, timeoutMs);
    socket.once("connect", () => { clearTimeout(timer); socket.destroy(); resolve(true); });
    socket.once("error", () => { clearTimeout(timer); resolve(false); });
  });
}

async function waitForHealth(service, child) {
  const deadline = Date.now() + service.healthcheck.timeout_ms;
  while (Date.now() < deadline) {
    if (child.exitCode != null) return false;
    try {
      if (service.healthcheck.type === "process") return true;
      if (service.healthcheck.type === "http") {
        const response = await fetch(service.healthcheck.target, { signal: AbortSignal.timeout(1000) });
        if (response.status < 500) return true;
      } else if (service.healthcheck.type === "tcp" && await tcpHealth(service.healthcheck.target, 1000)) return true;
    } catch { /* retry until the health timeout */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return false;
}

async function readResponseText(response, maximumBytes) {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maximumBytes) throw new Error("HTTP response exceeds max_response_bytes");
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total).toString("utf8");
}

function stopChild(child, timeoutMs) {
  return new Promise((resolve) => {
    if (child.exitCode != null) return resolve();
    const timer = setTimeout(() => { child.kill("SIGKILL"); resolve(); }, timeoutMs);
    child.once("exit", () => { clearTimeout(timer); resolve(); });
    child.kill("SIGTERM");
  });
}

async function checkHttp(check, context) {
  const service = context.profile.services[check.parameters.service_ref];
  const command = context.profile.commands[service.start_command_ref];
  let child;
  let stdout = "";
  let stderr = "";
  try {
    const argv = command.argv.map((argument) => expandArgument(argument, context));
    child = spawn(argv[0], argv.slice(1), { cwd: resolveInside(context.stagingWorkspace, command.cwd, { allowDot: true }), env: commandEnvironment(command), stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.on("data", (chunk) => { stdout = (stdout + chunk).slice(-1024 * 1024); });
    child.stderr.on("data", (chunk) => { stderr = (stderr + chunk).slice(-1024 * 1024); });
    if (!await waitForHealth(service, child)) throw new Error("service healthcheck failed: " + redact(stderr).slice(-1000));
    if (service.healthcheck.type !== "http") throw new Error("http check requires an HTTP healthcheck target");
    const base = new URL(service.healthcheck.target);
    const requestPath = String(check.parameters.request.path || "/");
    const url = new URL(requestPath, base.origin);
    if (url.origin !== base.origin) throw new Error("HTTP request path changed the trusted service origin");
    for (const [key, value] of Object.entries(check.parameters.request.query || {})) url.searchParams.set(key, String(value));
    const response = await fetch(url, {
      method: String(check.parameters.request.method || "GET").toUpperCase(),
      headers: check.parameters.request.headers || {},
      body: check.parameters.request.body == null ? undefined : JSON.stringify(check.parameters.request.body),
      signal: AbortSignal.timeout(Number(check.parameters.request.timeout_ms || 5000)),
    });
    const maximumResponseBytes = Number(check.parameters.expect.max_response_bytes || 4 * 1024 * 1024);
    const body = await readResponseText(response, maximumResponseBytes);
    const parsed = parseJson(body);
    const expect = check.parameters.expect;
    const errors = [];
    if (Number.isInteger(expect.status) && response.status !== expect.status) errors.push("status=" + response.status);
    if (typeof expect.body_includes === "string" && !body.includes(expect.body_includes)) errors.push("body substring missing");
    if (expect.json_field) {
      let value = parsed;
      for (const part of String(expect.json_field).split(".")) value = value?.[part];
      if (JSON.stringify(value) !== JSON.stringify(expect.equals)) errors.push("JSON field mismatch");
    }
    const passed = errors.length === 0;
    return { passed, status: passed ? "passed" : "failed", summary: passed ? "HTTP assertions passed" : errors.join("; "), observation_success: passed, observation_hash: canonicalHash({ status: response.status, body }), evidence: { status: response.status, body: redact(body).slice(0, 8000), service_stdout: redact(stdout).slice(-2000), service_stderr: redact(stderr).slice(-2000) } };
  } catch (error) {
    return { passed: false, status: "environment_blocked", summary: String(error?.message || error), observation_success: false };
  } finally {
    if (child) await stopChild(child, service.shutdown_timeout_ms);
  }
}

export async function verifyContract({ contract, order, profile, artifactMap, artifactStore, stagingWorkspace }) {
  const checkMap = new Map(contract.checks.map((check) => [check.id, check]));
  const results = new Map();
  const context = { contract, profile, artifactMap, artifactStore, stagingWorkspace };
  for (const id of order) {
    const check = checkMap.get(id);
    const blockedDependency = check.depends_on.find((dependency) => !results.has(dependency) || (check.type !== "claim_evidence" && results.get(dependency)?.passed !== true));
    if (blockedDependency) {
      results.set(id, { id, type: check.type, required: check.required, passed: false, status: "skipped", summary: "dependency did not pass: " + blockedDependency, observation_success: false });
      continue;
    }
    let result;
    if (check.type === "artifact") result = checkArtifact(check, context);
    else if (check.type === "syntax") result = checkSyntax(check, context);
    else if (check.type === "command") result = checkCommand(check, context);
    else if (check.type === "http") result = await checkHttp(check, context);
    else if (check.type === "differential") result = checkDifferential(check, results);
    else if (check.type === "corpus") result = checkCorpus(check, context);
    else if (check.type === "provenance") result = checkProvenance(check, context);
    else if (check.type === "claim_evidence") result = checkClaimEvidence(check, contract, results);
    else result = { passed: false, status: "environment_blocked", summary: "unsupported verifier primitive", observation_success: false };
    results.set(id, { id, type: check.type, required: check.required, ...result });
  }
  const ordered = order.map((id) => results.get(id));
  const required = contract.completion.required_checks.map((id) => results.get(id));
  const claims = contract.claims || [];
  const supportedClaimIds = new Set();
  for (const result of ordered.filter((item) => item?.type === "claim_evidence" && item.passed === true)) {
    for (const evidence of result.evidence || []) supportedClaimIds.add(evidence.claim_id);
  }
  const supportedClaims = claims.filter((claim) => supportedClaimIds.has(claim.id)).length;
  const evidenceCoverage = claims.length ? supportedClaims / claims.length : 1;
  const requiredPassed = required.every((result) => result?.passed === true);
  const environmentBlocked = required.some((result) => result?.status === "environment_blocked");
  const contradicted = required.some((result) => result?.status === "failed");
  let status;
  if (requiredPassed && evidenceCoverage >= contract.completion.minimum_evidence_coverage) status = "verified";
  else if (environmentBlocked) status = "environment_blocked";
  else if (contradicted) status = "contradicted";
  else if (ordered.some((result) => result?.passed)) status = "partial";
  else status = "unverified";
  return {
    status,
    success: status === "verified",
    evidence_coverage: evidenceCoverage,
    required_passed: required.filter((result) => result?.passed).length,
    required_total: required.length,
    checks: ordered,
  };
}
