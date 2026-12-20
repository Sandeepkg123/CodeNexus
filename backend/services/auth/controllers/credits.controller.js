// Internal credit endpoints, called only by other services (x-internal-key).
// They must never be public routes, or anyone could give themselves credits.
import User from "../models/User.js";
import CreditTransaction from "../models/CreditTransaction.js";
import { isValidId } from "../../../shared/http.js";
import { refreshSessionCredits } from "../lib/sessions.js";

const ADD_REASONS = ["payment", "refund", "admin"];

function validate({ userId, amount, referenceId }) {
  if (!isValidId(userId)) return "userId is invalid";
  if (!Number.isInteger(amount) || amount <= 0) return "amount must be a positive integer";
  if (!referenceId || typeof referenceId !== "string") return "referenceId is required";
  return null;
}

async function currentCredits(userId) {
  const user = await User.findById(userId).select("credits").lean();
  return user ? user.credits : null;
}

// POST /internal/credits/deduct  { userId, amount, referenceId }
export async function deductCredits(req, res, next) {
  try {
    const { userId, referenceId } = req.body ?? {};
    const amount = Number(req.body?.amount);
    const invalid = validate({ userId, amount, referenceId });
    if (invalid) return res.status(400).json({ message: invalid });

    // Write the ledger row first, so a retried request with the same referenceId is a no-op.
    try {
      await CreditTransaction.create({ userId, delta: -amount, reason: "ai_request", referenceId });
    } catch (err) {
      if (err.code !== 11000) throw err;
      const credits = await currentCredits(userId);
      if (credits === null) return res.status(404).json({ message: "User not found" });
      return res.json({ credits, alreadyApplied: true });
    }

    // Atomic: matches only if the balance covers the amount, so it can never go negative.
    const user = await User.findOneAndUpdate(
      { _id: userId, credits: { $gte: amount } },
      { $inc: { credits: -amount } },
      { returnDocument: "after" }
    ).select("credits");

    if (!user) {
      await CreditTransaction.deleteOne({ userId, reason: "ai_request", referenceId });
      const exists = await User.exists({ _id: userId });
      if (!exists) return res.status(404).json({ message: "User not found" });
      return res.status(402).json({ message: "Insufficient credits", code: "INSUFFICIENT_CREDITS" });
    }

    await CreditTransaction.updateOne(
      { userId, reason: "ai_request", referenceId },
      { $set: { balanceAfter: user.credits } }
    );
    await refreshSessionCredits(userId, user.credits);
    return res.json({ credits: user.credits });
  } catch (err) {
    next(err);
  }
}

// POST /internal/credits/add  { userId, credits, reason, referenceId }
export async function addCredits(req, res, next) {
  try {
    const { userId, referenceId } = req.body ?? {};
    const amount = Number(req.body?.credits);
    const reason = req.body?.reason || "payment";
    const invalid = validate({ userId, amount, referenceId });
    if (invalid) return res.status(400).json({ message: invalid.replace("amount", "credits") });
    if (!ADD_REASONS.includes(reason)) {
      return res.status(400).json({ message: `reason must be one of ${ADD_REASONS.join(", ")}` });
    }

    // Idempotent on (userId, reason, referenceId): a payment is credited once, however often verify is retried.
    try {
      await CreditTransaction.create({ userId, delta: amount, reason, referenceId });
    } catch (err) {
      if (err.code !== 11000) throw err;
      const credits = await currentCredits(userId);
      if (credits === null) return res.status(404).json({ message: "User not found" });
      return res.json({ credits, alreadyApplied: true });
    }

    // $inc, not read-modify-write: `user.credits += n; save()` would lose updates under concurrency.
    const user = await User.findByIdAndUpdate(
      userId,
      { $inc: { credits: amount } },
      { returnDocument: "after" }
    ).select("credits");

    if (!user) {
      await CreditTransaction.deleteOne({ userId, reason, referenceId });
      return res.status(404).json({ message: "User not found" });
    }

    await CreditTransaction.updateOne(
      { userId, reason, referenceId },
      { $set: { balanceAfter: user.credits } }
    );
    await refreshSessionCredits(userId, user.credits);
    return res.json({ credits: user.credits });
  } catch (err) {
    next(err);
  }
}
