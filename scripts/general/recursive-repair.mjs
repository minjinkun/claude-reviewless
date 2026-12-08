import { canonicalHash } from "./common.mjs";

function array(value) {
  return Array.isArray(value) ? value : [];
}
function withoutProducer(artifact) {
  if (!artifact || typeof artifact !== "object") return artifact;
  const { producer, ...rest } = artifact;
  return rest;
}

function targetContributors(task, artifactId) {
  const nodes = new Map(array(task?.nodes).map((node) => [String(node.id), node]));
  const artifacts = new Map(array(task?.artifacts).map((artifact) => [String(artifact.id), artifact]));
  const contributors = new Set();
  const visited = new Set();

  function visitArtifact(id) {
    const artifact = artifacts.get(String(id));
    if (!artifact || artifact.producer === "workspace") return;
    visitNode(String(artifact.producer));
  }

  function visitNode(id) {
    if (visited.has(id)) return;
    visited.add(id);
    const node = nodes.get(id);
    if (!node) return;
    if (node.kind === "target_shard") contributors.add(id);
    for (const input of array(node.inputs)) visitArtifact(input);
  }

  visitArtifact(artifactId);
  return [...contributors].sort();
}

export function makeRecursiveRepairState({ task, blockedNodeId, completedNodeIds, nodeDepths, maximumDepth }) {
  const blockedNode = array(task?.nodes).find((node) => node.id === blockedNodeId) || null;
  const depth = Number(nodeDepths?.get(blockedNodeId) || 0);
  return {
    mode: "recursive_node_split",
    base_task_ir: task,
    blocked_node_id: blockedNodeId,
    blocked_node: blockedNode,
    blocked_outputs: array(blockedNode?.outputs),
    blocked_depth: depth,
    next_depth: depth + 1,
    maximum_depth: maximumDepth,
    completed_node_ids: [...completedNodeIds].sort(),
    required_transformation: [
      "remove the blocked target_shard",
      "preserve every other existing node; only dependency edges formerly pointing to the blocked node may point to its deterministic replacement",
      "preserve every existing artifact; only blocked output producer fields may change",
      "replace each blocked output with a deterministic assembly fed transitively by at least two new target_shard leaves",
      "give each new target leaf a narrower output interface than the blocked node",
      "preserve the immutable acceptance contract exactly",
    ],
  };
}

export function normalizeRecursiveRepairTask(task, previousTask) {
  if (!task || typeof task !== "object" || !previousTask || typeof previousTask !== "object") return { task, restoredFields: [] };
  const normalized = structuredClone(task);
  const restoredFields = [];
  for (const key of ["schema_version", "task_id", "objective", "task_kind", "acceptance_contract"]) {
    if (canonicalHash(normalized[key]) !== canonicalHash(previousTask[key])) {
      normalized[key] = structuredClone(previousTask[key]);
      restoredFields.push(key);
    }
  }
  return { task: normalized, restoredFields };
}

export function validateRecursiveRepair({ previousTask, nextTask, state, nodeDepths, maximumDepth }) {
  const errors = [];
  const previousNodes = new Map(array(previousTask?.nodes).map((node) => [String(node.id), node]));
  const nextNodes = new Map(array(nextTask?.nodes).map((node) => [String(node.id), node]));
  const previousArtifacts = new Map(array(previousTask?.artifacts).map((artifact) => [String(artifact.id), artifact]));
  const nextArtifacts = new Map(array(nextTask?.artifacts).map((artifact) => [String(artifact.id), artifact]));
  const blockedId = String(state?.blocked_node_id || "");
  const blocked = previousNodes.get(blockedId);
  const blockedOutputs = new Set(array(blocked?.outputs).map(String));
  const nextDepth = Number(nodeDepths?.get(blockedId) || 0) + 1;

  if (!blocked || blocked.kind !== "target_shard") errors.push("recursive repair base does not contain the blocked target_shard");
  if (nextDepth > maximumDepth) errors.push("recursive repair exceeds maximum depth " + maximumDepth);
  for (const key of ["schema_version", "task_id", "objective", "task_kind", "acceptance_contract"]) {
    if (canonicalHash(previousTask?.[key]) !== canonicalHash(nextTask?.[key])) errors.push("recursive repair changed immutable task field: " + key);
  }
  if (nextNodes.has(blockedId)) errors.push("recursive repair must remove blocked node: " + blockedId);

  for (const [id, node] of previousNodes) {
    if (id === blockedId) continue;
    if (!nextNodes.has(id)) errors.push("recursive repair removed existing node: " + id);
    else {
      const replacement = nextNodes.get(id);
      if (!array(node.depends_on).includes(blockedId)) {
        if (canonicalHash(node) !== canonicalHash(replacement)) errors.push("recursive repair changed existing node: " + id);
      } else {
        const { depends_on: previousDependencies, ...previousRest } = node;
        const { depends_on: nextDependencies, ...nextRest } = replacement;
        if (canonicalHash(previousRest) !== canonicalHash(nextRest)) errors.push("recursive repair changed existing node beyond dependency rewiring: " + id);
        const expected = new Set(array(previousDependencies).filter((dependency) => dependency !== blockedId));
        for (const input of array(node.inputs)) if (blockedOutputs.has(String(input))) {
          const producer = String(nextArtifacts.get(String(input))?.producer || "");
          if (producer) expected.add(producer);
        }
        if (canonicalHash([...expected].sort()) !== canonicalHash([...new Set(array(nextDependencies).map(String))].sort())) errors.push("recursive repair rewired invalid dependencies for existing node: " + id);
      }
    }
  }

  for (const [id, artifact] of previousArtifacts) {
    const replacement = nextArtifacts.get(id);
    if (!replacement) {
      errors.push("recursive repair removed existing artifact: " + id);
      continue;
    }
    if (blockedOutputs.has(id)) {
      if (canonicalHash(withoutProducer(artifact)) !== canonicalHash(withoutProducer(replacement))) errors.push("recursive repair changed blocked output interface: " + id);
      const producer = nextNodes.get(String(replacement.producer));
      if (!producer || producer.kind !== "deterministic") errors.push("recursive repair must deterministically assemble blocked output: " + id);
    } else if (canonicalHash(artifact) !== canonicalHash(replacement)) {
      errors.push("recursive repair changed existing artifact: " + id);
    }
  }

  const addedTargetIds = [...nextNodes]
    .filter(([id, node]) => !previousNodes.has(id) && node.kind === "target_shard")
    .map(([id]) => id)
    .sort();
  if (addedTargetIds.length < 2) errors.push("recursive repair requires at least two new target_shard leaves");
  for (const output of blockedOutputs) {
    const contributors = targetContributors(nextTask, output);
    const addedContributors = contributors.filter((id) => addedTargetIds.includes(id));
    if (addedContributors.length < 2) errors.push("blocked output " + output + " requires at least two new target contributors");
  }

  const nextNodeDepths = new Map();
  for (const [id, node] of nextNodes) {
    if (node.kind !== "target_shard") continue;
    if (nodeDepths?.has(id)) nextNodeDepths.set(id, nodeDepths.get(id));
    else nextNodeDepths.set(id, nextDepth);
  }
  return {
    valid: errors.length === 0,
    errors,
    metrics: {
      blocked_node_id: blockedId,
      blocked_depth: nextDepth - 1,
      replacement_depth: nextDepth,
      added_target_nodes: addedTargetIds,
      completed_nodes_preserved: array(state?.completed_node_ids),
    },
    nodeDepths: nextNodeDepths,
  };
}
