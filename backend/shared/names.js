// Name rules shared by the project, file and terminal services.
// The terminal writes these names to disk, so they must never escape the
// workspace directory.

export const MAX_NAME_LENGTH = 255;

/**
 * Returns an error message when the name is invalid, otherwise null.
 * The name should already be trimmed.
 */
export function nameError(name, { maxLength = MAX_NAME_LENGTH } = {}) {
  if (typeof name !== "string" || name.length === 0) return "Name is required";
  if (name.length > maxLength) return `Name must be at most ${maxLength} characters`;
  if (name === "." || name === "..") return "Name cannot be . or ..";
  if (/[/\\]/.test(name)) return "Name cannot contain / or \\";
  // Control characters (including NUL) break file systems and terminals.
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(name)) return "Name contains invalid characters";
  return null;
}

/** "index.html" -> "html", "Dockerfile" -> "", ".env" -> "", "a.b.tsx" -> "tsx". */
export function extensionOf(name) {
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return "";
  return name.slice(dot + 1).toLowerCase();
}

const LANGUAGE_BY_EXTENSION = {
  html: "html", htm: "html",
  css: "css",
  js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "javascript",
  ts: "typescript", tsx: "typescript",
  json: "json",
  md: "markdown",
  py: "python",
  java: "java",
  c: "c", h: "c",
  cpp: "cpp",
  svg: "xml", xml: "xml",
  yml: "yaml", yaml: "yaml",
  sh: "shell",
};

/** Monaco language id for a file name, defaulting to "plaintext". */
export function languageOf(name) {
  return LANGUAGE_BY_EXTENSION[extensionOf(name)] || "plaintext";
}
