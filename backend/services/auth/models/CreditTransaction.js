// Credit ledger. Every balance change gets one row, and the unique index on
// (userId, reason, referenceId) makes grants and deductions idempotent: a
// retried payment or chat request can't be applied twice.
import mongoose from "mongoose";

export const CREDIT_REASONS = ["signup", "ai_request", "refund", "payment", "admin"];

const creditTransactionSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    delta: { type: Number, required: true },
    reason: { type: String, enum: CREDIT_REASONS, required: true },
    referenceId: { type: String, required: true },
    balanceAfter: { type: Number },
  },
  { timestamps: true }
);

creditTransactionSchema.index({ userId: 1, reason: 1, referenceId: 1 }, { unique: true });

export default mongoose.model("CreditTransaction", creditTransactionSchema);
