// Build the nested tree from a flat list of lean File documents.

function compareNodes(a, b) {
  if (a.type !== b.type) return a.type === "folder" ? -1 : 1; // folders first
  return a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true });
}

function sortTree(nodes) {
  nodes.sort(compareNodes);
  for (const node of nodes) if (node.children.length) sortTree(node.children);
  return nodes;
}

/** Returns the root nodes (normally [rootFolder]), each with a nested children array. */
export function buildTree(files) {
  const byId = new Map();
  for (const file of files) byId.set(String(file._id), { ...file, children: [] });

  const roots = [];
  for (const node of byId.values()) {
    const parent = node.parentId ? byId.get(String(node.parentId)) : null;
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  return sortTree(roots);
}

/** Ids of a node and all its live descendants, found breadth-first by parentId. */
export async function collectSubtreeIds(File, { rootId, owner, projectId }) {
  const ids = [rootId];
  let frontier = [rootId];
  while (frontier.length) {
    const children = await File.find(
      { parentId: { $in: frontier }, owner, projectId, isDeleted: false },
      { _id: 1 }
    ).lean();
    frontier = children.map((c) => c._id);
    ids.push(...frontier);
  }
  return ids;
}
