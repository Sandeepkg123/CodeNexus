// The agent's seven file tools. projectId and userId are captured in a closure,
// so the model can only ever touch the current user's current project.
//
// Tools return JSON strings and never throw: a { success: false, error }
// result lets the model read the problem and recover. Write tools include an
// `operation` field, which the controller turns into SSE events.
//
// Fields a model may send as null are .nullable(): Groq checks tool arguments
// against the JSON schema itself and rejects a call that doesn't match. For
// the same reason limits (edit count, path rules, line numbers) are checked in
// code, where a mistake comes back as a readable error instead of a failed
// generation.
import { tool } from "@langchain/core/tools";
import { z } from "zod";
import * as files from "../utils/fetchFileApi.js";

/** get_file returns at most this many characters per call; bigger files are read in pages. */
export const MAX_READ_CHARS = 40_000;
const MAX_EDITS = 20;
const MAX_PATH_SEGMENTS = 32;

const ok = (payload) => JSON.stringify({ success: true, ...payload });
const fail = (error, extra = {}) => JSON.stringify({ success: false, error, ...extra });

/** Tree without file contents, to keep the model's context small. */
function compactTree(nodes = []) {
  return nodes.map((n) => ({
    id: String(n._id),
    parentId: n.parentId ? String(n.parentId) : null,
    name: n.name,
    type: n.type,
    ...(n.type === "file" ? { language: n.language, extension: n.extension } : {}),
    ...(n.type === "folder" ? { children: compactTree(n.children) } : {}),
  }));
}

/** File summary for tool results and SSE events (no content: the model already knows what it wrote). */
function summary(f) {
  return {
    id: String(f._id),
    parentId: f.parentId ? String(f.parentId) : null,
    name: f.name,
    type: f.type,
    ...(f.type === "file" ? { language: f.language, extension: f.extension, size: f.size } : {}),
  };
}

const guard = (fn) => async (input) => {
  try {
    return await fn(input);
  } catch (err) {
    return fail(err.message || "Tool failed", err.code ? { code: err.code } : {});
  }
};

const given = (value) => value !== undefined && value !== null;

/** A file by id, or null when it doesn't exist or isn't the user's. */
async function loadFile(id, userId) {
  return files.getFile({ id, userId }).catch((err) => {
    if (err.status === 404) return null;
    throw err;
  });
}

/** An error result when the node isn't a readable file, otherwise null. */
function notAFile(node) {
  if (!node) return fail("File not found");
  if (node.type === "folder") {
    return fail("The provided ID belongs to a folder, not a file", {
      instruction: "Do not call get_file or edit_file for folders. Use the folder ID as parentId.",
    });
  }
  return null;
}

// ---------------------------------------------------------------- get_file

/** Lines startLine..endLine (1-based, inclusive), cut to whole lines that fit in MAX_READ_CHARS. */
function readPage(content, startLine, endLine) {
  const lines = content.split("\n");
  const totalLines = lines.length;
  const first = given(startLine) ? Math.max(1, Math.floor(Number(startLine)) || 1) : 1;
  if (first > totalLines) {
    return { error: `startLine ${first} is past the end of the file (${totalLines} lines)` };
  }
  const last = given(endLine) ? Math.min(totalLines, Math.floor(Number(endLine)) || totalLines) : totalLines;
  if (last < first) return { error: "endLine must not be before startLine" };

  const parts = [];
  let used = 0;
  let end = first - 1;
  for (let n = first; n <= last; n++) {
    const cost = lines[n - 1].length + (parts.length ? 1 : 0);
    if (used + cost > MAX_READ_CHARS) break;
    parts.push(lines[n - 1]);
    used += cost;
    end = n;
  }
  // One line alone is longer than the cap (minified code): show its start.
  const lineCut = parts.length === 0;
  if (lineCut) {
    parts.push(lines[first - 1].slice(0, MAX_READ_CHARS));
    end = first;
  }

  const page = {
    content: parts.join("\n"),
    totalLines,
    startLine: first,
    endLine: end,
    truncated: lineCut || first > 1 || end < totalLines,
  };
  let note = null;
  if (lineCut) {
    note =
      `Line ${first} is longer than ${MAX_READ_CHARS} characters; only its start is shown. ` +
      "Change it with edit_file using a short find text that is unique in the file.";
  } else if (end < totalLines) {
    note = `Showing lines ${first}-${end} of ${totalLines}. Call get_file with startLine ${end + 1} to read on.`;
  }
  return { page, note };
}

// --------------------------------------------------------------- edit_file

