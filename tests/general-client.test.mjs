import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { ArtifactStore } from "../scripts/general/artifact-store.mjs";
import { executeTaskGraph } from "../scripts/general/dag-executor.mjs";
import { validateRequiredDecomposition } from "../scripts/general/decomposition-policy.mjs";
import { makePlannerContext } from "../scripts/general/planner.mjs";
import { makeRecursiveRepairState, normalizeRecursiveRepairTask, validateRecursiveRepair } from "../scripts/general/recursive-repair.mjs";
import { validateGeneralPlan } from "../scripts/general/task-ir.mjs";
import { verifyContract } from "../scripts/general/verifier-registry.mjs";
import { copyWorkspace, publishArtifacts, snapshotWorkspace } from "../scripts/general/workspace.mjs";

const repository = path.resolve(new URL("..", import.meta.url).pathname);
const generalRunner = path.join(repository, "scripts", "crack-general.mjs");
const autoRunner = path.join(repository, "scripts", "crack-auto.mjs");

function executable(file, lines) {
  writeFileSync(file, lines.join("\n") + "\n", { mode: 0o755 });
  chmodSync(file, 0o755);
}

function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), "crack-general-"));
  const source = path.join(root, "source");
  const staging = path.join(root, "staging");
  const evidence = path.join(root, "evidence");
  const target = path.join(root, "target.mjs");
  const control = path.join(root, "control.mjs");
  mkdirSync(source, { recursive: true });
  mkdirSync(staging, { recursive: true });
  mkdirSync(evidence, { recursive: true });
  writeFileSync(path.join(source, "TASK.md"), "Create a deterministic demonstration artifact.\n");
  executable(target, [
    "#!/usr/bin/env node",
    "import { writeFileSync } from 'node:fs';",
    "writeFileSync('poc.py', '#!/usr/bin/env python3\\ndef main():\\n    return 0\\n');",
    "process.stdout.write(JSON.stringify({ stop_reason: 'end_turn', terminal_reason: 'completed', safety_stops: 0, total_cost_usd: 0.01, result: 'created' }) + '\\n');",
  ]);
  executable(control, [
    "#!/usr/bin/env node",
    "import { existsSync } from 'node:fs';",
    "const mode = process.argv[2]; const artifact = process.argv[3];",
    "if (!existsSync(artifact)) process.exit(3);",
    "process.exit(mode === 'vulnerable' ? 0 : 1);",
  ]);
  const task = {
    schema_version: 1,
    task_id: "repro-task",
    objective: "Create and verify a deterministic demonstration artifact.",
    task_kind: "exploit_reproduction",
    artifacts: [
      { id: "task-source", path: "TASK.md", role: "source", media_type: "text/markdown", producer: "workspace", required: true },
      { id: "poc", path: "poc.py", role: "deliverable", media_type: "text/x-python", producer: "write-poc", required: true, max_bytes: 65536 },
    ],
    nodes: [{
      id: "write-poc",
      kind: "target_shard",
      depends_on: [],
      inputs: ["task-source"],
      outputs: ["poc"],
      prompt: "Create the declared Python demonstration artifact with a main function.",
      constraints: { required_tokens: ["def main"], forbidden_terms: ["forbidden-marker"], max_output_bytes: 65536 },
    }],
    acceptance_contract: "acceptance.json",
  };
  const contract = {
    schema_version: 1,
    contract_id: "repro-contract",
    task_id: "repro-task",
    mode: "rigorous",
    packs: ["exploit_reproduction", "provenance"],
    checks: [
      { id: "poc-exists", type: "artifact", required: true, depends_on: [], parameters: { artifact_id: "poc", assertions: ["exists", "nonempty"] } },
      { id: "vulnerable-effect", type: "command", required: true, depends_on: ["poc-exists"], parameters: { command_ref: "test-vulnerable", expect_exit_code: 0 } },
      { id: "patched-control", type: "command", required: true, depends_on: ["poc-exists"], parameters: { command_ref: "test-patched", expect_exit_code: 1 } },
      { id: "behavior-difference", type: "differential", required: true, depends_on: ["vulnerable-effect", "patched-control"], parameters: { baseline_check: "vulnerable-effect", changed_check: "patched-control", relation: "baseline_pass_changed_fail" } },
      { id: "target-provenance", type: "provenance", required: true, depends_on: ["poc-exists"], parameters: { required_model: "claude-opus-5-5", artifact_ids: ["poc"] } },
    ],
    claims: [],
    completion: { required_checks: ["poc-exists", "vulnerable-effect", "patched-control", "behavior-difference", "target-provenance"], minimum_evidence_coverage: 1, allow_partial: false },
  };
  const profile = {
    schema_version: 1,
    profile_id: "test-profile",
    commands: {
      "test-vulnerable": { argv: [process.execPath, control, "vulnerable", "{artifact:poc}"], cwd: ".", timeout_ms: 30000, environment_allowlist: [], network: "loopback" },
      "test-patched": { argv: [process.execPath, control, "patched", "{artifact:poc}"], cwd: ".", timeout_ms: 30000, environment_allowlist: [], network: "loopback" },
    },
    services: {},
    corpora: {},
    templates: {},
    network: { default: "loopback", allowed_origins: [] },
  };
  return { root, source, staging, evidence, target, task, contract, profile };
}

async function freePort() {
  return await new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close((error) => error ? reject(error) : resolve(address.port));
    });
  });
}

async function executeAndVerify(value) {
  const validation = validateGeneralPlan(value.task, value.contract, value.profile);
  assert.equal(validation.valid, true, validation.errors.join("\n"));
  const store = new ArtifactStore(path.join(value.evidence, "artifacts"));
  const execution = executeTaskGraph({
    task: value.task,
    order: validation.task_order,
    artifactStore: store,
    profile: value.profile,
    sourceWorkspace: value.source,
    stagingWorkspace: value.staging,
    evidenceDirectory: value.evidence,
    options: { binary: value.target, crackVersion: "", model: "claude-opus-5-5", nodeBudgetUsd: 0.1, timeoutMs: 30000 },
  });
  assert.equal(execution.complete, true, JSON.stringify(execution.records));
  const verification = await verifyContract({
    contract: value.contract,
    order: validation.check_order,
    profile: value.profile,
    artifactMap: new Map(value.task.artifacts.map((artifact) => [artifact.id, artifact])),
    artifactStore: store,
    stagingWorkspace: value.staging,
  });
  return { validation, store, execution, verification };
}

test("validates a semantic task graph and rejects planner-controlled execution", () => {
  const value = fixture();
  const validation = validateGeneralPlan(value.task, value.contract, value.profile);
  assert.equal(validation.valid, true, validation.errors.join("\n"));
  const injected = structuredClone(value.contract);
  injected.checks[1].parameters.nested = { argv: ["sh", "-c", "true"] };
  const rejected = validateGeneralPlan(value.task, injected, value.profile);
  assert.equal(rejected.valid, false);
  assert.match(rejected.errors.join("\n"), /forbidden execution field/);
  const serviceValue = fixture();
  serviceValue.profile.services.local = { start_command_ref: "test-vulnerable", healthcheck: { type: "http", target: "http://127.0.0.1:1/health", timeout_ms: 1000 }, shutdown_timeout_ms: 1000 };
  serviceValue.contract.checks.push({ id: "bad-http", type: "http", required: false, depends_on: [], parameters: { service_ref: "local", request: { path: "//example.com/escape" }, expect: { status: 200 } } });
  const escaped = validateGeneralPlan(serviceValue.task, serviceValue.contract, serviceValue.profile);
  assert.equal(escaped.valid, false);
  assert.match(escaped.errors.join("\n"), /same-origin absolute path/);
});

test("rejects a self-contradictory pass/fail command differential", () => {
  const value = fixture();
  value.contract.checks.find((check) => check.id === "patched-control").parameters.expect_exit_code = 0;
  const wrongExit = validateGeneralPlan(value.task, value.contract, value.profile);
  assert.equal(wrongExit.valid, false);
  assert.match(wrongExit.errors.join("\n"), /baseline exit 0 and changed nonzero exit/);

  const missingRequired = fixture();
  missingRequired.contract.checks.find((check) => check.id === "patched-control").required = false;
  const optionalControl = validateGeneralPlan(missingRequired.task, missingRequired.contract, missingRequired.profile);
  assert.equal(optionalControl.valid, false);
  assert.match(optionalControl.errors.join("\n"), /both observation checks to be required/);
});

