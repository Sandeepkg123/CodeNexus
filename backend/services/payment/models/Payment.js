// One Razorpay order and its lifecycle: created -> paid | failed.
import mongoose from "mongoose";

const paymentSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, required: true },
    plan: { type: String, enum: ["pro", "team"], required: true },
    // Copied from PLANS when the order is created, so later price changes don't affect it.
    amount: { type: Number, required: true }, // paise
    credits: { type: Number, required: true },
    currency: { type: String, default: "INR" },
    razorpayOrderId: { type: String, required: true, unique: true },
    razorpayPaymentId: { type: String, default: null },
    status: { type: String, enum: ["created", "paid", "failed"], default: "created" },
    // Set once the auth service has granted the credits. While null, verify can be retried safely.
    creditsAppliedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

paymentSchema.index({ userId: 1, createdAt: -1 });
// The reconcile job's queue (lib/reconcile.js): uncredited payments by status, oldest updatedAt first.
paymentSchema.index({ status: 1, creditsAppliedAt: 1, updatedAt: 1 });

export default mongoose.model("Payment", paymentSchema);
