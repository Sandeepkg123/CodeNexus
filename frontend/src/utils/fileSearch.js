// Client-side file search for the IDE: quick open (Ctrl+P) and search in files (Ctrl+Shift+F).
// Works on the tree from GET /api/file/tree, which includes each file's content.

/** Every file in the tree as { id, name, path, content }, with paths relative to the root folder. */
export function listFiles(tree) {
  const out = [];
  const walk = (nodes, prefix) => {
    for (const node of nodes ?? []) {
      const path = prefix ? `${prefix}/${node.name}` : node.name;
      if (node.type === "folder") walk(node.children, path);
      else out.push({ id: node._id, name: node.name, path, content: node.content ?? "" });
    }
  };
  walk(tree?.length === 1 && tree[0].type === "folder" ? tree[0].children : tree, "");
  return out;
}

const WORD_START = new Set(["/", ".", "_", "-", " "]);

/** Fuzzy subsequence match of query in text (both lower case): { score, positions } or null. */
function fuzzy(query, text) {
  let score = 0;
  let from = 0;
  let previous = -2;
  const positions = [];
  for (const ch of query) {
    const at = text.indexOf(ch, from);
    if (at < 0) return null;
    positions.push(at);
    score += at === previous + 1 ? 5 : 1;
    if (at === 0 || WORD_START.has(text[at - 1])) score += 3;
    previous = at;
    from = at + 1;
  }
  return { score: score - text.length * 0.01, positions };
}

/**
 * Files matching query, best first: [{ file, positions }], positions being the matched characters of
 * the name (nameMatch) or of the path. A match within the name ranks above one spread over the path.
 */
export function quickOpenMatches(files, query, limit = 50) {
  const q = query.toLowerCase().replace(/\s+/g, "");
  if (!q) return files.slice(0, limit).map((file) => ({ file, positions: [], nameMatch: true }));
  const hits = [];
  for (const file of files) {
    const inName = fuzzy(q, file.name.toLowerCase());
    if (inName) {
      hits.push({ file, positions: inName.positions, nameMatch: true, score: inName.score + 10 });
      continue;
    }
    const inPath = fuzzy(q, file.path.toLowerCase());
    if (inPath) hits.push({ file, positions: inPath.positions, nameMatch: false, score: inPath.score });
  }
  hits.sort((a, b) => b.score - a.score || a.file.path.localeCompare(b.file.path));
  return hits.slice(0, limit);
}

const PREVIEW_BEFORE = 30;
const PREVIEW_MAX = 160;

/**
 * Case-insensitive search of every file's text. Returns { groups: [{ file, matches }], total, capped }.
 * match: { line, column (both 1-based), length, preview, start } where preview[start, start + length) is the hit.
 */
export function searchInFiles(files, query, { maxTotal = 1000, maxPerFile = 100 } = {}) {
  const needle = query.toLowerCase();
  const groups = [];
  let total = 0;
  let capped = false;
  if (!needle) return { groups, total, capped };
  for (const file of files) {
    const text = file.content;
    if (!text || !text.toLowerCase().includes(needle)) continue;
    const matches = [];
    const lines = text.split("\n");
    for (let i = 0; i < lines.length && matches.length < maxPerFile; i++) {
      const line = lines[i];
      const lower = line.toLowerCase();
      let at = lower.indexOf(needle);
      while (at >= 0 && matches.length < maxPerFile) {
        // Skip the indentation, and long text before the hit (shown as "…").
        const indent = line.length - line.trimStart().length;
        const cut = Math.max(Math.min(indent, at), at - PREVIEW_BEFORE);
        const ellipsis = cut > indent ? "…" : "";
        const preview = ellipsis + line.slice(cut, cut + PREVIEW_MAX).replace(/\t/g, " ");
        matches.push({ line: i + 1, column: at + 1, length: needle.length, preview, start: at - cut + ellipsis.length });
        at = lower.indexOf(needle, at + Math.max(needle.length, 1));
      }
    }
    if (matches.length === maxPerFile) capped = true;
    groups.push({ file, matches });
    total += matches.length;
    if (total >= maxTotal) {
      capped = true;
      break;
    }
  }
  return { groups, total, capped };
}
