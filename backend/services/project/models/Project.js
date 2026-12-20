import mongoose from "mongoose";

export const PROJECT_NAME_MAX = 80;
export const PROJECT_DESCRIPTION_MAX = 300;

const projectSchema = new mongoose.Schema(
  {
    // A logical reference to a user in the auth database. It can't be populated across databases.
    owner: { type: mongoose.Schema.Types.ObjectId, required: true },
    name: { type: String, required: true, trim: true, maxlength: PROJECT_NAME_MAX },
    description: { type: String, default: "", trim: true, maxlength: PROJECT_DESCRIPTION_MAX },
    starred: { type: Boolean, default: false },
    lastOpenedAt: { type: Date, default: Date.now },
  },
  { timestamps: true }
);

projectSchema.index({ owner: 1, updatedAt: -1 });
projectSchema.index({ owner: 1, starred: 1, updatedAt: -1 });

export default mongoose.model("Project", projectSchema);
