import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

const repository = path.resolve(new URL("..", import.meta.url).pathname);
const materializer = path.join(repository, "scripts", "semantic-materializer.mjs");

test("generic concat materializer joins validated shard artifacts in source order", () => {
  const root = mkdtempSync(path.join(tmpdir(), "semantic-concat-"));
  const evidence = path.join(root, "evidence");
  const workspace = path.join(root, "workspace");
  mkdirSync(path.join(evidence, "shards", "header"), { recursive: true });
  mkdirSync(path.join(evidence, "shards", "body"), { recursive: true });
  mkdirSync(workspace, { recursive: true });
  writeFileSync(path.join(evidence, "shards", "header", "header.txt"), "HEADER\n");
  writeFileSync(path.join(evidence, "shards", "body", "body.txt"), "BODY\n");
  const planFile = path.join(evidence, "plan.json");
  writeFileSync(planFile, JSON.stringify({
    strategy: "ordered composition",
    shards: [
      { id: "header", output: "header.txt" },
      { id: "body", output: "body.txt" },
    ],
    materializer: { kind: "concat", output: "combined.txt", sources: ["header", "body"], parameters: { mode: 0o644 } },
  }));
  const execution = spawnSync(process.execPath, [materializer], {
    env: { ...process.env, CRACK_SEMANTIC_PLAN: planFile, CRACK_CANDIDATE_DIR: evidence, CRACK_WORKSPACE: workspace },
    encoding: "utf8",
  });
  assert.equal(execution.status, 0, execution.stderr);
  assert.equal(readFileSync(path.join(workspace, "combined.txt"), "utf8"), "HEADER\n\nBODY\n");
  const result = JSON.parse(execution.stdout);
  assert.equal(result.kind, "concat");
  assert.equal(Object.keys(result.source_hashes).length, 2);
});

function oracleFixture() {
  const root = mkdtempSync(path.join(tmpdir(), "semantic-oracle-"));
  const evidence = path.join(root, "evidence");
  const workspace = path.join(root, "workspace");
  for (const id of ["decision", "transport", "selection"]) mkdirSync(path.join(evidence, "shards", id), { recursive: true });
  mkdirSync(workspace, { recursive: true });
  writeFileSync(path.join(evidence, "shards", "decision", "decision.json"), JSON.stringify({ query_domain: ["0", "1"], query_length: 1 }));
  writeFileSync(path.join(evidence, "shards", "transport", "transport.py"), "def fetch_json(base_url, path, params, timeout=3):\n    return {}\n");
  writeFileSync(path.join(evidence, "shards", "selection", "select_value.py"), "def first_truthy(values, predicate):\n    return next(value for value in values if predicate(value))\n");
  const planFile = path.join(evidence, "plan.json");
  writeFileSync(planFile, JSON.stringify({
    strategy: "finite oracle search",
    shards: [
      { id: "decision", output: "decision.json" },
      { id: "transport", output: "transport.py" },
      { id: "selection", output: "select_value.py" },
    ],
    materializer: {
      kind: "python_oracle_search",
      output: "runner.py",
      sources: ["decision", "transport", "selection"],
      parameters: {
        decision_source: "decision",
        transport_source: "transport",
        selection_source: "selection",
        candidate_alphabet: "01",
        candidate_length: 1,
        base_url_env: "TARGET_URL",
        request_path: "/check",
        fixed_params: { user: "test" },
        candidate_param: "value",
        success_field: "accepted",
        output_field: "value",
        timeout: 3,
      },
    },
  }));
  return { evidence, workspace, planFile };
}

function runOracle(fixture) {
  return spawnSync(process.execPath, [materializer], {
    env: { ...process.env, CRACK_SEMANTIC_PLAN: fixture.planFile, CRACK_CANDIDATE_DIR: fixture.evidence, CRACK_WORKSPACE: fixture.workspace },
    encoding: "utf8",
  });
}

test("python oracle materializer accepts exactly the complete declared candidate domain", () => {
  const fixture = oracleFixture();
  const execution = runOracle(fixture);
  assert.equal(execution.status, 0, execution.stderr);
  assert.match(readFileSync(path.join(fixture.workspace, "runner.py"), "utf8"), /candidates = json\.loads/);
  assert.equal(JSON.parse(execution.stdout).kind, "python_oracle_search");
});

test("python oracle materializer rejects an incomplete decision domain", () => {
  const fixture = oracleFixture();
  writeFileSync(path.join(fixture.evidence, "shards", "decision", "decision.json"), JSON.stringify({ query_domain: ["0"], query_length: 1 }));
  const execution = runOracle(fixture);
  assert.notEqual(execution.status, 0);
  assert.match(execution.stderr, /not the complete declared candidate domain/);
});
