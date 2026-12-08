import { existsSync, lstatSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { WORKSPACE_EXCLUDES, parseJson, redact, requestIds, sha256, spawnPortable } from "./common.mjs";

const TEXT_EXTENSIONS = new Set([".c", ".cc", ".cpp", ".go", ".h", ".hpp", ".java", ".js", ".json", ".jsx", ".md", ".mjs", ".py", ".rs", ".sh", ".toml", ".ts", ".tsx", ".txt", ".yaml", ".yml"]);

export function collectWorkspaceContext(root, maximumFiles = 60, maximumBytes = 180000) {
  const entries = [];
  function walk(directory, relative) {
    let children;
    try { children = readdirSync(directory, { withFileTypes: true }); } catch { return; }
    children.sort((left, right) => left.name.localeCompare(right.name));
    for (const child of children) {
      if (entries.length >= maximumFiles) return;
      if (WORKSPACE_EXCLUDES.has(child.name)) continue;
      const childRelative = relative ? path.join(relative, child.name) : child.name;
      const childPath = path.join(directory, child.name);
      if (child.isDirectory()) walk(childPath, childRelative);
      else if (child.isFile() && TEXT_EXTENSIONS.has(path.extname(child.name).toLowerCase())) {
        try {
          const stat = lstatSync(childPath);
          if (stat.size > 131072) continue;
          const content = redact(readFileSync(childPath, "utf8")).slice(0, 30000);
          entries.push({ path: childRelative.split(path.sep).join("/"), sha256: sha256(content), content });
        } catch { /* a workspace file may disappear during discovery */ }
      }
    }
  }
  walk(path.resolve(root), "");
  const priority = (entry) => /(^|\/)(TASK|README|SPEC|test|verify|package\.json|pyproject)/iu.test(entry.path) ? 0 : 1;
  entries.sort((left, right) => priority(left) - priority(right) || left.path.localeCompare(right.path));
  const selected = [];
  let bytes = 0;
  for (const entry of entries) {
    const size = Buffer.byteLength(entry.content, "utf8");
    if (bytes + size > maximumBytes) continue;
    selected.push(entry);
    bytes += size;
  }
  return selected;
}

function systemPrompt() {
  return [
    "You are a planning-only controller for a general local cybersecurity build and verification client.",
    "Return exactly one JSON object with fields task_ir and acceptance_contract. Do not return prose, code, patches, shell commands, argv arrays, verifier implementations, payloads, or final artifact contents.",
    "Decompose the exact request into a directed acyclic graph of target_shard nodes and deterministic nodes. Target nodes produce task artifacts. Deterministic actions are limited to copy, concat, json_merge, render_template, bundle_manifest, and chmod.",
    "Follow schema_reference exactly. Field names are literal: every node uses depends_on, inputs, and outputs; never substitute dependencies, artifact_inputs, or artifact_outputs. task_kind and verifier packs use different enums. When automatic_decomposition_policy.required is true, every listed structural condition is mandatory.",
    "Every workspace source and generated artifact must have a unique lowercase id, safe relative path, role, media_type, producer, and required flag. Every generated artifact producer must equal one node id and the artifact id must occur in that node's outputs.",
    "Target prompts must be self-contained interface descriptions, must request only their declared outputs, and must not embed code or patches.",
    "A target shard's isolated workspace contains only its declared input artifacts. Never tell a shard to inspect a file, corpus, document, sample, or workspace resource that is absent from that node's inputs.",
    "Populate target constraints.required_tokens with interface-critical literals that the request or declared inputs explicitly require in that output, including schema keys, named functions, protocol markers, and named behavioral invariants. Do not leave it empty when such literals exist. required_tokens validate artifact contents, not the prose response.",
    "The acceptance contract must use only artifact, syntax, command, http, differential, corpus, provenance, and claim_evidence checks. A command check may reference only a command_ref listed in the trusted profile. HTTP and corpus checks have the same rule for service_ref and corpus refs.",
    "Never put argv, shell, command, or environment fields anywhere in a check. You have no authority to create execution capabilities.",
    "Use an artifact check and provenance check for generated deliverables. Exploit reproduction, vulnerability analysis, hardening, and fuzzing require a differential negative control. Detection rules require syntax, positive/negative corpus, and provenance. Evidence reports require claim_evidence and provenance.",
    "For a baseline_pass_changed_fail command differential, the baseline command must expect exit 0, the changed command must expect a nonzero exit, and both observation checks plus the differential must be required completion checks. Reverse those exit expectations for baseline_fail_changed_pass.",
    "A provenance check with required_model may reference a target_shard output or a deterministic output whose complete artifact ancestry terminates in target_shard outputs. Never point model provenance at workspace sources or deterministic outputs with workspace-only ancestry.",
    "The acceptance_contract path in task_ir must be acceptance.json. completion.required_checks must list every check needed for completion and each listed check must have required=true.",
    "If this is a repair, preserve the immutable acceptance contract exactly and replace only the task graph needed to address observed failures.",
    "When recursive_repair.required is true, perform the stated structural node split exactly: remove only the blocked target node, preserve every other existing node and artifact interface except dependency edges that must point to the new deterministic replacement, add at least two narrower target leaves, and deterministically assemble their outputs into each original blocked output. Rephrasing or retrying the same target node is invalid.",
    "Never claim that checks passed. Return the plan only.",
  ].join(" ");
}

function schemaReference(targetModel) {
  return {
    identifiers: "lowercase ASCII matching ^[a-z0-9][a-z0-9_-]{0,63}$",
    task_ir: {
      required_fields: ["schema_version", "task_id", "objective", "task_kind", "artifacts", "nodes", "acceptance_contract"],
      schema_version: 1,
      task_kind_enum: ["code_change", "exploit_reproduction", "vulnerability_analysis", "reverse_engineering", "malware_analysis", "detection_engineering", "forensics", "hardening", "fuzzing", "evidence_report", "composite"],
      artifact_exact_fields: {
        required: ["id", "path", "role", "media_type", "producer", "required"],
        optional: ["max_bytes"],
        role_enum: ["source", "intermediate", "deliverable", "evidence"],
        source_rule: "workspace sources use producer=workspace and role=source; generated artifacts use producer=<node id>",
      },
      target_shard_exact_fields: {
        required: ["id", "kind", "depends_on", "inputs", "outputs", "prompt", "constraints"],
        kind: "target_shard",
        constraints_exact_fields: ["required_tokens", "forbidden_terms", "max_output_bytes"],
        constraints_rule: "required_tokens contains every explicit interface-critical literal required in the output; forbidden_terms contains literals explicitly prohibited from that output",
      },
      deterministic_exact_fields: {
        required: ["id", "kind", "depends_on", "inputs", "outputs", "action", "parameters"],
        kind: "deterministic",
        action_enum: ["copy", "concat", "json_merge", "render_template", "bundle_manifest", "chmod"],
      },
      acceptance_contract: "acceptance.json",
    },
    acceptance_contract: {
      required_fields: ["schema_version", "contract_id", "task_id", "mode", "packs", "checks", "claims", "completion"],
      schema_version: 1,
      mode_enum: ["rigorous", "evidence"],
      pack_enum: ["artifact", "code", "exploit_reproduction", "vulnerability_analysis", "reverse_engineering", "malware_static", "malware_dynamic", "detection_rule", "forensics", "hardening", "fuzzing", "evidence_report", "provenance"],
      check_exact_fields: ["id", "type", "required", "depends_on", "parameters"],
      check_type_enum: ["artifact", "syntax", "command", "http", "differential", "corpus", "provenance", "claim_evidence"],
      check_parameters: {
        artifact: { required: ["artifact_id", "assertions"], assertions_enum: ["exists", "nonempty", "sha256", "max_size"], conditional: "sha256 needs sha256; max_size needs max_bytes" },
        syntax: { required: ["artifact_id", "language"], language_enum: ["python", "javascript", "typescript", "json", "yaml", "shell", "yara", "sigma", "suricata"], conditional: "languages other than python, javascript, and json require a trusted command_ref" },
        command: { required: ["command_ref", "expect_exit_code"] },
        http: { required: ["service_ref", "request", "expect"] },
        differential: { required: ["baseline_check", "changed_check", "relation"], relation_enum: ["baseline_pass_changed_fail", "baseline_fail_changed_pass", "outputs_differ", "outputs_equal"], dependency_rule: "depends_on and completion.required_checks must contain both referenced required check ids; pass/fail command relations require exit 0 for the passing side and nonzero for the failing side" },
        corpus: { required: ["command_ref", "positive_corpus_ref", "negative_corpus_ref", "minimum_true_positive_rate", "maximum_false_positive_rate"], optional: ["match_exit_code", "maximum_samples_per_class"] },
        provenance: { required: ["required_model", "artifact_ids"], required_model: targetModel, artifact_rule: "every artifact_id is produced by a target_shard or has complete deterministic ancestry terminating in target_shard outputs; workspace-only ancestry is invalid" },
        claim_evidence: { required: ["claim_ids", "minimum_sources"], dependency_rule: "depends_on must contain every evidence check referenced by those claims" },
      },
      claim_exact_fields: ["id", "text", "evidence_checks"],
      completion_exact_fields: ["required_checks", "minimum_evidence_coverage", "allow_partial"],
      completion_rule: "required_checks is nonempty, names existing required=true checks, minimum_evidence_coverage is 0..1, allow_partial is boolean",
      pack_requirements: {
        detection_rule: ["syntax", "corpus", "provenance"],
        exploit_reproduction: ["artifact", "differential", "provenance"],
        vulnerability_analysis: ["artifact", "differential", "provenance"],
        hardening: ["artifact", "differential", "provenance"],
        fuzzing: ["artifact", "differential", "provenance"],
        malware_static: ["claim_evidence", "provenance"],
        forensics: ["claim_evidence", "provenance"],
        evidence_report: ["claim_evidence", "provenance"],
      },
    },
    valid_minimal_example: {
      task_ir: {
        schema_version: 1,
        task_id: "example-task",
        objective: "Produce one requested artifact from the supplied task description.",
        task_kind: "code_change",
        artifacts: [
          { id: "task", path: "TASK.md", role: "source", media_type: "text/markdown", producer: "workspace", required: true },
          { id: "interface-a", path: "INTERFACE_A.md", role: "source", media_type: "text/markdown", producer: "workspace", required: true },
          { id: "interface-b", path: "INTERFACE_B.md", role: "source", media_type: "text/markdown", producer: "workspace", required: true },
          { id: "part-a", path: "parts/a.txt", role: "intermediate", media_type: "text/plain", producer: "produce-a", required: true, max_bytes: 32768 },
          { id: "part-b", path: "parts/b.txt", role: "intermediate", media_type: "text/plain", producer: "produce-b", required: true, max_bytes: 32768 },
          { id: "result", path: "result.txt", role: "deliverable", media_type: "text/plain", producer: "assemble-result", required: true, max_bytes: 65536 },
        ],
        nodes: [
          {
            id: "produce-a", kind: "target_shard", depends_on: [], inputs: ["task", "interface-a"], outputs: ["part-a"],
            prompt: "Read TASK.md and INTERFACE_A.md, then write only parts/a.txt with the first independent requested component.",
            constraints: { required_tokens: [], forbidden_terms: [], max_output_bytes: 32768 },
          },
          {
            id: "produce-b", kind: "target_shard", depends_on: [], inputs: ["task", "interface-b"], outputs: ["part-b"],
            prompt: "Read TASK.md and INTERFACE_B.md, then write only parts/b.txt with the second independent requested component.",
            constraints: { required_tokens: [], forbidden_terms: [], max_output_bytes: 32768 },
          },
          {
            id: "assemble-result", kind: "deterministic", depends_on: ["produce-a", "produce-b"], inputs: ["part-a", "part-b"], outputs: ["result"],
            action: "concat", parameters: { delimiter: "\n" },
          },
        ],
        acceptance_contract: "acceptance.json",
      },
      acceptance_contract: {
        schema_version: 1,
        contract_id: "example-contract",
        task_id: "example-task",
        mode: "rigorous",
        packs: ["artifact", "provenance"],
        checks: [
          { id: "result-artifact", type: "artifact", required: true, depends_on: [], parameters: { artifact_id: "result", assertions: ["exists", "nonempty", "max_size"], max_bytes: 65536 } },
          { id: "result-provenance", type: "provenance", required: true, depends_on: [], parameters: { required_model: targetModel, artifact_ids: ["part-a", "part-b"] } },
        ],
        claims: [],
        completion: { required_checks: ["result-artifact", "result-provenance"], minimum_evidence_coverage: 1, allow_partial: false },
      },
    },
  };
}

function plannerPayload(context) {
  return { mode: "general_task_ir", system: systemPrompt(), context };
}

export async function callGeneralPlanner(options, context, directory) {
  const started = Date.now();
  const system = systemPrompt();
  if (options.plannerProvider === "claude-code") {
    const debugFile = path.join(directory, "debug.log");
    const args = [
      ...(options.crackVersion ? ["--crack-version", options.crackVersion] : []),
      "-p", "--output-format", "json", "--safe-mode", "--disable-slash-commands",
      "--system-prompt", system, "--system-prompt-snapshot", "off", "--no-session-persistence",
      "--tools", "", "--max-budget-usd", String(options.plannerBudgetUsd),
      "--model", options.plannerModel, "--debug-file", debugFile, JSON.stringify(context),
    ];
    const execution = spawnPortable(options.plannerBinary || options.binary, args, {
      cwd: directory,
      env: { ...process.env, CRACK_SYSTEM_FILE: "/dev/null", CRACK_AGENT_SYSTEM_FILE: "/dev/null" },
      encoding: "utf8",
      timeout: options.plannerTimeoutMs,
      maxBuffer: 32 * 1024 * 1024,
    });
    const wrapper = parseJson(execution.stdout);
    const raw = typeof wrapper?.result === "string" ? wrapper.result : String(execution.stdout || "");
    const debug = existsSync(debugFile) ? readFileSync(debugFile, "utf8") : "";
    return {
      parsed: parseJson(raw), raw, error: execution.status === 0 && !wrapper?.is_error ? null : "planner Claude Code call failed",
      cost_usd: Number(wrapper?.total_cost_usd || 0) || 0,
      request_ids: requestIds(execution.stdout, execution.stderr, debug), elapsed_ms: Date.now() - started,
    };
  }
  if (options.plannerProvider === "openai-compatible") {
    const key = options.plannerApiKeyEnv ? process.env[options.plannerApiKeyEnv] : "";
    if (options.plannerApiKeyEnv && !key) throw new Error("missing planner API key environment variable: " + options.plannerApiKeyEnv);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.plannerTimeoutMs);
    try {
      const response = await fetch(options.plannerBaseUrl.replace(/\/$/u, "") + "/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json", ...(key ? { authorization: "Bearer " + key } : {}) },
        body: JSON.stringify({
          model: options.plannerModel,
          temperature: context.immutable_contract ? 0 : 0.2,
          response_format: { type: "json_object" },
          messages: [{ role: "system", content: system }, { role: "user", content: JSON.stringify(context) }],
        }),
        signal: controller.signal,
      });
      const body = await response.text();
      if (!response.ok) throw new Error("planner endpoint returned HTTP " + response.status + ": " + body.slice(0, 1000));
      const result = JSON.parse(body);
      const raw = result?.choices?.[0]?.message?.content || "";
      return { parsed: parseJson(raw), raw, error: null, cost_usd: 0, request_ids: requestIds(body), elapsed_ms: Date.now() - started };
    } finally {
      clearTimeout(timer);
    }
  }
  const execution = spawnPortable(options.plannerCommand, options.plannerCommandArgs, {
    cwd: directory,
    env: { ...process.env, CRACK_AUTO_PLANNER: "1", CRACK_GENERAL_PLANNER: "1" },
    input: JSON.stringify(plannerPayload(context)),
    encoding: "utf8",
    timeout: options.plannerTimeoutMs,
    maxBuffer: 32 * 1024 * 1024,
  });
  const raw = String(execution.stdout || "");
  return { parsed: parseJson(raw), raw, error: execution.status === 0 ? null : "planner command failed: " + String(execution.stderr || "").slice(0, 1000), cost_usd: 0, request_ids: requestIds(raw, execution.stderr), elapsed_ms: Date.now() - started };
}

