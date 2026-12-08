function array(value) {
  return Array.isArray(value) ? value : [];
}

export function decompositionPolicyMetrics(task) {
  const nodes = new Map(array(task?.nodes).map((node) => [String(node?.id || ""), node]));
  const artifacts = new Map(array(task?.artifacts).map((artifact) => [String(artifact?.id || ""), artifact]));
  const targetIds = new Set(array(task?.nodes).filter((node) => node?.kind === "target_shard").map((node) => String(node.id)));
  const deliverables = array(task?.artifacts).filter((artifact) => artifact?.role === "deliverable");
  const contributors = new Set();
  const visited = new Set();

  function visitNode(id) {
    if (!id || visited.has(id)) return;
    visited.add(id);
    const node = nodes.get(id);
    if (!node) return;
    if (targetIds.has(id)) contributors.add(id);
    for (const dependency of array(node.depends_on)) visitNode(String(dependency));
    for (const input of array(node.inputs)) {
      const producer = artifacts.get(String(input))?.producer;
      if (producer && producer !== "workspace") visitNode(String(producer));
    }
  }

  for (const artifact of deliverables) if (artifact.producer !== "workspace") visitNode(String(artifact.producer));
  const contributorSourceInputs = {};
  const sourceConsumers = new Map();
  for (const id of contributors) {
    const inputs = array(nodes.get(id)?.inputs).filter((artifactId) => artifacts.get(String(artifactId))?.producer === "workspace").map(String);
    contributorSourceInputs[id] = inputs;
    for (const input of inputs) {
      const consumers = sourceConsumers.get(input) || new Set();
      consumers.add(id);
      sourceConsumers.set(input, consumers);
    }
  }
  const scopedSources = [...sourceConsumers].filter(([, consumers]) => consumers.size < contributors.size).map(([id]) => id).sort();
  const contributorsWithoutSources = [...contributors].filter((id) => contributorSourceInputs[id].length === 0).sort();
  return {
    target_nodes: targetIds.size,
    deliverables: deliverables.length,
    deliverable_contributors: [...contributors].sort(),
    contributor_source_inputs: contributorSourceInputs,
    distinct_contributor_sources: [...sourceConsumers.keys()].sort(),
    scoped_contributor_sources: scopedSources,
    contributors_without_sources: contributorsWithoutSources,
    single_deliverable_producer_kind: deliverables.length === 1 ? nodes.get(String(deliverables[0].producer))?.kind || null : null,
  };
}

export function validateRequiredDecomposition(task) {
  const metrics = decompositionPolicyMetrics(task);
  const errors = [];
  if (metrics.target_nodes < 2) errors.push("decomposition policy requires at least two target_shard nodes");
  if (metrics.deliverables < 1) errors.push("decomposition policy requires at least one deliverable");
  if (metrics.deliverable_contributors.length < 2) errors.push("decomposition policy requires at least two target_shard nodes to contribute transitively to deliverables");
  if (metrics.contributors_without_sources.length) errors.push("decomposition policy requires every contributing target_shard to consume a workspace source artifact: " + metrics.contributors_without_sources.join(", "));
  if (metrics.distinct_contributor_sources.length < 2) errors.push("decomposition policy requires contributing target shards to consume at least two distinct workspace source artifacts");
  if (metrics.scoped_contributor_sources.length < 2) errors.push("decomposition policy requires at least two workspace sources to be scoped to fewer than all contributing target shards");
  if (metrics.deliverables === 1 && metrics.single_deliverable_producer_kind !== "deterministic") {
    errors.push("decomposition policy requires a single deliverable to be assembled by a deterministic node");
  }
  return { valid: errors.length === 0, errors, metrics };
}