/** How many times `find` occurs in `text` (overlapping matches count, so "exactly once" is strict). */
function countMatches(text, find) {
  let count = 0;
  for (let at = text.indexOf(find); at !== -1; at = text.indexOf(find, at + 1)) count++;
  return count;
}

const preview = (s) => JSON.stringify(s.length > 80 ? `${s.slice(0, 80)}…` : s);

/**
 * Apply the edits in order, each to the result of the previous one. Returns
 * { text } or { error }; on an error nothing is applied. Splicing by index
 * (not String.replace) keeps `$&`, `$1`… in the replacement literal.
 */
function applyEdits(original, edits) {
  const crlf = original.includes("\r\n");
  let text = original;
  for (const [i, edit] of edits.entries()) {
    const label = edits.length > 1 ? `edit ${i + 1}: ` : "";
    let find = edit?.find;
    let replace = given(edit?.replace) ? edit.replace : "";
    if (typeof find !== "string" || find.length === 0) return { error: `${label}find must be non-empty text` };
    if (typeof replace !== "string") return { error: `${label}replace must be text` };

    let count = countMatches(text, find);
    // The model writes "\n"; a file saved with Windows line endings has "\r\n".
    if (count === 0 && crlf && find.includes("\n") && !find.includes("\r")) {
      const crlfFind = find.replace(/\n/g, "\r\n");
      const crlfCount = countMatches(text, crlfFind);
      if (crlfCount > 0) {
        find = crlfFind;
        replace = replace.replace(/\r?\n/g, "\r\n");
        count = crlfCount;
      }
    }
    if (count === 0) return { error: `${label}find text not found: ${preview(find)}` };
    if (count > 1) return { error: `${label}find text matches ${count} places; include more surrounding lines` };

    const at = text.indexOf(find);
    text = text.slice(0, at) + replace + text.slice(at + find.length);
  }
  return { text };
}

// ------------------------------------------------------- create_file paths

/** "src/components/App.jsx" -> ["src", "components", "App.jsx"], or { error }. */
function parsePath(raw) {
  let p = typeof raw === "string" ? raw.trim() : "";
  if (!p) return { error: "path is empty" };
  if (p.includes("\\")) return { error: "path must use / between folders, not \\" };
  if (p.startsWith("/") || /^[a-zA-Z]:/.test(p)) {
    return { error: "path must be relative to the project root, e.g. src/App.jsx (no leading / or drive)" };
  }
  if (p.startsWith("./")) p = p.slice(2);
  const segments = p.split("/").map((s) => s.trim());
  if (segments.some((s) => s === "")) return { error: "path has an empty part (// or a trailing /)" };
  if (segments.some((s) => s === "..")) return { error: "path cannot contain .." };
  if (segments.some((s) => s === ".")) return { error: "path cannot contain ." };
  if (segments.length > MAX_PATH_SEGMENTS) return { error: `path is deeper than ${MAX_PATH_SEGMENTS} levels` };
  return { segments };
}

function findNode(nodes = [], id) {
  for (const node of nodes) {
    if (String(node._id) === id) return node;
    const hit = findNode(node.children, id);
    if (hit) return hit;
  }
  return null;
}

class PathError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