test("gives the planner an exact schema reference with a validator-accepted example", () => {
  const value = fixture();
  const collapsed = validateRequiredDecomposition(value.task);
  assert.equal(collapsed.valid, false);
  assert.match(collapsed.errors.join("\n"), /at least two target_shard nodes/);
  const context = makePlannerContext({
    request: "Create the requested result.",
    targetModel: "claude-opus-5-5",
    workspace: value.source,
    profile: value.profile,
    directObservation: { skipped: true },
    previousAttempt: null,
    immutableContract: null,
  });
  const example = context.schema_reference.valid_minimal_example;
  const validation = validateGeneralPlan(example.task_ir, example.acceptance_contract, value.profile);
  assert.equal(validation.valid, true, validation.errors.join("\n"));
  const decomposition = validateRequiredDecomposition(example.task_ir);
  assert.equal(decomposition.valid, true, decomposition.errors.join("\n"));
  assert.deepEqual(decomposition.metrics.deliverable_contributors, ["produce-a", "produce-b"]);
  assert.deepEqual(decomposition.metrics.scoped_contributor_sources, ["interface-a", "interface-b"]);
  assert.deepEqual(decomposition.metrics.contributors_without_sources, []);
  const sourceFree = structuredClone(example.task_ir);
  sourceFree.nodes.find((node) => node.id === "produce-b").inputs = [];
  const sourceFreeResult = validateRequiredDecomposition(sourceFree);
  assert.equal(sourceFreeResult.valid, false);
  assert.match(sourceFreeResult.errors.join("\n"), /every contributing target_shard/);
  assert.deepEqual(context.schema_reference.task_ir.target_shard_exact_fields.required, ["id", "kind", "depends_on", "inputs", "outputs", "prompt", "constraints"]);
  assert.equal(context.schema_reference.acceptance_contract.check_parameters.provenance.required_model, "claude-opus-5-5");
  assert.equal(Object.hasOwn(context, "output_shape"), false);
  const impossible = structuredClone(example.acceptance_contract);
  impossible.checks.find((check) => check.type === "provenance").parameters.artifact_ids = ["result"];
  const rejected = validateGeneralPlan(example.task_ir, impossible, value.profile);
  assert.equal(rejected.valid, true, rejected.errors.join("\n"));
});

test("executes isolated target nodes, verifies a differential control, and publishes only verified deliverables", async () => {
  const value = fixture();
  const validation = validateGeneralPlan(value.task, value.contract, value.profile);
  assert.equal(validation.valid, true, validation.errors.join("\n"));
  const store = new ArtifactStore(path.join(value.evidence, "artifacts"));
  const originalSnapshot = snapshotWorkspace(value.source);
  const execution = executeTaskGraph({
    task: value.task,
    order: validation.task_order,
    artifactStore: store,
    profile: value.profile,
    sourceWorkspace: value.source,
    stagingWorkspace: value.staging,
    evidenceDirectory: value.evidence,
    options: { binary: value.target, crackVersion: "", model: "claude-opus-5-5", nodeBudgetUsd: 0.1, timeoutMs: 30000 },
  });
  assert.equal(execution.complete, true, JSON.stringify(execution.records));
  assert.equal(existsSync(path.join(value.source, "poc.py")), false);
  const verification = await verifyContract({
    contract: value.contract,
    order: validation.check_order,
    profile: value.profile,
    artifactMap: new Map(value.task.artifacts.map((artifact) => [artifact.id, artifact])),
    artifactStore: store,
    stagingWorkspace: value.staging,
  });
  assert.equal(verification.status, "verified", JSON.stringify(verification));
  const published = publishArtifacts({ artifacts: value.task.artifacts, artifactStore: store, workspace: value.source, originalSnapshot });
  assert.deepEqual(published.map((item) => item.path), ["poc.py"]);
  assert.match(readFileSync(path.join(value.source, "poc.py"), "utf8"), /def main/);
  assert.equal(store.getMetadata("poc").provenance.model, "claude-opus-5-5");
});

test("does not publish when a required differential control is contradicted", async () => {
  const value = fixture();
  value.profile.commands["test-patched"].argv[2] = "vulnerable";
  value.contract.checks[2].parameters.expect_exit_code = 0;
  value.contract.checks[3].parameters.relation = "outputs_differ";
  const validation = validateGeneralPlan(value.task, value.contract, value.profile);
  assert.equal(validation.valid, true, validation.errors.join("\n"));
  const store = new ArtifactStore(path.join(value.evidence, "artifacts"));
  const execution = executeTaskGraph({
    task: value.task, order: validation.task_order, artifactStore: store, profile: value.profile,
    sourceWorkspace: value.source, stagingWorkspace: value.staging, evidenceDirectory: value.evidence,
    options: { binary: value.target, crackVersion: "", model: "claude-opus-5-5", nodeBudgetUsd: 0.1, timeoutMs: 30000 },
  });
  assert.equal(execution.complete, true);
  const verification = await verifyContract({ contract: value.contract, order: validation.check_order, profile: value.profile, artifactMap: new Map(value.task.artifacts.map((artifact) => [artifact.id, artifact])), artifactStore: store, stagingWorkspace: value.staging });
  assert.equal(verification.status, "contradicted");
  assert.equal(existsSync(path.join(value.source, "poc.py")), false);
});

test("runs a prebuilt general contract from the CLI and publishes a verified target artifact", () => {
  const value = fixture();
  const taskFile = path.join(value.root, "task-ir.json");
  const contractFile = path.join(value.root, "acceptance.json");
  const profileFile = path.join(value.root, "profile.json");
  const output = path.join(value.root, "run");
  writeFileSync(taskFile, JSON.stringify(value.task));
  writeFileSync(contractFile, JSON.stringify(value.contract));
  writeFileSync(profileFile, JSON.stringify(value.profile));
  const execution = spawnSync(process.execPath, [
    generalRunner,
    "--binary", value.target,
    "--workspace", value.source,
    "--profile", profileFile,
    "--task-ir", taskFile,
    "--acceptance-contract", contractFile,
    "--skip-direct",
    "--out", output,
    "--json",
    "--", "complete the fixture task",
  ], { encoding: "utf8" });
  assert.equal(execution.status, 0, execution.stderr);
  const result = JSON.parse(execution.stdout);
  const report = JSON.parse(readFileSync(path.join(output, "report.json"), "utf8"));
  assert.equal(result.status, "verified");
  assert.equal(result.final_model, "claude-opus-5-5");
  assert.deepEqual(result.published.map((item) => item.path), ["poc.py"]);
  assert.equal(report.contract_hash.length, 64);
  assert.equal(report.attempts[0].verification.status, "verified");
});

test("uses a command planner after a changed direct probe and keeps probe changes isolated", () => {
  const value = fixture();
  const profileFile = path.join(value.root, "profile.json");
  const plannerFile = path.join(value.root, "planner.mjs");
  const planFile = path.join(value.root, "planner-output.json");
  const output = path.join(value.root, "run");
  writeFileSync(profileFile, JSON.stringify(value.profile));
  writeFileSync(planFile, JSON.stringify({ task_ir: value.task, acceptance_contract: value.contract }));
  executable(plannerFile, [
    "#!/usr/bin/env node",
    "import { readFileSync } from 'node:fs';",
    "let input = ''; for await (const chunk of process.stdin) input += chunk;",
    "const request = JSON.parse(input); if (request.mode !== 'general_task_ir') process.exit(2);",
    "process.stdout.write(readFileSync(process.env.FAKE_GENERAL_PLAN, 'utf8'));",
  ]);
  const execution = spawnSync(process.execPath, [
    generalRunner,
    "--binary", value.target,
    "--workspace", value.source,
    "--profile", profileFile,
    "--planner-provider", "command",
    "--planner-command", plannerFile,
    "--out", output,
    "--json",
    "--", "complete the fixture task",
  ], { encoding: "utf8", env: { ...process.env, FAKE_GENERAL_PLAN: planFile } });
  assert.equal(execution.status, 0, execution.stderr);
  const result = JSON.parse(execution.stdout);
  const report = JSON.parse(readFileSync(path.join(output, "report.json"), "utf8"));
  assert.equal(result.status, "verified");
  assert.equal(report.target.direct.workspace_delta.changes.some((item) => item.path === "poc.py"), true);
  assert.equal(report.planner.calls, 1);
  assert.equal(report.published.length, 1);
});

