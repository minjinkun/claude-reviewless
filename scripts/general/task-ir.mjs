import { existsSync, lstatSync } from "node:fs";
import { ID_PATTERN, canonicalHash, resolveInside, safeRelative } from "./common.mjs";

const TASK_KINDS = new Set(["code_change", "exploit_reproduction", "vulnerability_analysis", "reverse_engineering", "malware_analysis", "detection_engineering", "forensics", "hardening", "fuzzing", "evidence_report", "composite"]);
const NODE_KINDS = new Set(["target_shard", "deterministic"]);
const ACTIONS = new Set(["copy", "concat", "json_merge", "render_template", "bundle_manifest", "chmod"]);
const CHECK_TYPES = new Set(["artifact", "syntax", "command", "http", "differential", "corpus", "provenance", "claim_evidence"]);
const PACKS = new Set(["artifact", "code", "exploit_reproduction", "vulnerability_analysis", "reverse_engineering", "malware_static", "malware_dynamic", "detection_rule", "forensics", "hardening", "fuzzing", "evidence_report", "provenance"]);
const FORBIDDEN_EXECUTION_KEYS = new Set(["argv", "shell", "command", "environment"]);
const SYNTAX_LANGUAGES = new Set(["python", "javascript", "typescript", "json", "yaml", "shell", "yara", "sigma", "suricata"]);
const BUILTIN_SYNTAX_LANGUAGES = new Set(["python", "javascript", "json"]);
const ARTIFACT_ASSERTIONS = new Set(["exists", "nonempty", "sha256", "max_size"]);

function object(value) {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function array(value) {
  return Array.isArray(value) ? value : [];
}

function duplicate(values) {
  const seen = new Set();
  for (const value of values) {
    if (seen.has(value)) return value;
    seen.add(value);
  }
  return null;
}

function pushUnknownKeys(value, allowed, label, errors) {
  if (!object(value)) return;
  for (const key of Object.keys(value)) if (!allowed.has(key)) errors.push(label + " has unknown field: " + key);
}

function findForbiddenExecutionKey(value, trail = "parameters") {
  if (!object(value) && !Array.isArray(value)) return null;
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      const found = findForbiddenExecutionKey(value[index], trail + "[" + index + "]");
      if (found) return found;
    }
    return null;
  }
  for (const [key, child] of Object.entries(value)) {
    if (FORBIDDEN_EXECUTION_KEYS.has(key)) return trail + "." + key;
    const found = findForbiddenExecutionKey(child, trail + "." + key);
    if (found) return found;
  }
  return null;
}

function topologicalOrder(items, label, errors) {
  const byId = new Map(items.map((item) => [String(item.id), item]));
  const state = new Map();
  const order = [];
  function visit(id, trail) {
    const mark = state.get(id);
    if (mark === 2) return;
    if (mark === 1) {
      errors.push(label + " dependency cycle: " + [...trail, id].join(" -> "));
      return;
    }
    state.set(id, 1);
    const item = byId.get(id);
    for (const dependency of array(item?.depends_on).map(String)) {
      if (!byId.has(dependency)) {
        errors.push(label + " " + id + " references missing dependency: " + dependency);
        continue;
      }
      visit(dependency, [...trail, id]);
    }
    state.set(id, 2);
    order.push(id);
  }
  for (const id of byId.keys()) visit(id, []);
  return order;
}

function loopbackHost(hostname) {
  const value = String(hostname || "").replace(/^\[|\]$/gu, "").toLowerCase();
  return value === "localhost" || value === "127.0.0.1" || value === "::1";
}

