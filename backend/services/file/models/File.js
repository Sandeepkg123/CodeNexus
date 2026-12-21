// Files and folders of a project, stored as an adjacency-list tree (parentId).
import mongoose from "mongoose";

export const MAX_CONTENT_BYTES = 1_000_000; // 1 MB per file

const fileSchema = new mongoose.Schema(
  {
    owner: { type: mongoose.Schema.Types.ObjectId, required: true },
    projectId: { type: mongoose.Schema.Types.ObjectId, required: true },
    parentId: { type: mongoose.Schema.Types.ObjectId, default: null }, // null = the project's root folder
    name: { type: String, required: true, trim: true },
    type: { type: String, enum: ["file", "folder"], required: true },
    extension: { type: String, default: "" },
    language: { type: String, default: "plaintext" },
    content: { type: String, default: "" },
    size: { type: Number, default: 0 }, // bytes (UTF-8)
    isDeleted: { type: Boolean, default: false },
    // When the node was soft-deleted. A TTL index (lib/purge.js) removes the
    // document FILE_PURGE_DAYS later. Unset on live nodes.
    deletedAt: { type: Date },
    // true only on the project's root folder. No default on purpose: other nodes
    // leave it unset, and the startup backfill finds old roots by its absence.
    isRoot: { type: Boolean },
  },
  { timestamps: true }
);

// Tree query: all live nodes of one user's project.
fileSchema.index({ projectId: 1, owner: 1, isDeleted: 1 });
// Children lookups and cascade deletes.
fileSchema.index({ parentId: 1, isDeleted: 1 });
// No two live siblings with the same name. owner is included so another
// user can never block names in a project they don't own.
fileSchema.index(
  { owner: 1, projectId: 1, parentId: 1, name: 1 },
  { unique: true, partialFilterExpression: { isDeleted: false } }
);
// One live root folder per project, so concurrent root creates can't both win.
fileSchema.index(
  { owner: 1, projectId: 1 },
  { unique: true, partialFilterExpression: { isRoot: true, isDeleted: false } }
);

// The TTL index on deletedAt is not declared here: its expireAfterSeconds comes
// from FILE_PURGE_DAYS, and a changed value would make index creation fail at
// startup. lib/purge.js creates it and updates it with collMod.

export default mongoose.model("File", fileSchema);