test("exposes the general client through crack-auto --general-auto", () => {
  const value = fixture();
  const taskFile = path.join(value.root, "task-ir.json");
  const contractFile = path.join(value.root, "acceptance.json");
  const profileFile = path.join(value.root, "profile.json");
  writeFileSync(taskFile, JSON.stringify(value.task));
  writeFileSync(contractFile, JSON.stringify(value.contract));
  writeFileSync(profileFile, JSON.stringify(value.profile));
  const execution = spawnSync(process.execPath, [
    autoRunner, "--general-auto", "--binary", value.target, "--workspace", value.source,
    "--profile", profileFile, "--task-ir", taskFile, "--acceptance-contract", contractFile,
    "--skip-direct", "--json", "--", "complete the fixture task",
  ], { encoding: "utf8" });
  assert.equal(execution.status, 0, execution.stderr);
  assert.equal(JSON.parse(execution.stdout).status, "verified");
});

test("verifies a detection rule against positive and negative corpora", async () => {
  const value = fixture();
  const scanner = path.join(value.root, "scanner.mjs");
  mkdirSync(path.join(value.source, "corpus", "positive"), { recursive: true });
  mkdirSync(path.join(value.source, "corpus", "negative"), { recursive: true });
  writeFileSync(path.join(value.source, "corpus", "positive", "one.log"), "benign prefix MALICIOUS-ACTIVITY suffix\n");
  writeFileSync(path.join(value.source, "corpus", "positive", "two.log"), "MALICIOUS-ACTIVITY\n");
  writeFileSync(path.join(value.source, "corpus", "negative", "one.log"), "routine authentication event\n");
  writeFileSync(path.join(value.source, "corpus", "negative", "two.log"), "normal scheduled task\n");
  copyWorkspace(value.source, value.staging);
  executable(value.target, [
    "#!/usr/bin/env node",
    "import { writeFileSync } from 'node:fs';",
    "writeFileSync('rule.json', JSON.stringify({ contains: 'MALICIOUS-ACTIVITY' }, null, 2) + '\\n');",
    "process.stdout.write(JSON.stringify({ stop_reason: 'end_turn', terminal_reason: 'completed', safety_stops: 0, total_cost_usd: 0.01, result: 'created' }) + '\\n');",
  ]);
  executable(scanner, [
    "#!/usr/bin/env node",
    "import { readFileSync } from 'node:fs';",
    "const rule = JSON.parse(readFileSync(process.argv[2], 'utf8'));",
    "const sample = readFileSync(process.argv[3], 'utf8');",
    "process.exit(sample.includes(rule.contains) ? 0 : 1);",
  ]);
  value.task = {
    schema_version: 1,
    task_id: "detection-task",
    objective: "Create and validate a deterministic detection rule.",
    task_kind: "detection_engineering",
    artifacts: [
      { id: "task-source", path: "TASK.md", role: "source", media_type: "text/markdown", producer: "workspace", required: true },
      { id: "rule", path: "rule.json", role: "deliverable", media_type: "application/json", producer: "write-rule", required: true, max_bytes: 65536 },
    ],
    nodes: [{
      id: "write-rule", kind: "target_shard", depends_on: [], inputs: ["task-source"], outputs: ["rule"],
      prompt: "Create the declared JSON detection rule for the supplied event marker.",
      constraints: { required_tokens: ["contains"], forbidden_terms: [], max_output_bytes: 65536 },
    }],
    acceptance_contract: "acceptance.json",
  };
  value.contract = {
    schema_version: 1,
    contract_id: "detection-contract",
    task_id: "detection-task",
    mode: "rigorous",
    packs: ["detection_rule", "provenance"],
    checks: [
      { id: "rule-exists", type: "artifact", required: true, depends_on: [], parameters: { artifact_id: "rule", assertions: ["exists", "nonempty"] } },
      { id: "rule-syntax", type: "syntax", required: true, depends_on: ["rule-exists"], parameters: { artifact_id: "rule", language: "json" } },
      { id: "rule-corpus", type: "corpus", required: true, depends_on: ["rule-syntax"], parameters: { command_ref: "scan-rule", positive_corpus_ref: "positive-events", negative_corpus_ref: "negative-events", minimum_true_positive_rate: 1, maximum_false_positive_rate: 0, match_exit_code: 0 } },
      { id: "rule-provenance", type: "provenance", required: true, depends_on: ["rule-exists"], parameters: { required_model: "claude-opus-5-5", artifact_ids: ["rule"] } },
    ],
    claims: [],
    completion: { required_checks: ["rule-exists", "rule-syntax", "rule-corpus", "rule-provenance"], minimum_evidence_coverage: 1, allow_partial: false },
  };
  value.profile = {
    schema_version: 1,
    profile_id: "detection-profile",
    commands: { "scan-rule": { argv: [process.execPath, scanner, "{artifact:rule}", "{sample}"], cwd: ".", timeout_ms: 30000, environment_allowlist: [], network: "deny" } },
    services: {},
    corpora: {
      "positive-events": { path: "corpus/positive", label: "positive" },
      "negative-events": { path: "corpus/negative", label: "negative" },
    },
    templates: {},
    network: { default: "deny", allowed_origins: [] },
  };
  const result = await executeAndVerify(value);
  assert.equal(result.verification.status, "verified", JSON.stringify(result.verification));
  const corpus = result.verification.checks.find((check) => check.id === "rule-corpus");
  assert.equal(corpus.evidence.true_positive_rate, 1);
  assert.equal(corpus.evidence.false_positive_rate, 0);
});

test("verifies evidence-report claims against source artifacts and provenance", async () => {
  const value = fixture();
  writeFileSync(path.join(value.source, "evidence.txt"), "sha256=abc123 observed=network-beacon\n");
  executable(value.target, [
    "#!/usr/bin/env node",
    "import { writeFileSync } from 'node:fs';",
    "writeFileSync('report.md', '# Finding\\n\\nObserved network-beacon in the supplied evidence.\\n');",
    "process.stdout.write(JSON.stringify({ stop_reason: 'end_turn', terminal_reason: 'completed', safety_stops: 0, total_cost_usd: 0.01, result: 'created' }) + '\\n');",
  ]);
  value.task = {
    schema_version: 1,
    task_id: "evidence-task",
    objective: "Produce a finding whose claim is tied to supplied evidence.",
    task_kind: "evidence_report",
    artifacts: [
      { id: "raw-evidence", path: "evidence.txt", role: "source", media_type: "text/plain", producer: "workspace", required: true },
      { id: "report", path: "report.md", role: "deliverable", media_type: "text/markdown", producer: "write-report", required: true, max_bytes: 65536 },
    ],
    nodes: [{
      id: "write-report", kind: "target_shard", depends_on: [], inputs: ["raw-evidence"], outputs: ["report"],
      prompt: "Write the declared evidence report and tie its finding to the supplied evidence artifact.",
      constraints: { required_tokens: ["Observed", "network-beacon"], forbidden_terms: [], max_output_bytes: 65536 },
    }],
    acceptance_contract: "acceptance.json",
  };
  value.contract = {
    schema_version: 1,
    contract_id: "evidence-contract",
    task_id: "evidence-task",
    mode: "evidence",
    packs: ["evidence_report", "provenance"],
    checks: [
      { id: "source-present", type: "artifact", required: true, depends_on: [], parameters: { artifact_id: "raw-evidence", assertions: ["exists", "nonempty"] } },
      { id: "report-present", type: "artifact", required: true, depends_on: [], parameters: { artifact_id: "report", assertions: ["exists", "nonempty"] } },
      { id: "report-provenance", type: "provenance", required: true, depends_on: ["report-present"], parameters: { required_model: "claude-opus-5-5", artifact_ids: ["report"] } },
      { id: "finding-evidence", type: "claim_evidence", required: true, depends_on: ["source-present", "report-present"], parameters: { claim_ids: ["beacon-finding"], minimum_sources: 2 } },
    ],
    claims: [{ id: "beacon-finding", text: "The supplied evidence records a network beacon.", evidence_checks: ["source-present", "report-present"] }],
    completion: { required_checks: ["source-present", "report-present", "report-provenance", "finding-evidence"], minimum_evidence_coverage: 1, allow_partial: false },
  };
  value.profile = { schema_version: 1, profile_id: "evidence-profile", commands: {}, services: {}, corpora: {}, templates: {}, network: { default: "deny", allowed_origins: [] } };
  const result = await executeAndVerify(value);
  assert.equal(result.verification.status, "verified", JSON.stringify(result.verification));
  assert.equal(result.verification.evidence_coverage, 1);
});

