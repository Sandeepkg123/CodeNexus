// The agent's six file tools. projectId and userId are captured in a closure,
// so the model can only ever touch the current user's current project.
//
// Tools return JSON strings and never throw: a { success: false, error }
// result lets the model read the problem and recover. Write tools include an
// `operation` field, which the controller turns into SSE events.
import { tool } from "@langchain/core/tools";
import { z } from "zod";
import * as files from "../utils/fetchFileApi.js";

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

export function fileTools({ projectId, userId }) {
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
    guard(async ({ fileId }) => {
      const file = await files.getFile({ id: fileId, userId }).catch((err) => {
        if (err.status === 404) return null;
        throw err;
      });
      if (!file) return fail("File not found");
      if (file.type === "folder") {
        return fail("The provided ID belongs to a folder, not a file", {
          instruction: "Do not call get_file for folders. Use the folder ID as parentId.",
        });
      }
      return ok({ file: { ...summary(file), content: file.content || "" } });
    }),
    {
      name: "get_file",
      description: "Read one file's full content by its id. Only for files, never folders.",
      schema: z.object({ fileId: z.string().describe("The file's id from get_tree") }),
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
    guard(async ({ name, parentId, content, language }) => {
      const file = await files.createFile({
        projectId,
        parentId: parentId || null,
        name,
        content,
        language: language || "plaintext",
        userId,
      });
      return ok({ operation: "file_created", file: summary(file) });
    }),
    {
      name: "create_file",
      description:
        "Create a file with its complete content inside a folder. Create every file the project needs " +
        "(for React + Vite: package.json, vite.config.js, index.html, src/main.jsx, src/App.jsx, src/index.css). " +
        "Never use terminal commands to create files.",
      schema: z.object({
        name: z.string().describe("File name with extension, e.g. index.html (no slashes)"),
        parentId: z.string().nullable().describe("Id of the folder to create the file in, or null for the project root"),
        content: z.string().describe("The complete file content"),
        language: z.string().optional().describe("Monaco language id, e.g. html, css, javascript"),
      }),
    }
  );

  const updateFile = tool(
    guard(async ({ fileId, name, content }) => {
      const file = await files.updateFile({ id: fileId, name, content, userId });
      return ok({ operation: "file_updated", file: summary(file) });
    }),
    {
      name: "update_file",
      description:
        "Replace a file's content (and optionally rename it). Read it with get_file first, " +
        "then send the COMPLETE new content, never a partial snippet.",
      schema: z.object({
        fileId: z.string().describe("The file's id"),
        name: z.string().optional().describe("New name, only if renaming"),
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

  return [getTree, getFile, createFolder, createFile, updateFile, deleteFile];
}
