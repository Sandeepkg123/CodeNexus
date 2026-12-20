import mongoose from "mongoose";

export const SIGNUP_CREDITS = 100;

const userSchema = new mongoose.Schema(
  {
    firebaseUid: { type: String, required: true, unique: true },
    name: { type: String, required: true, trim: true },
    email: { type: String, default: "", lowercase: true, trim: true, index: true },
    avatar: { type: String, default: "" },
    // Changed only by the internal credit endpoints, always with an atomic $inc.
    credits: { type: Number, default: SIGNUP_CREDITS, min: 0 },
  },
  { timestamps: true }
);

/** The shape cached in Redis as session:<id> and returned by GET /api/me. */
export function toSessionUser(user) {
  return {
    _id: String(user._id),
    name: user.name,
    email: user.email,
    avatar: user.avatar,
    credits: user.credits ?? SIGNUP_CREDITS,
  };
}

export default mongoose.model("User", userSchema);