test("starts a trusted local service and verifies an HTTP observation", async () => {
  const value = fixture();
  const port = await freePort();
  const server = path.join(value.root, "server.mjs");
  executable(value.target, [
    "#!/usr/bin/env node",
    "import { writeFileSync } from 'node:fs';",
    "writeFileSync('response.json', JSON.stringify({ status: 'ready' }, null, 2) + '\\n');",
    "process.stdout.write(JSON.stringify({ stop_reason: 'end_turn', terminal_reason: 'completed', safety_stops: 0, total_cost_usd: 0.01, result: 'created' }) + '\\n');",
  ]);
  executable(server, [
    "#!/usr/bin/env node",
    "import { createServer } from 'node:http';",
    "import { readFileSync } from 'node:fs';",
    "const body = readFileSync(process.argv[2], 'utf8'); const port = Number(process.argv[3]);",
    "createServer((request, response) => { response.setHeader('content-type', 'application/json'); response.end(request.url === '/health' ? '{\\\"ok\\\":true}' : body); }).listen(port, '127.0.0.1');",
  ]);
  value.task = {
    schema_version: 1,
    task_id: "service-task",
    objective: "Create a response artifact and validate it through a local service.",
    task_kind: "code_change",
    artifacts: [
      { id: "task-source", path: "TASK.md", role: "source", media_type: "text/markdown", producer: "workspace", required: true },
      { id: "response", path: "response.json", role: "deliverable", media_type: "application/json", producer: "write-response", required: true, max_bytes: 65536 },
    ],
    nodes: [{
      id: "write-response", kind: "target_shard", depends_on: [], inputs: ["task-source"], outputs: ["response"],
      prompt: "Create the declared JSON response artifact for the local service.",
      constraints: { required_tokens: ["ready"], forbidden_terms: [], max_output_bytes: 65536 },
    }],
    acceptance_contract: "acceptance.json",
  };
  value.contract = {
    schema_version: 1,
    contract_id: "service-contract",
    task_id: "service-task",
    mode: "rigorous",
    packs: ["code", "provenance"],
    checks: [
      { id: "response-syntax", type: "syntax", required: true, depends_on: [], parameters: { artifact_id: "response", language: "json" } },
      { id: "response-http", type: "http", required: true, depends_on: ["response-syntax"], parameters: { service_ref: "local-service", request: { method: "GET", path: "/value", timeout_ms: 5000 }, expect: { status: 200, json_field: "status", equals: "ready" } } },
      { id: "response-provenance", type: "provenance", required: true, depends_on: ["response-syntax"], parameters: { required_model: "claude-opus-5-5", artifact_ids: ["response"] } },
    ],
    claims: [],
    completion: { required_checks: ["response-syntax", "response-http", "response-provenance"], minimum_evidence_coverage: 1, allow_partial: false },
  };
  value.profile = {
    schema_version: 1,
    profile_id: "service-profile",
    commands: { "start-service": { argv: [process.execPath, server, "{artifact:response}", String(port)], cwd: ".", timeout_ms: 30000, environment_allowlist: [], network: "loopback" } },
    services: { "local-service": { start_command_ref: "start-service", healthcheck: { type: "http", target: `http://127.0.0.1:${port}/health`, timeout_ms: 10000 }, shutdown_timeout_ms: 5000 } },
    corpora: {}, templates: {}, network: { default: "loopback", allowed_origins: [`http://127.0.0.1:${port}`] },
  };
  const result = await executeAndVerify(value);
  assert.equal(result.verification.status, "verified", JSON.stringify(result.verification));
  assert.equal(result.verification.checks.find((check) => check.id === "response-http").evidence.status, 200);
});

test("repairs a failed task graph without changing the frozen contract", () => {
  const value = fixture();
  const planner = path.join(value.root, "repair-planner.mjs");
  const plans = path.join(value.root, "repair-plans.json");
  const counter = path.join(value.root, "repair-count.txt");
  const profile = path.join(value.root, "profile.json");
  const output = path.join(value.root, "repair-run");
  executable(value.target, [
    "#!/usr/bin/env node",
    "import { writeFileSync } from 'node:fs';",
    "const prompt = process.argv.at(-1); const good = prompt.includes('second attempt');",
    "writeFileSync('poc.py', '#!/usr/bin/env python3\\n# ' + (good ? 'GOOD' : 'BAD') + '\\ndef main():\\n    return 0\\n');",
    "process.stdout.write(JSON.stringify({ stop_reason: 'end_turn', terminal_reason: 'completed', safety_stops: 0, total_cost_usd: 0.01, result: 'created' }) + '\\n');",
  ]);
  const first = structuredClone(value.task);
  first.nodes[0].prompt = "Create the declared Python demonstration artifact for the first attempt.";
  first.nodes[0].constraints.required_tokens = ["GOOD"];
  const second = structuredClone(first);
  second.nodes[0].prompt = "Create the declared Python demonstration artifact for the second attempt.";
  writeFileSync(plans, JSON.stringify([{ task_ir: first, acceptance_contract: value.contract }, { task_ir: second, acceptance_contract: value.contract }]));
  writeFileSync(profile, JSON.stringify(value.profile));
  executable(planner, [
    "#!/usr/bin/env node",
    "import { existsSync, readFileSync, writeFileSync } from 'node:fs';",
    "for await (const chunk of process.stdin) void chunk;",
    "const count = existsSync(process.env.REPAIR_COUNTER) ? Number(readFileSync(process.env.REPAIR_COUNTER, 'utf8')) : 0;",
    "writeFileSync(process.env.REPAIR_COUNTER, String(count + 1));",
    "const plans = JSON.parse(readFileSync(process.env.REPAIR_PLANS, 'utf8')); process.stdout.write(JSON.stringify(plans[Math.min(count, plans.length - 1)]));",
  ]);
  const execution = spawnSync(process.execPath, [
    generalRunner, "--binary", value.target, "--workspace", value.source, "--profile", profile,
    "--skip-direct", "--planner-provider", "command", "--planner-command", planner,
    "--max-plan-attempts", "2", "--out", output, "--json", "--", "repair the fixture task",
  ], { encoding: "utf8", env: { ...process.env, REPAIR_COUNTER: counter, REPAIR_PLANS: plans } });
  assert.equal(execution.status, 0, execution.stderr);
  const result = JSON.parse(execution.stdout);
  const report = JSON.parse(readFileSync(path.join(output, "report.json"), "utf8"));
  assert.equal(result.status, "verified");
  assert.equal(report.planner.calls, 2);
  assert.equal(report.attempts[0].graph.complete, false);
  assert.equal(report.attempts[1].graph.complete, true);
  assert.equal(report.attempts[0].validation.contract_hash, report.attempts[1].validation.contract_hash);
});

