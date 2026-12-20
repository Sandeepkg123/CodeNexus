// Build a self-contained HTML document for the iframe preview: index.html
// with its local stylesheets and scripts inlined.

/** Flatten the tree into a Map of "dir/file.ext" -> content (root folder children at the top level). */
export function flattenFiles(tree, overrides = {}) {
  const files = new Map();
  const walk = (nodes, prefix) => {
    for (const node of nodes ?? []) {
      const path = prefix ? `${prefix}/${node.name}` : node.name;
      if (node.type === "folder") walk(node.children, path);
      else files.set(path, overrides[node._id] ?? node.content ?? "");
    }
  };
  const nodes = tree?.length === 1 && tree[0].type === "folder" ? tree[0].children : tree;
  walk(nodes, "");
  return files;
}

/** True for projects that need a dev server (React + Vite), which the iframe can't run. */
export function isBundledProject(files) {
  const pkg = files.get("package.json");
  if (pkg && /"(vite|react-scripts|next)"/.test(pkg)) return true;
  return [...files.keys()].some((p) => /^src\/main\.(jsx|tsx)$/.test(p));
}

function resolve(baseDir, ref) {
  const clean = ref.split(/[?#]/)[0];
  const parts = (clean.startsWith("/") ? clean.slice(1) : baseDir ? `${baseDir}/${clean}` : clean).split("/");
  const out = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return out.join("/");
}

const isExternal = (ref) => /^(https?:)?\/\//i.test(ref) || /^data:/i.test(ref);
const attr = (tag, name) => tag.match(new RegExp(`\\b${name}\\s*=\\s*["']([^"']+)["']`, "i"))?.[1];

// The iframe is sandboxed without allow-same-origin, so touching localStorage
// or sessionStorage throws a SecurityError. Swap in in-memory versions so apps
// like a todo list still run. Data lasts until the preview reloads.
const STORAGE_SHIM = `<script>(function () {
  function memoryStorage() {
    var data = Object.create(null);
    return {
      getItem: function (k) { k = String(k); return k in data ? data[k] : null; },
      setItem: function (k, v) { data[String(k)] = String(v); },
      removeItem: function (k) { delete data[String(k)]; },
      clear: function () { data = Object.create(null); },
      key: function (i) { var keys = Object.keys(data); return i < keys.length ? keys[i] : null; },
      get length() { return Object.keys(data).length; }
    };
  }
  ["localStorage", "sessionStorage"].forEach(function (name) {
    try { window[name].getItem("__probe__"); }
    catch (e) { try { Object.defineProperty(window, name, { value: memoryStorage(), configurable: true }); } catch (e2) {} }
  });
})();</script>`;

function injectFirst(html, snippet) {
  if (/<head(\s[^>]*)?>/i.test(html)) return html.replace(/<head(\s[^>]*)?>/i, (tag) => `${tag}\n${snippet}`);
  if (/<html(\s[^>]*)?>/i.test(html)) return html.replace(/<html(\s[^>]*)?>/i, (tag) => `${tag}\n${snippet}`);
  return snippet + html;
}

/** Returns { html } or { error } describing why there is nothing to preview. */
export function buildPreview(tree, overrides) {
  const files = flattenFiles(tree, overrides);
  const indexPath = files.has("index.html")
    ? "index.html"
    : [...files.keys()].find((p) => p.endsWith("/index.html") || p === "index.html");
  if (!indexPath) return { error: "no-index", files };

  const baseDir = indexPath.includes("/") ? indexPath.slice(0, indexPath.lastIndexOf("/")) : "";
  let html = files.get(indexPath);

  // <link rel="stylesheet" href="style.css"> -> <style>…</style>
  html = html.replace(/<link\b[^>]*>/gi, (tag) => {
    const href = attr(tag, "href");
    if (!/rel\s*=\s*["']?stylesheet/i.test(tag) || !href || isExternal(href)) return tag;
    const css = files.get(resolve(baseDir, href));
    return css === undefined ? tag : `<style data-file="${href}">\n${css}\n</style>`;
  });

  // <script src="script.js"></script> -> <script>…</script>
  html = html.replace(/<script\b([^>]*)\bsrc\s*=\s*["']([^"']+)["']([^>]*)>\s*<\/script>/gi, (tag, before, src, after) => {
    if (isExternal(src)) return tag;
    const js = files.get(resolve(baseDir, src));
    if (js === undefined) return tag;
    return `<script${before}${after} data-file="${src}">\n${js.replace(/<\/script/gi, "<\\/script")}\n</script>`;
  });

  return { html: injectFirst(html, STORAGE_SHIM), files };
}