export function fileTools({ projectId, userId }) {
  // create_file path lookups run one at a time. ToolNode runs a step's calls
  // together, and three parallel "src/…" files would otherwise all try to
  // create src.
  let folderQueue = Promise.resolve();
  const oneAtATime = (fn) => {
    const run = folderQueue.then(fn, fn);
    folderQueue = run.catch(() => {});
    return run;
  };

  /**
   * Find or create each folder of `segments`, starting at the project root (or
   * at parentId). Returns { folder, created } where folder is a tree node with
   * children. Folders created before a failure stay; they are in err.created.
   */
  async function ensureFolders(segments, parentId) {
    const created = [];
    try {
      let tree = await files.getTree({ projectId, userId });
      const root = tree.find((n) => !n.parentId && n.type === "folder");
      let current = given(parentId) ? findNode(tree, String(parentId)) : root;
      if (!current || current.type !== "folder") {
        throw given(parentId)
          ? new PathError("parentId must be a folder in this project", "INVALID_PARENT")
          : new PathError("The project has no root folder");
      }
      // get_tree shows the root folder by name; a path that starts with it means the root itself.
      if (!given(parentId) && segments.length > 0 && segments[0] === root.name) {
        if (!(root.children || []).some((c) => c.name === segments[0])) segments = segments.slice(1);
      }

      for (const segment of segments) {
        let child = (current.children || []).find((c) => c.name === segment);
        if (!child) {
          try {
            const folder = await files.createFolder({ projectId, parentId: String(current._id), name: segment, userId });
            created.push(summary(folder));
            child = { ...folder, children: [] };
          } catch (err) {
            if (err.status !== 409) throw err;
            // Created meanwhile (the user, or another request): read the tree again and use it.
            tree = await files.getTree({ projectId, userId });
            child = (findNode(tree, String(current._id))?.children || []).find((c) => c.name === segment);
            if (!child) throw err;
          }
        }
        if (child.type !== "folder") throw new PathError(`"${segment}" in the path is a file, not a folder`, "INVALID_PATH");
        current = child;
      }
      return { folder: current, created };
    } catch (err) {
      err.created = created;
      throw err;
    }
  }

  const getTree = tool(
    guard(async () => {
      const tree = await files.getTree({ projectId, userId });
      return ok({ tree: compactTree(tree) });
    }),
    {
      name: "get_tree",
      description:
        "Get the project's folder and file structure (names, types and ids, without file contents). " +
        "Call it once when you don't know the structure; don't call it repeatedly. " +
        "Use a folder's id as parentId when creating files or folders inside it.",
      schema: z.object({}),
    }
  );

  const getFile = tool(
    guard(async ({ fileId, startLine, endLine }) => {
      const file = await loadFile(fileId, userId);
      const problem = notAFile(file);
      if (problem) return problem;

      const content = file.content || "";
      if (!given(startLine) && !given(endLine) && content.length <= MAX_READ_CHARS) {
        return ok({ file: { ...summary(file), content } });
      }
      const { page, note, error } = readPage(content, startLine, endLine);
      if (error) return fail(error);
      return ok({ file: { ...summary(file), ...page }, ...(note ? { note } : {}) });
    }),
    {
      name: "get_file",
      description:
        `Read a file's content by its id. Only for files, never folders. Files over ${MAX_READ_CHARS} characters ` +
        "come back in pages (truncated: true, with totalLines, startLine and endLine): " +
        "call again with startLine/endLine to read another part.",
      schema: z.object({
        fileId: z.string().describe("The file's id from get_tree"),
        startLine: z.number().nullable().optional().describe("First line to read (1-based). Only for paging big files."),
        endLine: z.number().nullable().optional().describe("Last line to read (inclusive). Only for paging big files."),
      }),
    }
  );

  const editFile = tool(
    guard(async ({ fileId, edits }) => {
      if (!Array.isArray(edits) || edits.length === 0) return fail("edits must list at least one { find, replace }");
      if (edits.length > MAX_EDITS) {
        return fail(`At most ${MAX_EDITS} edits per call; split the change into several edit_file calls`);
      }
      const file = await loadFile(fileId, userId);
      const problem = notAFile(file);
      if (problem) return problem;

      const original = file.content || "";
      const { text, error } = applyEdits(original, edits);
      if (error) {
        return fail(`${error}. No edits were applied.`, {
          instruction: "Copy find text exactly from the current file (get_file), including whitespace, then send all edits again.",
        });
      }
      if (text === original) {
        return ok({ file: summary(file), edits: edits.length, message: "No change: the file already has this content" });
      }

      let updated;
      try {
        updated = await files.updateFile({ id: fileId, content: text, baseUpdatedAt: file.updatedAt, userId });
      } catch (err) {
        // Only content is sent, so a 409 means the file changed after we read it.
        if (err.status === 409) return fail("The file changed while editing; read it again", { code: "FILE_CHANGED" });
        throw err;
      }
      return ok({ operation: "file_updated", file: summary(updated), edits: edits.length });
    }),
    {
      name: "edit_file",
      description:
        "Change part of an existing file by replacing exact text. Best for small or local changes. " +
        `Each edit's find must appear exactly once in the file (add surrounding lines to make it unique); ` +
        `edits apply in order, 1 to ${MAX_EDITS} per call, and if any edit fails none is applied. ` +
        "Read the file with get_file first and copy find text exactly, including indentation.",
      schema: z.object({
        fileId: z.string().describe("The file's id"),
        edits: z
          .array(
            z.object({
              find: z.string().describe("Exact text to replace, copied from the file; must occur exactly once"),
              replace: z.string().nullable().describe("The new text (an empty string deletes the find text)"),
            })
          )
          .describe(`1 to ${MAX_EDITS} edits, applied in order`),
      }),
    }
  );

  const createFolder = tool(
    guard(async ({ name, parentId }) => {
      const folder = await files.createFolder({ projectId, parentId: parentId || null, name, userId });
      return ok({ operation: "folder_created", folder: summary(folder) });
    }),
    {
      name: "create_folder",
      description:
        "Create a folder. parentId is the id of the folder to create it in; null means the project root. " +
        "Returns the new folder's id for creating files inside it.",
      schema: z.object({
        name: z.string().describe("Folder name, e.g. src (no slashes)"),
        parentId: z.string().nullable().describe("Parent folder id, or null for the project root"),
      }),
    }
  );

  const createFile = tool(
    guard(async ({ name, path, parentId, content, language }) => {
      const lang = language || "plaintext";
      const fileName = typeof name === "string" ? name.trim() : "";

      if (!given(path) || (typeof path === "string" && !path.trim())) {
        if (!fileName) return fail("name or path is required");
        const file = await files.createFile({ projectId, parentId: parentId || null, name: fileName, content, language: lang, userId });
        return ok({ operation: "file_created", file: summary(file) });
      }

      const parsed = parsePath(path);
      if (parsed.error) return fail(parsed.error, { code: "INVALID_PATH" });
      // path ends with the file name. A different name as well is ambiguous, so ask instead of guessing.
      const leaf = parsed.segments.at(-1);
      const folders = parsed.segments.slice(0, -1);
      if (fileName && fileName !== leaf) {
        return fail(
          `name (${JSON.stringify(fileName)}) and the last part of path (${JSON.stringify(leaf)}) differ. ` +
            "path must be the full file path including the file name, e.g. src/components/App.jsx; leave name out.",
          { code: "INVALID_PATH" }
        );
      }

      let folder;
      let created = [];
      try {
        ({ folder, created } = await oneAtATime(() => ensureFolders(folders, parentId)));
      } catch (err) {
        return fail(err.message || "Could not create the folders", {
          ...(err.code ? { code: err.code } : {}),
          ...(err.created?.length ? { createdFolders: err.created } : {}),
        });
      }

      try {
        const file = await files.createFile({ projectId, parentId: String(folder._id), name: leaf, content, language: lang, userId });
        return ok({ operation: "file_created", file: summary(file), createdFolders: created });
      } catch (err) {
        const existing = err.status === 409 ? (folder.children || []).find((c) => c.name === leaf) : null;
        return fail(err.message || "Could not create the file", {
          ...(err.code ? { code: err.code } : {}),
          ...(existing ? { existingId: String(existing._id) } : {}),
          ...(created.length ? { createdFolders: created } : {}),
        });
      }
    }),
    {
      name: "create_file",
      description:
        "Create a file with its complete content. Either give name plus parentId (the folder id, null for the project root), " +
        "or give path (e.g. src/components/App.jsx) and any missing folders are created for you. " +
        "Create every file the project needs (for React + Vite: package.json, vite.config.js, index.html, " +
        "src/main.jsx, src/App.jsx, src/index.css). Never use terminal commands to create files.",
      schema: z.object({
        name: z
          .string()
          .nullable()
          .optional()
          .describe("File name with extension, e.g. index.html (no slashes). Not needed when path is given"),
        path: z
          .string()
          .nullable()
          .optional()
          .describe(
            "File path relative to the project root (or to parentId), including the file name, e.g. src/components/App.jsx. " +
              "Don't start it with / or the root folder's name"
          ),
        parentId: z
          .string()
          .nullable()
          .describe("Id of the folder to create the file (or path) in, or null for the project root"),
        content: z.string().describe("The complete file content"),
        language: z.string().nullable().optional().describe("Monaco language id, e.g. html, css, javascript"),
      }),
    }
  );

  const updateFile = tool(
    guard(async ({ fileId, name, content }) => {
      const file = await files.updateFile({ id: fileId, name: name || undefined, content, userId });
      return ok({ operation: "file_updated", file: summary(file) });
    }),
    {
      name: "update_file",
      description:
        "Replace a file's whole content (and optionally rename it). Use it for full rewrites; for small or local " +
        "changes use edit_file. Read the file with get_file first, then send the COMPLETE new content, never a partial snippet.",
      schema: z.object({
        fileId: z.string().describe("The file's id"),
        name: z.string().nullable().optional().describe("New name, only if renaming"),
        content: z.string().describe("The complete new file content"),
      }),
    }
  );

  const deleteFile = tool(
    guard(async ({ fileId }) => {
      const file = await files.getFile({ id: fileId, userId });
      await files.deleteFile({ id: fileId, userId });
      return ok({ operation: "file_deleted", file: { id: String(file._id), name: file.name, type: file.type } });
    }),
    {
      name: "delete_file",
      description: "Delete a file, or a folder with everything inside it, by id. Only delete when asked or clearly needed.",
      schema: z.object({ fileId: z.string().describe("The file or folder id") }),
    }
  );

  return [getTree, getFile, createFolder, createFile, editFile, updateFile, deleteFile];
}