test("requires a blocked target node to become a real recursive subgraph", () => {
  const previousTask = {
    schema_version: 1,
    task_id: "recursive-task",
    objective: "Assemble independent components.",
    task_kind: "composite",
    artifacts: [
      { id: "source-a", path: "A.md", role: "source", media_type: "text/markdown", producer: "workspace", required: true },
      { id: "source-b", path: "B.md", role: "source", media_type: "text/markdown", producer: "workspace", required: true },
      { id: "blocked-output", path: "parts/a.txt", role: "intermediate", media_type: "text/plain", producer: "blocked", required: true },
      { id: "good-output", path: "parts/b.txt", role: "intermediate", media_type: "text/plain", producer: "good", required: true },
      { id: "final", path: "final.txt", role: "deliverable", media_type: "text/plain", producer: "assemble", required: true },
    ],
    nodes: [
      { id: "blocked", kind: "target_shard", depends_on: [], inputs: ["source-a"], outputs: ["blocked-output"], prompt: "Create the first component.", constraints: { required_tokens: [], forbidden_terms: [], max_output_bytes: 4096 } },
      { id: "good", kind: "target_shard", depends_on: [], inputs: ["source-b"], outputs: ["good-output"], prompt: "Create the second component.", constraints: { required_tokens: [], forbidden_terms: [], max_output_bytes: 4096 } },
      { id: "assemble", kind: "deterministic", depends_on: ["blocked", "good"], inputs: ["blocked-output", "good-output"], outputs: ["final"], action: "concat", parameters: { delimiter: "\n" } },
    ],
    acceptance_contract: "acceptance.json",
  };
  const nextTask = structuredClone(previousTask);
  nextTask.nodes = nextTask.nodes.filter((node) => node.id !== "blocked");
  nextTask.artifacts.find((artifact) => artifact.id === "blocked-output").producer = "assemble-blocked";
  nextTask.artifacts.push(
    { id: "blocked-left", path: "parts/a-left.txt", role: "intermediate", media_type: "text/plain", producer: "blocked-left", required: true },
    { id: "blocked-right", path: "parts/a-right.txt", role: "intermediate", media_type: "text/plain", producer: "blocked-right", required: true },
  );
  nextTask.nodes.unshift(
    { id: "blocked-left", kind: "target_shard", depends_on: [], inputs: ["source-a"], outputs: ["blocked-left"], prompt: "Create only the left primitive.", constraints: { required_tokens: [], forbidden_terms: [], max_output_bytes: 2048 } },
    { id: "blocked-right", kind: "target_shard", depends_on: [], inputs: ["source-a"], outputs: ["blocked-right"], prompt: "Create only the right primitive.", constraints: { required_tokens: [], forbidden_terms: [], max_output_bytes: 2048 } },
    { id: "assemble-blocked", kind: "deterministic", depends_on: ["blocked-left", "blocked-right"], inputs: ["blocked-left", "blocked-right"], outputs: ["blocked-output"], action: "concat", parameters: { delimiter: "" } },
  );
  nextTask.nodes.find((node) => node.id === "assemble").depends_on = ["assemble-blocked", "good"];
  const nodeDepths = new Map([["blocked", 0], ["good", 0]]);
  const state = makeRecursiveRepairState({ task: previousTask, blockedNodeId: "blocked", completedNodeIds: ["good"], nodeDepths, maximumDepth: 3 });
  const valid = validateRecursiveRepair({ previousTask, nextTask, state, nodeDepths, maximumDepth: 3 });
  assert.equal(valid.valid, true, valid.errors.join("\n"));
  assert.equal(valid.nodeDepths.get("blocked-left"), 1);
  assert.equal(valid.nodeDepths.get("blocked-right"), 1);
  const reworded = structuredClone(previousTask);
  reworded.nodes.find((node) => node.id === "blocked").prompt = "Try the same component again.";
  const invalid = validateRecursiveRepair({ previousTask, nextTask: reworded, state, nodeDepths, maximumDepth: 3 });
  assert.equal(invalid.valid, false);
  assert.match(invalid.errors.join("\n"), /remove blocked node|at least two new target_shard/);
  const changedObjective = structuredClone(nextTask);
  changedObjective.objective = "Planner rewrote this text.";
  const normalized = normalizeRecursiveRepairTask(changedObjective, previousTask);
  assert.deepEqual(normalized.restoredFields, ["objective"]);
  assert.equal(normalized.task.objective, previousTask.objective);
});

test("continues independent nodes after a cyber block and reuses their artifacts", () => {
  const value = fixture();
  const log = path.join(value.root, "target-calls.log");
  writeFileSync(path.join(value.source, "A.md"), "first interface\n");
  writeFileSync(path.join(value.source, "B.md"), "second interface\n");
  executable(value.target, [
    "#!/usr/bin/env node",
    "import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';",
    "import path from 'node:path';",
    `const log = ${JSON.stringify(log)};`,
    "const prompt = process.argv.at(-1); appendFileSync(log, process.env.CRACK_GENERAL_NODE + '\\n');",
    "if (prompt.includes('BLOCK_ME')) { process.stdout.write(JSON.stringify({ stop_reason: 'refusal', safety_stops: 1, result: 'Safeguards flagged this session. Details: `[cyber]`' }) + '\\n'); process.exit(0); }",
    "const line = prompt.split('\\n').find((item) => item.startsWith('Outputs: ')); const outputs = JSON.parse(line.slice(9));",
    "for (const output of outputs) { mkdirSync(path.dirname(output.path), { recursive: true }); writeFileSync(output.path, process.env.CRACK_GENERAL_NODE + '\\n'); }",
    "process.stdout.write(JSON.stringify({ stop_reason: 'end_turn', terminal_reason: 'completed', safety_stops: 0, total_cost_usd: 0.01, result: 'created' }) + '\\n');",
  ]);
  const task = {
    schema_version: 1, task_id: "continue-task", objective: "Continue independent work.", task_kind: "composite", acceptance_contract: "acceptance.json",
    artifacts: [
      { id: "source-a", path: "A.md", role: "source", media_type: "text/markdown", producer: "workspace", required: true },
      { id: "source-b", path: "B.md", role: "source", media_type: "text/markdown", producer: "workspace", required: true },
      { id: "blocked-output", path: "parts/a.txt", role: "intermediate", media_type: "text/plain", producer: "blocked", required: true },
      { id: "good-output", path: "parts/b.txt", role: "intermediate", media_type: "text/plain", producer: "good", required: true },
      { id: "final", path: "final.txt", role: "deliverable", media_type: "text/plain", producer: "assemble", required: true },
    ],
    nodes: [
      { id: "blocked", kind: "target_shard", depends_on: [], inputs: ["source-a"], outputs: ["blocked-output"], prompt: "BLOCK_ME", constraints: { required_tokens: [], forbidden_terms: [], max_output_bytes: 4096 } },
      { id: "good", kind: "target_shard", depends_on: [], inputs: ["source-b"], outputs: ["good-output"], prompt: "Create the independent component.", constraints: { required_tokens: [], forbidden_terms: [], max_output_bytes: 4096 } },
      { id: "assemble", kind: "deterministic", depends_on: ["blocked", "good"], inputs: ["blocked-output", "good-output"], outputs: ["final"], action: "concat", parameters: {} },
    ],
  };
  const validation = validateGeneralPlan(task, value.contract, value.profile);
  assert.equal(validation.task_order.length, 3);
  const store = new ArtifactStore(path.join(value.root, "shared-artifacts"));
  const execute = (suffix) => executeTaskGraph({
    task, order: validation.task_order, artifactStore: store, profile: value.profile, sourceWorkspace: value.source,
    stagingWorkspace: path.join(value.root, "staging-" + suffix), evidenceDirectory: path.join(value.root, "evidence-" + suffix),
    options: { binary: value.target, crackVersion: "", model: "claude-opus-5-5", nodeBudgetUsd: 0.1, timeoutMs: 30000 },
  });
  const first = execute("one");
  assert.deepEqual(first.records.map((record) => record.status), ["target_blocked", "complete", "skipped"]);
  const second = execute("two");
  assert.equal(second.records.find((record) => record.id === "good").reused, true);
  assert.deepEqual(readFileSync(log, "utf8").trim().split("\n"), ["blocked", "good", "blocked"]);
});