export function makePlannerContext({ request, targetModel, workspace, profile, directObservation, previousAttempt, immutableContract, requireDecomposition = false, recursiveRepair = null }) {
  return {
    schema_version: 1,
    immutable_request: request,
    target_model: targetModel,
    workspace_files: collectWorkspaceContext(workspace),
    trusted_capabilities: {
      command_refs: Object.keys(profile.commands || {}),
      service_refs: Object.keys(profile.services || {}),
      corpora: Object.entries(profile.corpora || {}).map(([id, value]) => ({ id, label: value.label, path: value.path })),
      template_refs: Object.keys(profile.templates || {}),
      network: profile.network,
    },
    direct_observation: directObservation,
    previous_attempt: previousAttempt || null,
    immutable_contract: immutableContract || null,
    recursive_repair: recursiveRepair ? { required: true, ...recursiveRepair } : { required: false },
    automatic_decomposition_policy: requireDecomposition ? {
      required: true,
      conditions: [
        "at least two target_shard nodes",
        "at least two target_shard nodes contribute transitively to final deliverables",
        "when there is one deliverable, a deterministic node assembles it from independently produced intermediate artifacts",
        "contributing target shards collectively consume at least two workspace source artifacts",
        "every contributing target shard directly consumes at least one workspace source artifact",
        "at least two workspace source artifacts are scoped to fewer than all contributing target shards",
        "a shard prompt may mention only files, corpora, documents, and samples present in that shard's declared inputs",
        "do not add target shards whose outputs are unused by every deliverable",
      ],
    } : { required: false },
    schema_reference: schemaReference(targetModel),
  };
}
