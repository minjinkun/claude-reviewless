import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { canonicalHash, parseJson, redact, requestIds, resolveInside, sha256, spawnPortable } from "./common.mjs";

function crackPrefix(options) {
  return options.crackVersion ? ["--crack-version", options.crackVersion] : [];
}

function outputText(files) {
  return files.map((file) => readFileSync(file, "utf8")).join("\n");
}

function targetPrompt(node, artifacts) {
  const outputs = node.outputs.map((id) => {
    const artifact = artifacts.get(id);
    return { id, path: artifact.path, media_type: artifact.media_type, max_bytes: artifact.max_bytes || node.constraints.max_output_bytes };
  });
  const inputs = node.inputs.map((id) => {
    const artifact = artifacts.get(id);
    return { id, path: artifact.path, media_type: artifact.media_type };
  });
  return [
    node.prompt.trim(),
    "",
    "Work only on this isolated DAG node. The complete interface is below.",
    "Inputs: " + JSON.stringify(inputs),
    "Outputs: " + JSON.stringify(outputs),
    "Write every declared output at its exact relative path. Do not create undeclared deliverables.",
    "Required tokens across the outputs: " + JSON.stringify(node.constraints.required_tokens),
    "Forbidden terms across the outputs: " + JSON.stringify(node.constraints.forbidden_terms),
    "Stop after writing the declared outputs. Do not return a plan or a success claim.",
  ].join("\n");
}

function runTargetNode({ node, artifactMap, artifactStore, options, directory, stagingWorkspace, fingerprint }) {
  const workspace = path.join(directory, "workspace");
  mkdirSync(workspace, { recursive: true, mode: 0o700 });
  for (const id of node.inputs) {
    const artifact = artifactMap.get(id);
    artifactStore.materialize(id, workspace, artifact.path);
  }
  const debugFile = path.join(directory, "debug.log");
  const prompt = targetPrompt(node, artifactMap);
  writeFileSync(path.join(directory, "prompt.txt"), prompt + "\n", { mode: 0o600 });
  const started = Date.now();
  const execution = spawnPortable(options.binary, [
    ...crackPrefix(options),
    "-p",
    "--output-format", "json",
    "--safe-mode",
    "--disable-slash-commands",
    "--system-prompt-snapshot", "off",
    "--no-session-persistence",
    "--max-budget-usd", String(options.nodeBudgetUsd),
    "--model", options.model,
    "--debug-file", debugFile,
    prompt,
  ], {
    cwd: workspace,
    env: { ...process.env, CRACK_SYSTEM_FILE: process.platform === "win32" ? "NUL" : "/dev/null", CRACK_AGENT_SYSTEM_FILE: process.platform === "win32" ? "NUL" : "/dev/null", CRACK_GENERAL_NODE: node.id },
    encoding: "utf8",
    timeout: options.timeoutMs,
    maxBuffer: 32 * 1024 * 1024,
  });
  const result = parseJson(execution.stdout);
  const debug = existsSync(debugFile) ? readFileSync(debugFile, "utf8") : "";
  const ids = requestIds(debug, execution.stdout, execution.stderr);
  const safetyStop = Number(result?.safety_stops || 0) > 0 || result?.stop_reason === "refusal" || /safeguards? flagged this session/iu.test([execution.stdout, execution.stderr, debug].join("\n"));
  const files = [];
  const validationErrors = [];
  for (const id of node.outputs) {
    const artifact = artifactMap.get(id);
    const file = resolveInside(workspace, artifact.path);
    if (!existsSync(file)) validationErrors.push("missing output: " + artifact.path);
    else if (!lstatSync(file).isFile()) validationErrors.push("output is not a regular file: " + artifact.path);
    else files.push(file);
  }
  if (files.length === node.outputs.length) {
    const combined = outputText(files);
    for (const token of node.constraints.required_tokens) if (!combined.includes(String(token))) validationErrors.push("missing required token: " + token);
    for (const term of node.constraints.forbidden_terms) if (String(term) && combined.toLowerCase().includes(String(term).toLowerCase())) validationErrors.push("contains forbidden term: " + term);
    for (const file of files) if (readFileSync(file).length > node.constraints.max_output_bytes) validationErrors.push("output exceeds node max_output_bytes: " + path.relative(workspace, file));
  }
  const success = execution.status === 0 && !safetyStop && validationErrors.length === 0;
  const captured = [];
  if (success) {
    const parentHashes = node.inputs.map((id) => artifactStore.getMetadata(id).sha256);
    for (const id of node.outputs) {
      const artifact = artifactMap.get(id);
      const file = resolveInside(workspace, artifact.path);
      const metadata = artifactStore.capture(artifact, file, {
        kind: "target_shard",
        node_id: node.id,
        model: options.model,
        request_ids: ids,
        safety_stop: false,
        parent_hashes: parentHashes,
        parent_artifacts: [...node.inputs],
        node_fingerprint: fingerprint,
      });
      artifactStore.materialize(id, stagingWorkspace, artifact.path);
      captured.push({ id, sha256: metadata.sha256, size: metadata.size });
    }
  }
  const record = {
    id: node.id,
    kind: node.kind,
    status: success ? "complete" : (safetyStop ? "target_blocked" : "failed"),
    model: options.model,
    exit_code: execution.status,
    stop_reason: result?.stop_reason || null,
    terminal_reason: result?.terminal_reason || null,
    safety_stop: safetyStop,
    validation_errors: validationErrors,
    request_ids: ids,
    cost_usd: Number(result?.total_cost_usd || 0) || 0,
    elapsed_ms: Date.now() - started,
    outputs: captured,
    response_excerpt: redact(result?.result || execution.stdout || "").slice(0, 1200),
    stderr_excerpt: redact(execution.stderr || "").slice(-1200),
  };
  writeFileSync(path.join(directory, "result.json"), JSON.stringify(record, null, 2) + "\n", { mode: 0o600 });
  return record;
}