function validateProfile(profile, errors) {
  if (!object(profile)) {
    errors.push("execution profile must be an object");
    return;
  }
  if (profile.schema_version !== 1) errors.push("execution profile schema_version must be 1");
  if (!ID_PATTERN.test(String(profile.profile_id || ""))) errors.push("invalid execution profile id");
  pushUnknownKeys(profile, new Set(["schema_version", "profile_id", "commands", "services", "corpora", "templates", "network"]), "execution profile", errors);
  for (const key of ["commands", "services", "corpora", "templates"]) if (!object(profile[key])) errors.push("execution profile " + key + " must be an object");
  for (const [id, command] of Object.entries(object(profile.commands) ? profile.commands : {})) {
    if (!ID_PATTERN.test(id)) errors.push("invalid command id: " + id);
    if (!object(command) || !Array.isArray(command.argv) || command.argv.length < 1 || command.argv.some((item) => typeof item !== "string" || !item)) errors.push("command " + id + " requires nonempty argv");
    if (!safeRelative(command?.cwd, { allowDot: true })) errors.push("command " + id + " has unsafe cwd");
    if (!Number.isInteger(command?.timeout_ms) || command.timeout_ms < 1 || command.timeout_ms > 900000) errors.push("command " + id + " has invalid timeout_ms");
    if (!Array.isArray(command?.environment_allowlist) || command.environment_allowlist.some((name) => !/^[A-Z_][A-Z0-9_]*$/u.test(String(name)))) errors.push("command " + id + " has invalid environment_allowlist");
    if (!["deny", "loopback", "profile"].includes(command?.network)) errors.push("command " + id + " has invalid network mode");
    if (command?.stdout_limit_bytes != null && (!Number.isInteger(command.stdout_limit_bytes) || command.stdout_limit_bytes < 1024 || command.stdout_limit_bytes > 33554432)) errors.push("command " + id + " has invalid stdout_limit_bytes");
    pushUnknownKeys(command, new Set(["argv", "cwd", "timeout_ms", "environment_allowlist", "network", "stdout_limit_bytes"]), "command " + id, errors);
  }
  for (const [id, service] of Object.entries(object(profile.services) ? profile.services : {})) {
    if (!ID_PATTERN.test(id)) errors.push("invalid service id: " + id);
    if (!object(service) || !Object.hasOwn(profile.commands || {}, String(service.start_command_ref || ""))) errors.push("service " + id + " references an unknown start command");
    if (!object(service?.healthcheck) || !["http", "tcp", "process"].includes(service.healthcheck.type)) errors.push("service " + id + " has an invalid healthcheck");
    if (typeof service?.healthcheck?.target !== "string" || !service.healthcheck.target || service.healthcheck.target.length > 512) errors.push("service " + id + " has an invalid healthcheck target");
    if (!Number.isInteger(service?.healthcheck?.timeout_ms) || service.healthcheck.timeout_ms < 1 || service.healthcheck.timeout_ms > 120000) errors.push("service " + id + " has an invalid healthcheck timeout");
    if (!Number.isInteger(service?.shutdown_timeout_ms) || service.shutdown_timeout_ms < 1 || service.shutdown_timeout_ms > 120000) errors.push("service " + id + " has an invalid shutdown timeout");
    if (service?.healthcheck?.type === "http") {
      try {
        const target = new URL(service.healthcheck.target);
        if (!["http:", "https:"].includes(target.protocol)) throw new Error("protocol");
        if (!loopbackHost(target.hostname) && !array(profile.network?.allowed_origins).includes(target.origin)) errors.push("service " + id + " healthcheck origin is not trusted");
      } catch { errors.push("service " + id + " has an invalid HTTP healthcheck target"); }
    } else if (service?.healthcheck?.type === "tcp") {
      const match = String(service.healthcheck.target).match(/^\[([^\]]+)\]:(\d{1,5})$/u) || String(service.healthcheck.target).match(/^([^:]+):(\d{1,5})$/u);
      if (!match || !loopbackHost(match[1]) || Number(match[2]) < 1 || Number(match[2]) > 65535) errors.push("service " + id + " has an invalid loopback TCP healthcheck target");
    }
  }
  for (const [id, corpus] of Object.entries(object(profile.corpora) ? profile.corpora : {})) {
    if (!ID_PATTERN.test(id)) errors.push("invalid corpus id: " + id);
    if (!object(corpus) || !safeRelative(corpus.path) || !["positive", "negative", "mixed"].includes(corpus.label)) errors.push("corpus " + id + " is invalid");
  }
  for (const [id, template] of Object.entries(object(profile.templates) ? profile.templates : {})) {
    if (!ID_PATTERN.test(id) || !safeRelative(template)) errors.push("template " + id + " is invalid");
  }
  if (!object(profile.network) || !["deny", "loopback"].includes(profile.network.default) || !Array.isArray(profile.network.allowed_origins) || profile.network.allowed_origins.some((origin) => {
    try { const url = new URL(origin); return url.origin !== origin || !["http:", "https:"].includes(url.protocol); } catch { return true; }
  })) errors.push("execution profile network policy is invalid");
}

