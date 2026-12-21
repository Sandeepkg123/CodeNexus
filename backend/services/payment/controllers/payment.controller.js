import crypto from "node:crypto";
import Payment from "../models/Payment.js";
import { CURRENCY, PLANS } from "../constants/plans.js";
import { getRazorpay, paymentsConfigured } from "../config/razorpay.js";
import { addCredits } from "../utils/updateCredits.js";
import { requireUserId } from "../../../shared/http.js";

function notConfigured(res) {
  return res.status(503).json({ message: "Payments are not configured on the server", code: "PAYMENTS_NOT_CONFIGURED" });
}

/** Constant-time comparison of two hex signatures. */
function signaturesMatch(expected, provided) {
  const a = Buffer.from(String(expected), "utf8");
  const b = Buffer.from(String(provided), "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// POST /create  { plan: "pro" | "team" }
export async function createPayment(req, res, next) {
  try {
    const userId = requireUserId(req);
    if (!paymentsConfigured()) return notConfigured(res);

    // Own keys only: PLANS["__proto__"] or PLANS["constructor"] is truthy.
    const planKey = req.body?.plan;
    const plan = typeof planKey === "string" && Object.hasOwn(PLANS, planKey) ? PLANS[planKey] : null;
    if (!plan) return res.status(400).json({ message: "Plan is not found", code: "INVALID_PLAN" });

    let order;
    try {
      order = await getRazorpay().orders.create({
        amount: plan.amount,
        currency: CURRENCY,
        receipt: `receipt_${Date.now()}`,
        notes: { userId, plan: plan.name },
      });
    } catch (err) {
      console.error("[payment] Razorpay order failed:", err?.error?.description || err?.message || err);
      return res.status(502).json({ message: "Could not create the payment order", code: "UPSTREAM_ERROR" });
    }

    // credits is required. Without it, every order would fail with a 500.
    await Payment.create({
      userId,
      plan: plan.name,
      amount: plan.amount,
      credits: plan.credits,
      currency: CURRENCY,
      razorpayOrderId: order.id,
      status: "created",
    });

    return res.status(201).json({
      order: { id: order.id, amount: order.amount, currency: order.currency },
      plan: { name: plan.name, credits: plan.credits },
      keyId: process.env.RAZORPAY_KEY_ID,
    });
  } catch (err) {
    next(err);
  }
}

// POST /verify  { razorpay_order_id, razorpay_payment_id, razorpay_signature }
export async function verifyPayment(req, res, next) {
  try {
    const userId = requireUserId(req);
    if (!paymentsConfigured()) return notConfigured(res);

    const { razorpay_order_id: orderId, razorpay_payment_id: paymentId, razorpay_signature: signature } =
      req.body ?? {};
    // All three are required.
    if (![orderId, paymentId, signature].every((v) => typeof v === "string" && v.length > 0)) {
      return res.status(400).json({ message: "razorpay_order_id, razorpay_payment_id and razorpay_signature are required" });
    }

    // Only the user who created the order can verify it.
    const payment = await Payment.findOne({ razorpayOrderId: orderId, userId });
    if (!payment) return res.status(404).json({ message: "Payment not found" });

    if (payment.status === "paid" && payment.creditsAppliedAt) {
      return res.status(409).json({ message: "Payment already verified", code: "PAYMENT_ALREADY_VERIFIED" });
    }

    const expected = crypto
      .createHmac("sha256", process.env.RAZORPAY_KEY_SECRET)
      .update(`${orderId}|${paymentId}`)
      .digest("hex");

    if (!signaturesMatch(expected, signature)) {
      await Payment.updateOne({ _id: payment._id, status: "created" }, { $set: { status: "failed" } });
      return res.status(400).json({ message: "Invalid payment signature", code: "INVALID_SIGNATURE" });
    }

    // Atomic transition, so two concurrent verifies can't both process the payment.
    // A payment that's already "paid" (credits pending) skips this and retries the grant.
    if (payment.status !== "paid") {
      await Payment.updateOne(
        { _id: payment._id, status: { $in: ["created", "failed"] } },
        { $set: { status: "paid", razorpayPaymentId: paymentId } }
      );
    }

    // Credit the payment's owner (never "whoever called"). Idempotent on the payment id.
    let credits;
    try {
      credits = await addCredits({ userId: payment.userId, credits: payment.credits, paymentId: payment._id });
    } catch (err) {
      // The payment stays paid with creditsAppliedAt null; the reconcile job
      // (lib/reconcile.js) retries the grant within a minute.
      console.error(
        `[payment] credits pending for payment ${payment._id}: ${err.response?.data?.message || err.message}`
      );
      return res.status(502).json({
        message: "Payment received. Credits will be added shortly.",
        code: "CREDITS_PENDING",
      });
    }

    await Payment.updateOne({ _id: payment._id, creditsAppliedAt: null }, { $set: { creditsAppliedAt: new Date() } });
    return res.json({ message: "Payment verified", credits });
  } catch (err) {
    next(err);
  }
}