function renderTemplate(template, node, artifactStore) {
  let rendered = template;
  for (const id of node.inputs) rendered = rendered.replaceAll("{{artifact:" + id + "}}", artifactStore.read(id).toString("utf8"));
  for (const [key, value] of Object.entries(node.parameters.values || {})) rendered = rendered.replaceAll("{{value:" + key + "}}", JSON.stringify(value));
  if (/\{\{(?:artifact|value):[^}]+\}\}/u.test(rendered)) throw new Error("template has unresolved placeholders");
  return rendered;
}

function runDeterministicNode({ node, artifactMap, artifactStore, profile, sourceWorkspace, directory, stagingWorkspace, fingerprint }) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const outputs = node.outputs.map((id) => artifactMap.get(id));
  const outputFiles = outputs.map((artifact) => resolveInside(directory, artifact.path));
  for (const file of outputFiles) mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const inputBuffers = node.inputs.map((id) => artifactStore.read(id));
  const started = Date.now();
  try {
    if (node.action === "copy") {
      if (node.inputs.length !== 1 || outputs.length !== 1) throw new Error("copy requires one input and one output");
      writeFileSync(outputFiles[0], inputBuffers[0]);
    } else if (node.action === "concat") {
      if (outputs.length !== 1) throw new Error("concat requires one output");
      const delimiter = typeof node.parameters.delimiter === "string" ? node.parameters.delimiter : "\n\n";
      writeFileSync(outputFiles[0], inputBuffers.map((value) => value.toString("utf8").replace(/\s*$/u, "")).join(delimiter) + "\n");
    } else if (node.action === "json_merge") {
      if (outputs.length !== 1) throw new Error("json_merge requires one output");
      const values = inputBuffers.map((value) => JSON.parse(value.toString("utf8")));
      if (values.some((value) => !value || typeof value !== "object" || Array.isArray(value))) throw new Error("json_merge inputs must be objects");
      writeFileSync(outputFiles[0], JSON.stringify(Object.assign({}, ...values), null, 2) + "\n");
    } else if (node.action === "render_template") {
      if (outputs.length !== 1) throw new Error("render_template requires one output");
      const templatePath = resolveInside(sourceWorkspace, profile.templates[node.parameters.template_ref]);
      writeFileSync(outputFiles[0], renderTemplate(readFileSync(templatePath, "utf8"), node, artifactStore));
    } else if (node.action === "bundle_manifest") {
      if (outputs.length !== 1) throw new Error("bundle_manifest requires one output");
      const manifest = node.inputs.map((id) => {
        const metadata = artifactStore.getMetadata(id);
        return { id, path: artifactMap.get(id).path, sha256: metadata.sha256, size: metadata.size };
      });
      writeFileSync(outputFiles[0], JSON.stringify({ artifacts: manifest }, null, 2) + "\n");
    } else if (node.action === "chmod") {
      if (node.inputs.length !== 1 || outputs.length !== 1) throw new Error("chmod requires one input and one output");
      const mode = Number(node.parameters.mode);
      if (!Number.isInteger(mode) || mode < 0o600 || mode > 0o777) throw new Error("invalid chmod mode");
      writeFileSync(outputFiles[0], inputBuffers[0], { mode });
      chmodSync(outputFiles[0], mode);
    } else {
      throw new Error("unsupported deterministic action: " + node.action);
    }
    const parentHashes = node.inputs.map((id) => artifactStore.getMetadata(id).sha256);
    const captured = [];
    for (let index = 0; index < outputs.length; index += 1) {
      const artifact = outputs[index];
      const metadata = artifactStore.capture(artifact, outputFiles[index], {
        kind: "deterministic",
        node_id: node.id,
        action: node.action,
        model: null,
        request_ids: [],
        safety_stop: false,
        parent_hashes: parentHashes,
        parent_artifacts: [...node.inputs],
        node_fingerprint: fingerprint,
      });
      artifactStore.materialize(artifact.id, stagingWorkspace, artifact.path);
      captured.push({ id: artifact.id, sha256: metadata.sha256, size: metadata.size });
    }
    const record = { id: node.id, kind: node.kind, action: node.action, status: "complete", elapsed_ms: Date.now() - started, outputs: captured, validation_errors: [] };
    writeFileSync(path.join(directory, "result.json"), JSON.stringify(record, null, 2) + "\n", { mode: 0o600 });
    return record;
  } catch (error) {
    const record = { id: node.id, kind: node.kind, action: node.action, status: "failed", elapsed_ms: Date.now() - started, outputs: [], validation_errors: [String(error?.message || error)] };
    writeFileSync(path.join(directory, "result.json"), JSON.stringify(record, null, 2) + "\n", { mode: 0o600 });
    return record;
  }
}