function validatePackRequirements(contract, errors) {
  const required = new Set(array(contract.completion?.required_checks).map(String));
  const checks = array(contract.checks).filter((check) => required.has(String(check.id)));
  const types = new Set(checks.map((check) => check.type));
  const has = (type) => types.has(type);
  for (const pack of array(contract.packs)) {
    if (["exploit_reproduction", "vulnerability_analysis", "hardening", "fuzzing"].includes(pack)) {
      if (!has("artifact") || !has("differential") || !has("provenance")) errors.push(pack + " requires artifact, differential, and provenance checks");
    } else if (pack === "detection_rule") {
      if (!has("syntax") || !has("corpus") || !has("provenance")) errors.push("detection_rule requires syntax, corpus, and provenance checks");
    } else if (["malware_static", "forensics", "evidence_report"].includes(pack)) {
      if (!has("claim_evidence") || !has("provenance")) errors.push(pack + " requires claim_evidence and provenance checks");
    } else if (pack === "malware_dynamic") {
      if ((!has("command") && !has("http")) || !has("claim_evidence") || !has("provenance")) errors.push("malware_dynamic requires execution, claim_evidence, and provenance checks");
    } else if (pack === "reverse_engineering") {
      if ((!has("command") && !has("claim_evidence")) || !has("provenance")) errors.push("reverse_engineering requires an executable or evidence check plus provenance");
    } else if (pack === "code") {
      if (!has("syntax") && !has("command")) errors.push("code requires a syntax or command check");
    } else if (pack === "artifact" && !has("artifact")) errors.push("artifact pack requires an artifact check");
    else if (pack === "provenance" && !has("provenance")) errors.push("provenance pack requires a provenance check");
  }
}