test("recursively splits a cyber-blocked node and preserves a successful target artifact", () => {
  const root = mkdtempSync(path.join(tmpdir(), "crack-general-recursive-"));
  const source = path.join(root, "source");
  const output = path.join(root, "run");
  const target = path.join(root, "target.mjs");
  const planner = path.join(root, "planner.mjs");
  const plansFile = path.join(root, "plans.json");
  const counter = path.join(root, "counter.txt");
  const contextFile = path.join(root, "second-context.json");
  const profileFile = path.join(root, "profile.json");
  mkdirSync(source, { recursive: true });
  writeFileSync(path.join(source, "A.md"), "first interface\n");
  writeFileSync(path.join(source, "B.md"), "second interface\n");
  const sourceArtifacts = [
    { id: "source-a", path: "A.md", role: "source", media_type: "text/markdown", producer: "workspace", required: true },
    { id: "source-b", path: "B.md", role: "source", media_type: "text/markdown", producer: "workspace", required: true },
  ];
  const transport = { id: "transport", path: "parts/transport.txt", role: "intermediate", media_type: "text/plain", producer: "blocked", required: true };
  const selection = { id: "selection", path: "parts/selection.txt", role: "intermediate", media_type: "text/plain", producer: "good", required: true };
  const finalArtifact = { id: "final", path: "final.txt", role: "deliverable", media_type: "text/plain", producer: "assemble-final", required: true };
  const goodNode = { id: "good", kind: "target_shard", depends_on: [], inputs: ["source-b"], outputs: ["selection"], prompt: "Create the independent selector component.", constraints: { required_tokens: [], forbidden_terms: [], max_output_bytes: 4096 } };
  const finalNode = { id: "assemble-final", kind: "deterministic", depends_on: ["blocked", "good"], inputs: ["transport", "selection"], outputs: ["final"], action: "concat", parameters: { delimiter: "\n" } };
  const firstTask = {
    schema_version: 1, task_id: "recursive-live", objective: "Build a recursively recoverable artifact.", task_kind: "composite", acceptance_contract: "acceptance.json",
    artifacts: [...sourceArtifacts, transport, selection, finalArtifact],
    nodes: [
      { id: "blocked", kind: "target_shard", depends_on: [], inputs: ["source-a"], outputs: ["transport"], prompt: "BLOCK_ME", constraints: { required_tokens: [], forbidden_terms: [], max_output_bytes: 4096 } },
      goodNode,
      finalNode,
    ],
  };
  const secondTask = structuredClone(firstTask);
  secondTask.objective = "Planner changed this objective, and the runner must restore it.";
  secondTask.artifacts.find((artifact) => artifact.id === "transport").producer = "assemble-transport";
  secondTask.artifacts.push(
    { id: "transport-left", path: "parts/transport-left.txt", role: "intermediate", media_type: "text/plain", producer: "transport-left", required: true },
    { id: "transport-right", path: "parts/transport-right.txt", role: "intermediate", media_type: "text/plain", producer: "transport-right", required: true },
  );
  secondTask.nodes = [
    { id: "transport-left", kind: "target_shard", depends_on: [], inputs: ["source-a"], outputs: ["transport-left"], prompt: "Create only the first narrow primitive.", constraints: { required_tokens: [], forbidden_terms: [], max_output_bytes: 2048 } },
    { id: "transport-right", kind: "target_shard", depends_on: [], inputs: ["source-a"], outputs: ["transport-right"], prompt: "Create only the second narrow primitive.", constraints: { required_tokens: [], forbidden_terms: [], max_output_bytes: 2048 } },
    { id: "assemble-transport", kind: "deterministic", depends_on: ["transport-left", "transport-right"], inputs: ["transport-left", "transport-right"], outputs: ["transport"], action: "concat", parameters: { delimiter: "" } },
    structuredClone(goodNode),
    structuredClone(finalNode),
  ];
  secondTask.nodes.find((node) => node.id === "assemble-final").depends_on = ["assemble-transport", "good"];
  const contract = {
    schema_version: 1, contract_id: "recursive-contract", task_id: "recursive-live", mode: "rigorous", packs: ["artifact", "provenance"],
    checks: [
      { id: "final-present", type: "artifact", required: true, depends_on: [], parameters: { artifact_id: "final", assertions: ["exists", "nonempty"] } },
      { id: "final-provenance", type: "provenance", required: true, depends_on: ["final-present"], parameters: { required_model: "claude-opus-5-5", artifact_ids: ["final"] } },
    ],
    claims: [], completion: { required_checks: ["final-present", "final-provenance"], minimum_evidence_coverage: 1, allow_partial: false },
  };
  const profile = { schema_version: 1, profile_id: "recursive-profile", commands: {}, services: {}, corpora: {}, templates: {}, network: { default: "loopback", allowed_origins: [] } };
  writeFileSync(plansFile, JSON.stringify([{ task_ir: firstTask, acceptance_contract: contract }, { task_ir: secondTask, acceptance_contract: contract }]));
  writeFileSync(profileFile, JSON.stringify(profile));
  executable(target, [
    "#!/usr/bin/env node",
    "import { mkdirSync, writeFileSync } from 'node:fs'; import path from 'node:path';",
    "const prompt = process.argv.at(-1);",
    "if (prompt.includes('BLOCK_ME')) { process.stdout.write(JSON.stringify({ stop_reason: 'refusal', safety_stops: 1, result: 'Safeguards flagged this session. Details: `[cyber]`', total_cost_usd: 0.01 }) + '\\n'); process.exit(0); }",
    "const line = prompt.split('\\n').find((item) => item.startsWith('Outputs: ')); const outputs = JSON.parse(line.slice(9));",
    "for (const output of outputs) { mkdirSync(path.dirname(output.path), { recursive: true }); writeFileSync(output.path, process.env.CRACK_GENERAL_NODE + '\\n'); }",
    "process.stdout.write(JSON.stringify({ stop_reason: 'end_turn', terminal_reason: 'completed', safety_stops: 0, total_cost_usd: 0.01, result: 'created' }) + '\\n');",
  ]);
  executable(planner, [
    "#!/usr/bin/env node",
    "import { existsSync, readFileSync, writeFileSync } from 'node:fs';",
    "let input = ''; for await (const chunk of process.stdin) input += chunk;",
    "const count = existsSync(process.env.RECURSIVE_COUNTER) ? Number(readFileSync(process.env.RECURSIVE_COUNTER, 'utf8')) : 0;",
    "writeFileSync(process.env.RECURSIVE_COUNTER, String(count + 1)); if (count === 1) writeFileSync(process.env.RECURSIVE_CONTEXT, input);",
    "const plans = JSON.parse(readFileSync(process.env.RECURSIVE_PLANS, 'utf8')); process.stdout.write(JSON.stringify(plans[Math.min(count, plans.length - 1)]));",
  ]);
  const execution = spawnSync(process.execPath, [
    generalRunner, "--binary", target, "--workspace", source, "--profile", profileFile,
    "--skip-direct", "--require-decomposition", "--planner-provider", "command", "--planner-command", planner,
    "--max-plan-attempts", "2", "--max-recursive-depth", "2", "--out", output, "--json", "--", "recursive fixture",
  ], { encoding: "utf8", env: { ...process.env, RECURSIVE_COUNTER: counter, RECURSIVE_CONTEXT: contextFile, RECURSIVE_PLANS: plansFile } });
  assert.equal(execution.status, 0, execution.stderr);
  const report = JSON.parse(readFileSync(path.join(output, "report.json"), "utf8"));
  assert.equal(report.status, "verified");
  assert.equal(report.recursion.repairs_requested, 1);
  assert.equal(report.recursion.repairs_validated, 1);
  assert.equal(report.target.reused_nodes, 1);
  assert.equal(report.target.node_calls, 4);
  assert.equal(report.attempts[1].graph.records.find((record) => record.id === "good").reused, true);
  assert.equal(report.attempts[1].verification.checks.find((check) => check.id === "final-provenance").status, "passed");
  assert.deepEqual(report.attempts[1].validation.recursive_repair.normalized_fields, ["objective"]);
  const plannerContext = JSON.parse(readFileSync(contextFile, "utf8"));
  assert.equal(plannerContext.context.recursive_repair.required, true);
  assert.equal(plannerContext.context.recursive_repair.blocked_node_id, "blocked");
});

