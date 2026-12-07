import crypto from "node:crypto";

const copy = (value) => structuredClone(value);
const fileValue = (file) => (file ? `${file.checksum}:${file.size}` : null);
const pluginValue = (plugin) =>
  plugin
    ? JSON.stringify([
        plugin.name,
        plugin.version,
        plugin.manufacturer,
        plugin.type,
      ])
    : null;

export function headCommit(repo, branchName = repo.activeBranch) {
  return repo.commits.find(
    (c) =>
      c.id === repo.branches.find((b) => b.name === branchName)?.latestCommitId,
  );
}

export function hasPendingChanges(repo) {
  const head = headCommit(repo);
  const files = head?.projectState || [];
  const plugins = head?.pluginState ?? repo.pluginBaseline;
  return (
    files.length !== repo.stagedFiles.length ||
    repo.stagedFiles.some(
      (file) =>
        fileValue(file) !==
        fileValue(files.find((saved) => saved.location === file.location)),
    ) ||
    (plugins !== undefined &&
      (plugins.length !== repo.plugins.length ||
        repo.plugins.some(
          (plugin) =>
            pluginValue(plugin) !==
            pluginValue(plugins.find((saved) => saved.id === plugin.id)),
        )))
  );
}

function ancestors(repo, commit) {
  const distances = new Map();
  const queue = commit ? [[commit.id, 0]] : [];
  for (let index = 0; index < queue.length; index++) {
    const [id, distance] = queue[index];
    if (!id || distances.has(id)) continue;
    distances.set(id, distance);
    const item = repo.commits.find((c) => c.id === id);
    if (item)
      queue.push(
        [item.previousCommitId, distance + 1],
        [item.secondParentCommitId, distance + 1],
      );
  }
  return distances;
}

function mergeItems(base, source, destination, key, value, kind) {
  const maps = [base, source, destination].map(
    (items) => new Map(items.map((item) => [key(item), item])),
  );
  const result = [],
    conflicts = [],
    incoming = [],
    removed = [];
  for (const name of new Set(maps.flatMap((map) => [...map.keys()]))) {
    const [before, from, to] = maps.map((map) => map.get(name));
    const sourceChanged = value(from) !== value(before);
    const destinationChanged = value(to) !== value(before);
    const conflict =
      sourceChanged && destinationChanged && value(from) !== value(to);
    // Unchanged source items must not overwrite edits made only in destination.
    const chosen = sourceChanged ? from : to;
    if (conflict) {
      const summary = (item) =>
        !item
          ? "deleted"
          : kind === "plugin"
            ? `${item.name} ${item.version || "(no version)"} — ${item.manufacturer || "unknown manufacturer"}`
            : `${item.name} (${item.size} bytes, checksum ${item.checksum})`;
      conflicts.push({
        kind,
        path: kind === "plugin" ? from?.name || to?.name || name : name,
        sourceDeleted: !from,
        destinationDeleted: !to,
        sourceSummary: summary(from),
        destinationSummary: summary(to),
      });
    }
    if (chosen) result.push(copy(chosen));
    if (value(chosen) !== value(to)) {
      if (chosen) incoming.push(copy(chosen));
      else removed.push(name);
    }
  }
  return { result, conflicts, incoming, removed };
}

export function previewMerge(repo, sourceBranchName, destinationBranchName) {
  const source = headCommit(repo, sourceBranchName),
    destination = headCommit(repo, destinationBranchName);
  const sourceAncestors = ancestors(repo, source),
    destinationAncestors = ancestors(repo, destination);
  const baseId = [...sourceAncestors.keys()]
    .filter((id) => destinationAncestors.has(id))
    .sort(
      (a, b) =>
        sourceAncestors.get(a) +
        destinationAncestors.get(a) -
        sourceAncestors.get(b) -
        destinationAncestors.get(b),
    )[0];
  const base = repo.commits.find((c) => c.id === baseId);
  const files = mergeItems(
    base?.projectState || [],
    source?.projectState || [],
    destination?.projectState || [],
    (file) => file.location,
    fileValue,
    "file",
  );
  // A legacy commit has no known historical plugin state. Retain destination
  // information rather than inventing a snapshot for that older commit.
  const plugins =
    source?.pluginState && destination?.pluginState
      ? mergeItems(
          base?.pluginState || [],
          source.pluginState,
          destination.pluginState,
          (plugin) => plugin.id,
          pluginValue,
          "plugin",
        )
      : {
          result: copy(destination?.pluginState || repo.plugins),
          conflicts: [],
          incoming: [],
          removed: [],
        };
  const previewToken = crypto
    .createHash("sha256")
    .update(
      JSON.stringify({
        revision: repo.revision || 0,
        sourceBranchName,
        destinationBranchName,
        source: source?.id,
        destination: destination?.id,
        files: files.result,
        plugins: plugins.result,
      }),
    )
    .digest("hex");
  return {
    pluginHistoryAvailable: source?.pluginState !== undefined && destination?.pluginState !== undefined,
    previewToken,
    baseCommitId: baseId || null,
    sourceCommitId: source?.id,
    destinationCommitId: destination?.id,
    incomingChanges: files.incoming,
    removedFiles: files.removed,
    pluginChanges: plugins.incoming,
    removedPlugins: plugins.removed,
    conflicts: [...files.conflicts, ...plugins.conflicts],
    projectState: files.result,
    pluginState: plugins.result,
  };
}
