// Internal credit endpoints, called only by other services (x-internal-key).
// They must never be public routes, or anyone could give themselves credits.
//
// The ledger row and the balance change are written in ONE MongoDB
// transaction. With two separate writes, a crash or error between them left a
// ledger row without the $inc, and the next retry hit the unique index and
// reported "alreadyApplied": paid credits were lost for good.
// Transactions need a replica set: Atlas is one, and the local compose Mongo
// runs as a single-node replica set (rs0).
import { mongoose } from "../../../shared/db.js";
import User from "../models/User.js";
import CreditTransaction from "../models/CreditTransaction.js";
import { isValidId } from "../../../shared/http.js";
import { refreshSessionCredits } from "../lib/sessions.js";

const ADD_REASONS = ["payment", "refund", "admin"];

/** Thrown inside the transaction to abort it with an HTTP answer. Not a MongoError, so the driver never retries it. */
class CreditError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function validate({ userId, amount, referenceId }) {
  if (!isValidId(userId)) return "userId is invalid";
  if (!Number.isInteger(amount) || amount <= 0) return "amount must be a positive integer";
  if (!referenceId || typeof referenceId !== "string") return "referenceId is required";
  return null;
}

/** A duplicate key on the ledger's unique index means this referenceId was already applied. */
function isDuplicateKey(err) {
  return err?.code === 11000 || err?.errorResponse?.code === 11000 || err?.cause?.code === 11000;
}

async function currentCredits(userId) {
  const user = await User.findById(userId).select("credits").lean();
  return user ? user.credits : null;
}

/**
 * Run fn(session) in one transaction and return its result. withTransaction
 * re-runs fn on transient errors (e.g. a write conflict with a concurrent
 * change to the same user), so fn must not keep state between attempts.
 */
async function inTransaction(fn) {
  const session = await mongoose.startSession();
  try {
    return await session.withTransaction(() => fn(session));
  } finally {
    await session.endSession();
  }
}

/**
 * Apply one ledger row and its $inc atomically. Returns
 * { credits } on success, { credits, alreadyApplied: true } for a retry, or
 * { status, body } for an error answer.
 */
async function applyChange({ userId, delta, reason, referenceId, requireBalance }) {
  try {
    const credits = await inTransaction(async (session) => {
      // Ledger row first: a retried referenceId fails here with 11000 before the
      // balance is checked, so an already-charged request is never turned into a 402.
      await CreditTransaction.create([{ userId, delta, reason, referenceId }], { session });

      // $inc, not read-modify-write: `user.credits += n; save()` would lose
      // updates under concurrency. For a deduct the filter matches only if the
      // balance covers the amount, so it can never go negative.
      const filter = requireBalance ? { _id: userId, credits: { $gte: -delta } } : { _id: userId };
      const user = await User.findOneAndUpdate(
        filter,
        { $inc: { credits: delta } },
        { returnDocument: "after", session }
      ).select("credits");

      if (!user) {
        const exists = requireBalance ? await User.exists({ _id: userId }).session(session) : null;
        if (exists) throw new CreditError(402, "Insufficient credits", "INSUFFICIENT_CREDITS");
        throw new CreditError(404, "User not found");
      }

      await CreditTransaction.updateOne(
        { userId, reason, referenceId },
        { $set: { balanceAfter: user.credits } },
        { session }
      );
      return user.credits;
    });

    await refreshSessionCredits(userId, credits);
    return { credits };
  } catch (err) {
    if (err instanceof CreditError) {
      const body = err.code ? { message: err.message, code: err.code } : { message: err.message };
      return { status: err.status, body };
    }
    if (!isDuplicateKey(err)) throw err;

    // A retry of a change that was already committed. The aborted transaction
    // wrote nothing, so answer with the current balance.
    const credits = await currentCredits(userId);
    if (credits === null) return { status: 404, body: { message: "User not found" } };
    // Also refresh the sessions: if the first attempt crashed after its commit but
    // before the Redis refresh, this retry is what brings the cached balance up to date.
    await refreshSessionCredits(userId, credits);
    return { credits, alreadyApplied: true };
  }
}

function send(res, result) {
  if (result.status) return res.status(result.status).json(result.body);
  return res.json(result);
}

// POST /internal/credits/deduct  { userId, amount, referenceId }
export async function deductCredits(req, res, next) {
  try {
    const { userId, referenceId } = req.body ?? {};
    const amount = Number(req.body?.amount);
    const invalid = validate({ userId, amount, referenceId });
    if (invalid) return res.status(400).json({ message: invalid });

    // Idempotent on referenceId (the chat request id): a retried request is charged once.
    const result = await applyChange({ userId, delta: -amount, reason: "ai_request", referenceId, requireBalance: true });
    return send(res, result);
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
    const result = await applyChange({ userId, delta: amount, reason, referenceId, requireBalance: false });
    return send(res, result);
  } catch (err) {
    next(err);
  }
}