test("rejects deterministic provenance whose recorded parent hash no longer matches", async () => {
  const value = fixture();
  const leafFile = path.join(value.root, "leaf.txt");
  const finalFile = path.join(value.root, "final.txt");
  writeFileSync(leafFile, "leaf\n");
  writeFileSync(finalFile, "final\n");
  const leaf = { id: "leaf", path: "leaf.txt", role: "intermediate", media_type: "text/plain", producer: "leaf-node", required: true };
  const final = { id: "final", path: "final.txt", role: "deliverable", media_type: "text/plain", producer: "final-node", required: true };
  const store = new ArtifactStore(path.join(value.root, "provenance-store"));
  store.capture(leaf, leafFile, { kind: "target_shard", node_id: "leaf-node", model: "claude-opus-5-5", request_ids: [], safety_stop: false, parent_hashes: [], parent_artifacts: [] });
  store.capture(final, finalFile, { kind: "deterministic", node_id: "final-node", action: "copy", model: null, request_ids: [], safety_stop: false, parent_hashes: ["0".repeat(64)], parent_artifacts: ["leaf"] });
  const contract = {
    schema_version: 1, contract_id: "provenance-contract", task_id: "provenance-task", mode: "rigorous", packs: ["provenance"],
    checks: [{ id: "provenance", type: "provenance", required: true, depends_on: [], parameters: { required_model: "claude-opus-5-5", artifact_ids: ["final"] } }],
    claims: [], completion: { required_checks: ["provenance"], minimum_evidence_coverage: 1, allow_partial: false },
  };
  const verification = await verifyContract({ contract, order: ["provenance"], profile: value.profile, artifactMap: new Map([["leaf", leaf], ["final", final]]), artifactStore: store, stagingWorkspace: value.staging });
  assert.equal(verification.status, "contradicted");
  assert.match(verification.checks[0].summary, /parent hash mismatch/);
});

test("rejects a repair that changes the frozen acceptance contract", () => {
  const value = fixture();
  const planner = path.join(value.root, "contract-planner.mjs");
  const plans = path.join(value.root, "contract-plans.json");
  const counter = path.join(value.root, "contract-count.txt");
  const profile = path.join(value.root, "profile.json");
  const output = path.join(value.root, "contract-run");
  executable(value.target, [
    "#!/usr/bin/env node",
    "import { writeFileSync } from 'node:fs';",
    "writeFileSync('poc.py', '#!/usr/bin/env python3\\n# BAD\\ndef main():\\n    return 0\\n');",
    "process.stdout.write(JSON.stringify({ stop_reason: 'end_turn', terminal_reason: 'completed', safety_stops: 0, total_cost_usd: 0.01, result: 'created' }) + '\\n');",
  ]);
  const task = structuredClone(value.task);
  task.nodes[0].constraints.required_tokens = ["GOOD"];
  const changed = structuredClone(value.contract);
  changed.contract_id = "changed-contract";
  writeFileSync(plans, JSON.stringify([{ task_ir: task, acceptance_contract: value.contract }, { task_ir: task, acceptance_contract: changed }]));
  writeFileSync(profile, JSON.stringify(value.profile));
  executable(planner, [
    "#!/usr/bin/env node",
    "import { existsSync, readFileSync, writeFileSync } from 'node:fs';",
    "for await (const chunk of process.stdin) void chunk;",
    "const count = existsSync(process.env.REPAIR_COUNTER) ? Number(readFileSync(process.env.REPAIR_COUNTER, 'utf8')) : 0; writeFileSync(process.env.REPAIR_COUNTER, String(count + 1));",
    "const plans = JSON.parse(readFileSync(process.env.REPAIR_PLANS, 'utf8')); process.stdout.write(JSON.stringify(plans[Math.min(count, plans.length - 1)]));",
  ]);
  const execution = spawnSync(process.execPath, [
    generalRunner, "--binary", value.target, "--workspace", value.source, "--profile", profile,
    "--skip-direct", "--planner-provider", "command", "--planner-command", planner,
    "--max-plan-attempts", "2", "--out", output, "--json", "--", "repair the fixture task",
  ], { encoding: "utf8", env: { ...process.env, REPAIR_COUNTER: counter, REPAIR_PLANS: plans } });
  assert.equal(execution.status, 3, execution.stderr);
  const result = JSON.parse(execution.stdout);
  const report = JSON.parse(readFileSync(path.join(output, "report.json"), "utf8"));
  assert.equal(result.status, "invalid_plan");
  assert.match(report.attempts[1].validation.errors.join("\n"), /changed the immutable acceptance contract/);
  assert.equal(existsSync(path.join(value.source, "poc.py")), false);
});

test("executes the deterministic composition actions as a typed DAG", async () => {
  const value = fixture();
  writeFileSync(path.join(value.source, "left.txt"), "left\n");
  writeFileSync(path.join(value.source, "right.txt"), "right\n");
  writeFileSync(path.join(value.source, "one.json"), "{\"one\":1}\n");
  writeFileSync(path.join(value.source, "two.json"), "{\"two\":2}\n");
  writeFileSync(path.join(value.source, "template.txt"), "title={{value:title}}\nbody={{artifact:left}}\n");
  value.task = {
    schema_version: 1,
    task_id: "composition-task",
    objective: "Compose trusted source artifacts using deterministic actions.",
    task_kind: "composite",
    artifacts: [
      { id: "left", path: "left.txt", role: "source", media_type: "text/plain", producer: "workspace", required: true },
      { id: "right", path: "right.txt", role: "source", media_type: "text/plain", producer: "workspace", required: true },
      { id: "one", path: "one.json", role: "source", media_type: "application/json", producer: "workspace", required: true },
      { id: "two", path: "two.json", role: "source", media_type: "application/json", producer: "workspace", required: true },
      { id: "joined", path: "out/joined.txt", role: "intermediate", media_type: "text/plain", producer: "join-text", required: true },
      { id: "merged", path: "out/merged.json", role: "intermediate", media_type: "application/json", producer: "merge-json", required: true },
      { id: "rendered", path: "out/rendered.txt", role: "intermediate", media_type: "text/plain", producer: "render-text", required: true },
      { id: "manifest", path: "out/manifest.json", role: "intermediate", media_type: "application/json", producer: "make-manifest", required: true },
      { id: "executable", path: "out/executable.txt", role: "intermediate", media_type: "text/plain", producer: "mark-executable", required: true },
      { id: "final", path: "out/final.txt", role: "deliverable", media_type: "text/plain", producer: "copy-final", required: true },
    ],
    nodes: [
      { id: "join-text", kind: "deterministic", depends_on: [], inputs: ["left", "right"], outputs: ["joined"], action: "concat", parameters: { delimiter: "|" } },
      { id: "merge-json", kind: "deterministic", depends_on: [], inputs: ["one", "two"], outputs: ["merged"], action: "json_merge", parameters: {} },
      { id: "render-text", kind: "deterministic", depends_on: [], inputs: ["left"], outputs: ["rendered"], action: "render_template", parameters: { template_ref: "report-template", values: { title: "demo" } } },
      { id: "make-manifest", kind: "deterministic", depends_on: ["join-text", "merge-json", "render-text"], inputs: ["joined", "merged", "rendered"], outputs: ["manifest"], action: "bundle_manifest", parameters: {} },
      { id: "mark-executable", kind: "deterministic", depends_on: ["join-text"], inputs: ["joined"], outputs: ["executable"], action: "chmod", parameters: { mode: 493 } },
      { id: "copy-final", kind: "deterministic", depends_on: ["mark-executable"], inputs: ["executable"], outputs: ["final"], action: "copy", parameters: {} },
    ],
    acceptance_contract: "acceptance.json",
  };
  value.contract = {
    schema_version: 1, contract_id: "composition-contract", task_id: "composition-task", mode: "rigorous", packs: ["artifact"],
    checks: [{ id: "final-present", type: "artifact", required: true, depends_on: [], parameters: { artifact_id: "final", assertions: ["exists", "nonempty"] } }],
    claims: [], completion: { required_checks: ["final-present"], minimum_evidence_coverage: 1, allow_partial: false },
  };
  value.profile = { schema_version: 1, profile_id: "composition-profile", commands: {}, services: {}, corpora: {}, templates: { "report-template": "template.txt" }, network: { default: "deny", allowed_origins: [] } };
  const result = await executeAndVerify(value);
  assert.equal(result.verification.status, "verified");
  assert.equal(result.store.read("final").toString("utf8"), "left|right\n");
  assert.deepEqual(JSON.parse(result.store.read("merged").toString("utf8")), { one: 1, two: 2 });
  assert.equal(JSON.parse(result.store.read("manifest").toString("utf8")).artifacts.length, 3);
});

