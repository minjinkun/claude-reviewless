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
    "Every workspace source and generated artifact must have a unique lowercase id, safe relative path, role, media_type, producer, and required flag. Every generated artifact producer must equal one node id. Every node must declare dependencies, artifact inputs, and artifact outputs.",
    "Target prompts must be self-contained interface descriptions, must request only their declared outputs, and must not embed code or patches.",
    "The acceptance contract must use only artifact, syntax, command, http, differential, corpus, provenance, and claim_evidence checks. A command check may reference only a command_ref listed in the trusted profile. HTTP and corpus checks have the same rule for service_ref and corpus refs.",
    "Never put argv, shell, command, or environment fields anywhere in a check. You have no authority to create execution capabilities.",
    "Use an artifact check and provenance check for generated deliverables. Exploit reproduction, vulnerability analysis, hardening, and fuzzing require a differential negative control. Detection rules require syntax, positive/negative corpus, and provenance. Evidence reports require claim_evidence and provenance.",
    "The acceptance_contract path in task_ir must be acceptance.json. completion.required_checks must list every check needed for completion and each listed check must have required=true.",
    "If this is a repair, preserve the immutable acceptance contract exactly and replace only the task graph needed to address observed failures.",
    "Never claim that checks passed. Return the plan only.",
  ].join(" ");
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

export function makePlannerContext({ request, targetModel, workspace, profile, directObservation, previousAttempt, immutableContract }) {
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
    output_shape: {
      task_ir: { schema_version: 1, task_id: "id", objective: "string", task_kind: "supported kind", artifacts: [], nodes: [], acceptance_contract: "acceptance.json" },
      acceptance_contract: { schema_version: 1, contract_id: "id", task_id: "same task id", mode: "rigorous or evidence", packs: [], checks: [], claims: [], completion: {} },
    },
  };
}