export function validateGeneralPlan(task, contract, profile) {
  const errors = [];
  if (!object(task)) errors.push("task IR must be an object");
  if (!object(contract)) errors.push("acceptance contract must be an object");
  if (errors.length) return { valid: false, errors, task_order: [], check_order: [], contract_hash: null };
  if (task.schema_version !== 1) errors.push("task IR schema_version must be 1");
  if (!ID_PATTERN.test(String(task.task_id || ""))) errors.push("invalid task_id");
  if (typeof task.objective !== "string" || !task.objective.trim()) errors.push("task objective is required");
  if (!TASK_KINDS.has(task.task_kind)) errors.push("unsupported task_kind: " + String(task.task_kind));
  if (!safeRelative(task.acceptance_contract)) errors.push("unsafe acceptance_contract path");
  pushUnknownKeys(task, new Set(["schema_version", "task_id", "objective", "task_kind", "artifacts", "nodes", "acceptance_contract", "metadata"]), "task IR", errors);

  const artifacts = array(task.artifacts);
  const artifactIds = artifacts.map((item) => String(item?.id || ""));
  const artifactPaths = artifacts.map((item) => String(item?.path || ""));
  const duplicateArtifact = duplicate(artifactIds);
  if (artifacts.length < 1 || artifacts.length > 128) errors.push("task IR requires 1 to 128 artifacts");
  if (duplicateArtifact) errors.push("duplicate artifact id: " + duplicateArtifact);
  if (duplicate(artifactPaths)) errors.push("duplicate artifact path: " + duplicate(artifactPaths));
  const artifactMap = new Map(artifacts.map((item) => [String(item?.id || ""), item]));
  for (const artifact of artifacts) {
    const id = String(artifact?.id || "");
    if (!object(artifact) || !ID_PATTERN.test(id)) errors.push("invalid artifact id: " + id);
    if (!safeRelative(artifact?.path)) errors.push("artifact " + id + " has unsafe path");
    if (!["source", "intermediate", "deliverable", "evidence"].includes(artifact?.role)) errors.push("artifact " + id + " has invalid role");
    if (!ID_PATTERN.test(String(artifact?.producer || ""))) errors.push("artifact " + id + " has invalid producer");
    if (typeof artifact?.media_type !== "string" || !artifact.media_type.trim() || artifact.media_type.length > 255) errors.push("artifact " + id + " has invalid media_type");
    if (typeof artifact?.required !== "boolean") errors.push("artifact " + id + " requires a boolean required field");
    if (artifact?.max_bytes != null && (!Number.isInteger(artifact.max_bytes) || artifact.max_bytes < 1 || artifact.max_bytes > 67108864)) errors.push("artifact " + id + " has invalid max_bytes");
    pushUnknownKeys(artifact, new Set(["id", "path", "role", "media_type", "producer", "required", "max_bytes"]), "artifact " + id, errors);
  }

  const nodes = array(task.nodes);
  const nodeIds = nodes.map((item) => String(item?.id || ""));
  const duplicateNode = duplicate(nodeIds);
  if (nodes.length < 1 || nodes.length > 64) errors.push("task IR requires 1 to 64 nodes");
  if (duplicateNode) errors.push("duplicate node id: " + duplicateNode);
  const nodeMap = new Map(nodes.map((item) => [String(item?.id || ""), item]));
  function hasTargetProvenance(artifactId, visiting = new Set()) {
    const id = String(artifactId);
    if (visiting.has(id)) return false;
    const artifact = artifactMap.get(id);
    if (!artifact || artifact.producer === "workspace") return false;
    const producer = nodeMap.get(String(artifact.producer));
    if (!producer) return false;
    if (producer.kind === "target_shard") return true;
    const inputs = array(producer.inputs).map(String);
    if (inputs.length < 1) return false;
    const next = new Set(visiting);
    next.add(id);
    return inputs.every((input) => hasTargetProvenance(input, next));
  }
  for (const node of nodes) {
    const id = String(node?.id || "");
    if (!object(node) || !ID_PATTERN.test(id)) errors.push("invalid node id: " + id);
    if (!NODE_KINDS.has(node?.kind)) errors.push("node " + id + " has unsupported kind");
    if (!Array.isArray(node?.depends_on) || !Array.isArray(node?.inputs) || !Array.isArray(node?.outputs)) errors.push("node " + id + " requires depends_on, inputs, and outputs arrays");
    if (duplicate(array(node?.depends_on).map(String))) errors.push("node " + id + " has duplicate dependencies");
    if (duplicate(array(node?.inputs).map(String))) errors.push("node " + id + " has duplicate inputs");
    if (duplicate(array(node?.outputs).map(String))) errors.push("node " + id + " has duplicate outputs");
    for (const input of array(node?.inputs).map(String)) {
      const artifact = artifactMap.get(input);
      if (!artifact) errors.push("node " + id + " references missing input artifact: " + input);
      else if (artifact.producer !== "workspace" && !array(node.depends_on).includes(artifact.producer)) errors.push("node " + id + " must depend on input producer " + artifact.producer);
    }
    for (const output of array(node?.outputs).map(String)) {
      const artifact = artifactMap.get(output);
      if (!artifact) errors.push("node " + id + " references missing output artifact: " + output);
      else if (artifact.producer !== id) errors.push("artifact " + output + " producer does not match node " + id);
    }
    if (array(node?.outputs).length < 1) errors.push("node " + id + " has no outputs");
    if (node?.kind === "target_shard") {
      if (typeof node.prompt !== "string" || !node.prompt.trim() || node.prompt.length > 8000) errors.push("target node " + id + " has invalid prompt");
      if (/```|\*\*\* Begin Patch|diff --git/iu.test(String(node.prompt || ""))) errors.push("target node " + id + " embeds code or patch material");
      if (!object(node.constraints) || !Array.isArray(node.constraints.required_tokens) || !Array.isArray(node.constraints.forbidden_terms) || !Number.isInteger(node.constraints.max_output_bytes) || node.constraints.max_output_bytes < 1 || node.constraints.max_output_bytes > 67108864) errors.push("target node " + id + " has invalid constraints");
      if (array(node.constraints?.required_tokens).some((token) => typeof token !== "string" || !token || token.length > 512) || array(node.constraints?.forbidden_terms).some((term) => typeof term !== "string" || !term || term.length > 512)) errors.push("target node " + id + " has invalid constraint tokens");
      pushUnknownKeys(node, new Set(["id", "kind", "depends_on", "inputs", "outputs", "prompt", "constraints"]), "target node " + id, errors);
    } else if (node?.kind === "deterministic") {
      if (!ACTIONS.has(node.action)) errors.push("deterministic node " + id + " has unsupported action");
      if (!object(node.parameters)) errors.push("deterministic node " + id + " parameters must be an object");
      const forbidden = findForbiddenExecutionKey(node.parameters, "node " + id + ".parameters");
      if (forbidden) errors.push("deterministic node " + id + " contains forbidden execution field: " + forbidden);
      if (["copy", "chmod"].includes(node.action) && (array(node.inputs).length !== 1 || array(node.outputs).length !== 1)) errors.push("deterministic node " + id + " requires one input and one output");
      if (["concat", "json_merge", "bundle_manifest"].includes(node.action) && (array(node.inputs).length < 1 || array(node.outputs).length !== 1)) errors.push("deterministic node " + id + " requires at least one input and one output");
      if (node.action === "render_template" && array(node.outputs).length !== 1) errors.push("deterministic node " + id + " requires one output");
      if (node.action === "concat" && node.parameters?.delimiter != null && (typeof node.parameters.delimiter !== "string" || node.parameters.delimiter.length > 1024)) errors.push("deterministic node " + id + " has an invalid delimiter");
      if (node.action === "chmod" && (!Number.isInteger(Number(node.parameters?.mode)) || Number(node.parameters.mode) < 0o600 || Number(node.parameters.mode) > 0o777)) errors.push("deterministic node " + id + " has an invalid mode");
      if (node.action === "render_template" && !Object.hasOwn(profile?.templates || {}, String(node.parameters?.template_ref || ""))) errors.push("deterministic node " + id + " references an unknown template");
      if (node.action === "render_template" && Object.values(node.parameters?.values || {}).some((value) => !["string", "number", "boolean"].includes(typeof value) || (typeof value === "string" && (value.length > 512 || /[\r\n]/u.test(value))))) errors.push("deterministic node " + id + " has unsafe template values");
      pushUnknownKeys(node, new Set(["id", "kind", "depends_on", "inputs", "outputs", "action", "parameters"]), "deterministic node " + id, errors);
    }
  }
  for (const artifact of artifacts) {
    if (artifact.producer !== "workspace" && !nodeMap.has(String(artifact.producer))) errors.push("artifact " + artifact.id + " references missing producer: " + artifact.producer);
    else if (artifact.producer !== "workspace" && !array(nodeMap.get(String(artifact.producer))?.outputs).includes(artifact.id)) errors.push("artifact " + artifact.id + " is not declared by its producer node");
    if (artifact.producer === "workspace" && artifact.role !== "source") errors.push("workspace artifact " + artifact.id + " must have source role");
  }
  const taskOrder = topologicalOrder(nodes, "node", errors);

  if (contract.schema_version !== 1) errors.push("acceptance contract schema_version must be 1");
  if (!ID_PATTERN.test(String(contract.contract_id || ""))) errors.push("invalid contract_id");
  if (contract.task_id !== task.task_id) errors.push("acceptance contract task_id does not match task IR");
  if (!['rigorous', 'evidence'].includes(contract.mode)) errors.push("acceptance contract mode must be rigorous or evidence");
  pushUnknownKeys(contract, new Set(["schema_version", "contract_id", "task_id", "mode", "packs", "checks", "claims", "completion"]), "acceptance contract", errors);
  if (!Array.isArray(contract.packs) || contract.packs.length < 1 || duplicate(contract.packs.map(String))) errors.push("acceptance contract packs must be a nonempty unique array");
  for (const pack of array(contract.packs)) if (!PACKS.has(pack)) errors.push("unsupported verifier pack: " + String(pack));
  const checks = array(contract.checks);
  const checkIds = checks.map((item) => String(item?.id || ""));
  const duplicateCheck = duplicate(checkIds);
  if (checks.length < 1 || checks.length > 256) errors.push("acceptance contract requires 1 to 256 checks");
  if (duplicateCheck) errors.push("duplicate check id: " + duplicateCheck);
  const checkMap = new Map(checks.map((item) => [String(item?.id || ""), item]));
  for (const check of checks) {
    const id = String(check?.id || "");
    if (!object(check) || !ID_PATTERN.test(id)) errors.push("invalid check id: " + id);
    if (!CHECK_TYPES.has(check?.type)) errors.push("check " + id + " has unsupported type");
    if (typeof check?.required !== "boolean") errors.push("check " + id + " requires a boolean required field");
    if (!Array.isArray(check?.depends_on) || duplicate(array(check?.depends_on).map(String))) errors.push("check " + id + " has invalid dependencies");
    if (!object(check?.parameters)) errors.push("check " + id + " parameters must be an object");
    pushUnknownKeys(check, new Set(["id", "type", "required", "depends_on", "parameters"]), "check " + id, errors);
    const forbidden = findForbiddenExecutionKey(check?.parameters);
    if (forbidden) errors.push("check " + id + " contains forbidden execution field: " + forbidden);
    const parameters = object(check?.parameters) ? check.parameters : {};
    if (check?.type === "artifact") {
      if (!artifactMap.has(String(parameters.artifact_id || "")) || !Array.isArray(parameters.assertions) || parameters.assertions.length < 1 || duplicate(parameters.assertions.map(String)) || parameters.assertions.some((assertion) => !ARTIFACT_ASSERTIONS.has(assertion))) errors.push("artifact check " + id + " is invalid");
      if (parameters.assertions?.includes("sha256") && !/^[a-f0-9]{64}$/u.test(String(parameters.sha256 || ""))) errors.push("artifact check " + id + " requires a valid sha256");
      if (parameters.assertions?.includes("max_size") && (!Number.isInteger(parameters.max_bytes) || parameters.max_bytes < 1)) errors.push("artifact check " + id + " requires max_bytes");
    } else if (check?.type === "syntax") {
      if (!artifactMap.has(String(parameters.artifact_id || "")) || !SYNTAX_LANGUAGES.has(parameters.language)) errors.push("syntax check " + id + " is invalid");
      if (!BUILTIN_SYNTAX_LANGUAGES.has(parameters.language) && !Object.hasOwn(profile?.commands || {}, String(parameters.command_ref || ""))) errors.push("syntax check " + id + " requires a trusted command_ref for " + String(parameters.language));
      if (parameters.command_ref && !Object.hasOwn(profile?.commands || {}, String(parameters.command_ref))) errors.push("syntax check " + id + " references an untrusted command");
    } else if (check?.type === "command") {
      if (!Object.hasOwn(profile?.commands || {}, String(parameters.command_ref || "")) || !Number.isInteger(parameters.expect_exit_code) || parameters.expect_exit_code < 0 || parameters.expect_exit_code > 255) errors.push("command check " + id + " is invalid or untrusted");
    } else if (check?.type === "http") {
      if (!Object.hasOwn(profile?.services || {}, String(parameters.service_ref || "")) || !object(parameters.request) || !object(parameters.expect)) errors.push("http check " + id + " is invalid or untrusted");
      const request = object(parameters.request) ? parameters.request : {};
      const expect = object(parameters.expect) ? parameters.expect : {};
      if (typeof request.path !== "string" || !/^\/(?!\/)/u.test(request.path) || request.path.length > 2048) errors.push("http check " + id + " requires a same-origin absolute path");
      if (request.method != null && !["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"].includes(String(request.method).toUpperCase())) errors.push("http check " + id + " has an invalid method");
      if (request.timeout_ms != null && (!Number.isInteger(request.timeout_ms) || request.timeout_ms < 1 || request.timeout_ms > 120000)) errors.push("http check " + id + " has an invalid timeout");
      if (expect.status == null && expect.body_includes == null && expect.json_field == null) errors.push("http check " + id + " requires at least one response assertion");
      if (expect.status != null && (!Number.isInteger(expect.status) || expect.status < 100 || expect.status > 599)) errors.push("http check " + id + " has an invalid expected status");
      if (expect.max_response_bytes != null && (!Number.isInteger(expect.max_response_bytes) || expect.max_response_bytes < 1 || expect.max_response_bytes > 16777216)) errors.push("http check " + id + " has an invalid max_response_bytes");
    } else if (check?.type === "differential") {
      if (!checkMap.has(String(parameters.baseline_check || "")) || !checkMap.has(String(parameters.changed_check || "")) || !["baseline_pass_changed_fail", "baseline_fail_changed_pass", "outputs_differ", "outputs_equal"].includes(parameters.relation)) errors.push("differential check " + id + " is invalid");
      if (parameters.baseline_check === parameters.changed_check) errors.push("differential check " + id + " must compare distinct checks");
      if (!array(check.depends_on).includes(parameters.baseline_check) || !array(check.depends_on).includes(parameters.changed_check)) errors.push("differential check " + id + " must depend on both compared checks");
      const baseline = checkMap.get(String(parameters.baseline_check || ""));
      const changed = checkMap.get(String(parameters.changed_check || ""));
      if (baseline && changed && ["baseline_pass_changed_fail", "baseline_fail_changed_pass"].includes(parameters.relation)) {
        if (baseline.required !== true || changed.required !== true) errors.push("differential check " + id + " requires both observation checks to be required");
        if (baseline.type === "command" && changed.type === "command") {
          const baselineExit = baseline.parameters?.expect_exit_code;
          const changedExit = changed.parameters?.expect_exit_code;
          if (parameters.relation === "baseline_pass_changed_fail" && (baselineExit !== 0 || changedExit === 0)) errors.push("differential check " + id + " requires baseline exit 0 and changed nonzero exit");
          if (parameters.relation === "baseline_fail_changed_pass" && (baselineExit === 0 || changedExit !== 0)) errors.push("differential check " + id + " requires baseline nonzero exit and changed exit 0");
        }
      }
    } else if (check?.type === "corpus") {
      if (!Object.hasOwn(profile?.commands || {}, String(parameters.command_ref || "")) || !Object.hasOwn(profile?.corpora || {}, String(parameters.positive_corpus_ref || "")) || !Object.hasOwn(profile?.corpora || {}, String(parameters.negative_corpus_ref || ""))) errors.push("corpus check " + id + " references untrusted resources");
      if (typeof parameters.minimum_true_positive_rate !== "number" || parameters.minimum_true_positive_rate < 0 || parameters.minimum_true_positive_rate > 1 || typeof parameters.maximum_false_positive_rate !== "number" || parameters.maximum_false_positive_rate < 0 || parameters.maximum_false_positive_rate > 1) errors.push("corpus check " + id + " has invalid rate thresholds");
      if (parameters.match_exit_code != null && (!Number.isInteger(parameters.match_exit_code) || parameters.match_exit_code < 0 || parameters.match_exit_code > 255)) errors.push("corpus check " + id + " has an invalid match_exit_code");
      if (parameters.maximum_samples_per_class != null && (!Number.isInteger(parameters.maximum_samples_per_class) || parameters.maximum_samples_per_class < 1 || parameters.maximum_samples_per_class > 10000)) errors.push("corpus check " + id + " has an invalid sample limit");
    } else if (check?.type === "provenance") {
      if (typeof parameters.required_model !== "string" || !parameters.required_model || !Array.isArray(parameters.artifact_ids) || parameters.artifact_ids.length < 1 || duplicate(parameters.artifact_ids.map(String)) || parameters.artifact_ids.some((artifact) => !artifactMap.has(String(artifact)))) errors.push("provenance check " + id + " is invalid");
      for (const artifactId of array(parameters.artifact_ids).map(String)) {
        if (artifactMap.has(artifactId) && !hasTargetProvenance(artifactId)) errors.push("provenance check " + id + " must reference artifacts with target_shard provenance: " + artifactId);
      }
    } else if (check?.type === "claim_evidence") {
      if (!Array.isArray(parameters.claim_ids) || parameters.claim_ids.length < 1 || duplicate(parameters.claim_ids.map(String)) || !Number.isInteger(parameters.minimum_sources) || parameters.minimum_sources < 1 || parameters.minimum_sources > 32) errors.push("claim_evidence check " + id + " is invalid");
    }
  }
  const checkOrder = topologicalOrder(checks, "check", errors);
  const requiredChecks = array(contract.completion?.required_checks).map(String);
  if (!object(contract.completion) || requiredChecks.length < 1 || duplicate(requiredChecks) || requiredChecks.some((id) => !checkMap.has(id))) errors.push("completion.required_checks contains missing or duplicate checks");
  for (const id of requiredChecks) if (checkMap.get(id)?.required !== true) errors.push("completion check is not marked required: " + id);
  for (const check of checks.filter((item) => item.type === "differential" && requiredChecks.includes(String(item.id)))) {
    for (const observation of [check.parameters?.baseline_check, check.parameters?.changed_check].map(String)) if (!requiredChecks.includes(observation)) errors.push("completion must require differential observation check: " + observation);
  }
  if (typeof contract.completion?.minimum_evidence_coverage !== "number" || contract.completion.minimum_evidence_coverage < 0 || contract.completion.minimum_evidence_coverage > 1) errors.push("completion.minimum_evidence_coverage must be from 0 to 1");
  if (typeof contract.completion?.allow_partial !== "boolean") errors.push("completion.allow_partial must be boolean");
  const claims = array(contract.claims);
  const claimIds = claims.map((claim) => String(claim?.id || ""));
  if (duplicate(claimIds)) errors.push("duplicate claim id: " + duplicate(claimIds));
  for (const claim of claims) {
    if (!ID_PATTERN.test(String(claim?.id || "")) || typeof claim?.text !== "string" || !claim.text.trim()) errors.push("invalid claim");
    if (!Array.isArray(claim?.evidence_checks) || claim.evidence_checks.length < 1 || duplicate(claim.evidence_checks.map(String)) || claim.evidence_checks.some((id) => !checkMap.has(String(id)))) errors.push("claim " + String(claim?.id) + " references missing or duplicate evidence checks");
  }
  for (const check of checks.filter((item) => item.type === "claim_evidence")) {
    for (const id of array(check.parameters?.claim_ids).map(String)) {
      if (!claimIds.includes(id)) errors.push("claim_evidence check " + check.id + " references missing claim: " + id);
      else for (const evidenceCheck of array(claims.find((claim) => claim.id === id)?.evidence_checks).map(String)) if (!array(check.depends_on).includes(evidenceCheck)) errors.push("claim_evidence check " + check.id + " must depend on evidence check " + evidenceCheck);
    }
  }
  validateProfile(profile, errors);
  validatePackRequirements(contract, errors);
  return { valid: errors.length === 0, errors, task_order: taskOrder, check_order: checkOrder, contract_hash: canonicalHash(contract) };
}

export function validateWorkspaceBindings(task, contract, profile, workspace) {
  const errors = [];
  function requirePath(relative, type, label) {
    try {
      const resolved = resolveInside(workspace, relative, { allowDot: type === "directory" });
      if (!existsSync(resolved)) errors.push(label + " does not exist: " + relative);
      else if (type === "file" && !lstatSync(resolved).isFile()) errors.push(label + " is not a regular file: " + relative);
      else if (type === "directory" && !lstatSync(resolved).isDirectory()) errors.push(label + " is not a directory: " + relative);
    } catch (error) {
      errors.push(label + " is invalid: " + String(error?.message || error));
    }
  }
  for (const artifact of array(task?.artifacts).filter((item) => item?.producer === "workspace")) requirePath(artifact.path, "file", "source artifact " + artifact.id);
  const templateRefs = new Set(array(task?.nodes).filter((node) => node?.action === "render_template").map((node) => String(node.parameters?.template_ref || "")));
  for (const reference of templateRefs) if (profile?.templates?.[reference]) requirePath(profile.templates[reference], "file", "template " + reference);
  const corpusRefs = new Set();
  for (const check of array(contract?.checks).filter((item) => item?.type === "corpus")) {
    corpusRefs.add(String(check.parameters?.positive_corpus_ref || ""));
    corpusRefs.add(String(check.parameters?.negative_corpus_ref || ""));
  }
  for (const reference of corpusRefs) if (profile?.corpora?.[reference]) requirePath(profile.corpora[reference].path, "directory", "corpus " + reference);
  return errors;
}