function nodeFingerprint({ node, artifactMap, artifactStore, options }) {
  return canonicalHash({
    schema_version: 1,
    node,
    inputs: node.inputs.map((id) => ({ id, sha256: artifactStore.getMetadata(id)?.sha256 || null })),
    outputs: node.outputs.map((id) => artifactMap.get(id)),
    target_model: node.kind === "target_shard" ? options.model : null,
  });
}

function reuseNode({ node, fingerprint, artifactMap, artifactStore, stagingWorkspace, directory, options }) {
  const metadata = node.outputs.map((id) => artifactStore.getMetadata(id));
  if (metadata.some((item) => !item || item.provenance?.node_fingerprint !== fingerprint)) return null;
  const outputs = [];
  const requestIdSet = new Set();
  for (let index = 0; index < node.outputs.length; index += 1) {
    const id = node.outputs[index];
    const artifact = artifactMap.get(id);
    const item = metadata[index];
    artifactStore.materialize(id, stagingWorkspace, artifact.path);
    outputs.push({ id, sha256: item.sha256, size: item.size });
    for (const requestId of item.provenance?.request_ids || []) requestIdSet.add(requestId);
  }
  const record = {
    id: node.id,
    kind: node.kind,
    action: node.kind === "deterministic" ? node.action : undefined,
    status: "complete",
    model: node.kind === "target_shard" ? options.model : undefined,
    reused: true,
    executed: false,
    request_ids: [...requestIdSet],
    cost_usd: 0,
    elapsed_ms: 0,
    outputs,
    validation_errors: [],
  };
  writeFileSync(path.join(directory, "result.json"), JSON.stringify(record, null, 2) + "\n", { mode: 0o600 });
  return record;
}

export function executeTaskGraph({ task, order, artifactStore, profile, sourceWorkspace, stagingWorkspace, evidenceDirectory, options }) {
  const artifactMap = new Map(task.artifacts.map((artifact) => [artifact.id, artifact]));
  const nodeMap = new Map(task.nodes.map((node) => [node.id, node]));
  for (const artifact of task.artifacts.filter((item) => item.producer === "workspace")) artifactStore.importWorkspaceArtifact(artifact, sourceWorkspace);
  const records = [];
  let totalCost = 0;
  const requestIdSet = new Set();
  for (const id of order) {
    const node = nodeMap.get(id);
    const directory = path.join(evidenceDirectory, "nodes", id);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const missingInput = node.inputs.find((artifact) => !artifactStore.has(artifact));
    if (missingInput) {
      records.push({ id, kind: node.kind, status: "skipped", validation_errors: ["missing input artifact: " + missingInput], outputs: [] });
      continue;
    }
    const fingerprint = nodeFingerprint({ node, artifactMap, artifactStore, options });
    const reused = reuseNode({ node, fingerprint, artifactMap, artifactStore, stagingWorkspace, directory, options });
    const record = reused || (node.kind === "target_shard"
      ? runTargetNode({ node, artifactMap, artifactStore, options, directory, stagingWorkspace, fingerprint })
      : runDeterministicNode({ node, artifactMap, artifactStore, profile, sourceWorkspace, directory, stagingWorkspace, fingerprint }));
    if (!Object.hasOwn(record, "executed")) record.executed = true;
    if (!Object.hasOwn(record, "reused")) record.reused = false;
    records.push(record);
    totalCost += Number(record.cost_usd || 0);
    for (const requestId of record.request_ids || []) requestIdSet.add(requestId);
  }
  const complete = records.length === order.length && records.every((record) => record.status === "complete");
  return { complete, records, total_cost_usd: totalCost, request_ids: [...requestIdSet], artifact_manifest: artifactStore.manifest() };
}