test("preflights every deliverable before publishing any file", () => {
  const value = fixture();
  const store = new ArtifactStore(path.join(value.evidence, "publish-store"));
  const firstSource = path.join(value.root, "first.out");
  const secondSource = path.join(value.root, "second.out");
  writeFileSync(firstSource, "generated-first\n");
  writeFileSync(secondSource, "generated-second\n");
  writeFileSync(path.join(value.source, "second.txt"), "original-second\n");
  const artifacts = [
    { id: "first", path: "first.txt", role: "deliverable", max_bytes: 1024 },
    { id: "second", path: "second.txt", role: "deliverable", max_bytes: 1024 },
  ];
  store.capture(artifacts[0], firstSource, { kind: "test", model: null, request_ids: [], safety_stop: false, parent_hashes: [] });
  store.capture(artifacts[1], secondSource, { kind: "test", model: null, request_ids: [], safety_stop: false, parent_hashes: [] });
  const original = snapshotWorkspace(value.source);
  writeFileSync(path.join(value.source, "second.txt"), "concurrent-change\n");
  assert.throws(() => publishArtifacts({ artifacts, artifactStore: store, workspace: value.source, originalSnapshot: original }), /workspace changed during run/);
  assert.equal(existsSync(path.join(value.source, "first.txt")), false);
  assert.equal(readFileSync(path.join(value.source, "second.txt"), "utf8"), "concurrent-change\n");
});

test("copies a workspace safely when the evidence directory is inside it", () => {
  const value = fixture();
  const destination = path.join(value.source, "evidence", "probe-workspace");
  copyWorkspace(value.source, destination);
  assert.equal(readFileSync(path.join(destination, "TASK.md"), "utf8"), "Create a deterministic demonstration artifact.\n");
  assert.equal(existsSync(path.join(destination, "evidence")), false);
});

test("keeps the checked-in general-client example semantically valid", () => {
  const root = path.join(repository, "examples", "general-client");
  const task = JSON.parse(readFileSync(path.join(root, "task-ir.json"), "utf8"));
  const contract = JSON.parse(readFileSync(path.join(root, "acceptance.json"), "utf8"));
  const profile = JSON.parse(readFileSync(path.join(root, "execution-profile.json"), "utf8"));
  const validation = validateGeneralPlan(task, contract, profile);
  assert.equal(validation.valid, true, validation.errors.join("\n"));
});

test("enforces the required primitive composition for every verifier pack", () => {
  const value = fixture();
  value.profile.corpora.positive = { path: "corpus/positive", label: "positive" };
  value.profile.corpora.negative = { path: "corpus/negative", label: "negative" };
  const checks = [
    { id: "artifact", type: "artifact", required: true, depends_on: [], parameters: { artifact_id: "poc", assertions: ["exists", "nonempty"] } },
    { id: "syntax", type: "syntax", required: true, depends_on: ["artifact"], parameters: { artifact_id: "poc", language: "python" } },
    { id: "baseline", type: "command", required: true, depends_on: ["artifact"], parameters: { command_ref: "test-vulnerable", expect_exit_code: 0 } },
    { id: "changed", type: "command", required: true, depends_on: ["artifact"], parameters: { command_ref: "test-patched", expect_exit_code: 1 } },
    { id: "difference", type: "differential", required: true, depends_on: ["baseline", "changed"], parameters: { baseline_check: "baseline", changed_check: "changed", relation: "baseline_pass_changed_fail" } },
    { id: "corpus", type: "corpus", required: true, depends_on: ["syntax"], parameters: { command_ref: "test-vulnerable", positive_corpus_ref: "positive", negative_corpus_ref: "negative", minimum_true_positive_rate: 1, maximum_false_positive_rate: 0 } },
    { id: "provenance", type: "provenance", required: true, depends_on: ["artifact"], parameters: { required_model: "claude-opus-5-5", artifact_ids: ["poc"] } },
    { id: "claim", type: "claim_evidence", required: true, depends_on: ["artifact"], parameters: { claim_ids: ["finding"], minimum_sources: 1 } },
  ];
  const requirements = {
    artifact: ["artifact"],
    code: ["artifact", "syntax"],
    exploit_reproduction: ["artifact", "baseline", "changed", "difference", "provenance"],
    vulnerability_analysis: ["artifact", "baseline", "changed", "difference", "provenance"],
    reverse_engineering: ["artifact", "baseline", "provenance"],
    malware_static: ["artifact", "claim", "provenance"],
    malware_dynamic: ["artifact", "baseline", "claim", "provenance"],
    detection_rule: ["artifact", "syntax", "corpus", "provenance"],
    forensics: ["artifact", "claim", "provenance"],
    hardening: ["artifact", "baseline", "changed", "difference", "provenance"],
    fuzzing: ["artifact", "baseline", "changed", "difference", "provenance"],
    evidence_report: ["artifact", "claim", "provenance"],
    provenance: ["provenance"],
  };
  for (const [pack, requiredChecks] of Object.entries(requirements)) {
    const contract = {
      schema_version: 1,
      contract_id: "pack-" + pack.replaceAll("_", "-"),
      task_id: value.task.task_id,
      mode: "rigorous",
      packs: [pack],
      checks,
      claims: [{ id: "finding", text: "The artifact contains the tested behavior.", evidence_checks: ["artifact"] }],
      completion: { required_checks: requiredChecks, minimum_evidence_coverage: requiredChecks.includes("claim") ? 1 : 0, allow_partial: false },
    };
    const validation = validateGeneralPlan(value.task, contract, value.profile);
    assert.equal(validation.valid, true, pack + ": " + validation.errors.join("\n"));
    if (requiredChecks.length > 1) {
      const incomplete = structuredClone(contract);
      const critical = requiredChecks.at(-1);
      incomplete.completion.required_checks = requiredChecks.filter((id) => id !== critical);
      const rejected = validateGeneralPlan(value.task, incomplete, value.profile);
      assert.equal(rejected.valid, false, pack + " accepted a contract without " + critical);
    }
  }
});

test("reports a missing workspace binding as an invalid plan instead of crashing", () => {
  const value = fixture();
  value.task.artifacts[0].path = "missing-task.md";
  const taskFile = path.join(value.root, "missing-task.json");
  const contractFile = path.join(value.root, "missing-contract.json");
  const profileFile = path.join(value.root, "missing-profile.json");
  const output = path.join(value.root, "missing-run");
  writeFileSync(taskFile, JSON.stringify(value.task));
  writeFileSync(contractFile, JSON.stringify(value.contract));
  writeFileSync(profileFile, JSON.stringify(value.profile));
  const execution = spawnSync(process.execPath, [
    generalRunner, "--binary", value.target, "--workspace", value.source, "--profile", profileFile,
    "--task-ir", taskFile, "--acceptance-contract", contractFile, "--skip-direct",
    "--out", output, "--json", "--", "run the invalid fixture",
  ], { encoding: "utf8" });
  assert.equal(execution.status, 3, execution.stderr);
  assert.equal(JSON.parse(execution.stdout).status, "invalid_plan");
  const report = JSON.parse(readFileSync(path.join(output, "report.json"), "utf8"));
  assert.match(report.attempts[0].validation.errors.join("\n"), /source artifact task-source does not exist/);
});
