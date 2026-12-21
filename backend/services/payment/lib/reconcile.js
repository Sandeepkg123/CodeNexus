// Reconcile job: delivers credits that /verify could not.
//
// 1. Unverified orders: status "created" (or "failed" after a bad signature),
//    2 minutes to 48 hours old. The user may have paid and closed the tab
//    before /verify ran. Ask Razorpay; if the order is paid, mark the Payment
//    paid with its captured payment id and credit it.
// 2. Credits pending: status "paid" with creditsAppliedAt null, untouched for
//    30 s. Verify marked it paid, but the call to auth failed (502
//    CREDITS_PENDING). Retry the grant.
//
// The grant is idempotent on the payment id (auth's ledger), so a run that
// races with /verify, or with another instance of this service, never
// credits twice. updatedAt is the queue order: each checked or failed payment
// is moved to the back, so a few stuck payments can't starve the batch.
import Payment from "../models/Payment.js";
import { getRazorpay, paymentsConfigured } from "../config/razorpay.js";
import { addCredits as grantCredits } from "../utils/updateCredits.js";

export const RECONCILE_INTERVAL_MS = 60_000;
const BATCH_LIMIT = 20;
const PAID_GRACE_MS = 30_000; // leave a verify that is still running alone
const UNVERIFIED_MIN_AGE_MS = 2 * 60_000; // the checkout may still be open
const UNVERIFIED_MAX_AGE_MS = 48 * 60 * 60_000;

const errText = (err) =>
  err?.response?.data?.message || err?.error?.description || err?.message || String(err);

/** Move a payment to the back of the queue without changing anything else. */
function moveToBack(paymentId, now) {
  return Payment.updateOne({ _id: paymentId }, { $set: { updatedAt: new Date(now) } }, { timestamps: false });
}

async function creditPayment(payment, addCredits) {
  const credits = await addCredits({ userId: payment.userId, credits: payment.credits, paymentId: payment._id });
  await Payment.updateOne({ _id: payment._id, creditsAppliedAt: null }, { $set: { creditsAppliedAt: new Date() } });
  return credits;
}

async function recoverUnverified({ razorpay, addCredits, now, log, stats }) {
  const candidates = await Payment.find({
    status: { $in: ["created", "failed"] },
    creditsAppliedAt: null,
    createdAt: { $gte: new Date(now - UNVERIFIED_MAX_AGE_MS), $lte: new Date(now - UNVERIFIED_MIN_AGE_MS) },
  })
    .sort({ updatedAt: 1 })
    .limit(BATCH_LIMIT)
    .lean();

  for (const payment of candidates) {
    const orderId = payment.razorpayOrderId;
    try {
      stats.checked++;
      await moveToBack(payment._id, now);

      const order = await razorpay.orders.fetch(orderId);
      if (order?.status !== "paid") continue; // still open or abandoned: nothing to do

      const { items = [] } = (await razorpay.orders.fetchPayments(orderId)) ?? {};
      const captured = items.find((p) => p.status === "captured");
      if (!captured) {
        log.warn(`[payment] reconcile: order ${orderId} is paid but has no captured payment yet`);
        continue;
      }
      if (captured.amount !== payment.amount) {
        stats.failed++;
        log.error(
          `[payment] reconcile: order ${orderId} captured ${captured.amount}, expected ${payment.amount}; not crediting`
        );
        continue;
      }

      // Conditional, like /verify: if a verify got there first, it (or pass 2) grants the credits.
      const paid = await Payment.findOneAndUpdate(
        { _id: payment._id, status: { $in: ["created", "failed"] } },
        { $set: { status: "paid", razorpayPaymentId: captured.id } },
        { returnDocument: "after" }
      ).lean();
      if (!paid) continue;
      stats.recovered++;
      log.log(`[payment] reconcile: order ${orderId} was paid (${captured.id}) but never verified; marked paid`);

      const credits = await creditPayment(paid, addCredits);
      stats.credited++;
      log.log(`[payment] reconcile: credited payment ${paid._id} (${paid.credits} credits, balance ${credits})`);
    } catch (err) {
      stats.failed++;
      log.error(`[payment] reconcile: order ${orderId} (payment ${payment._id}) failed: ${errText(err)}`);
    }
  }
}

async function retryPendingCredits({ addCredits, now, log, stats }) {
  const pending = await Payment.find({
    status: "paid",
    creditsAppliedAt: null,
    updatedAt: { $lte: new Date(now - PAID_GRACE_MS) },
  })
    .sort({ updatedAt: 1 })
    .limit(BATCH_LIMIT)
    .lean();

  for (const payment of pending) {
    try {
      const credits = await creditPayment(payment, addCredits);
      stats.credited++;
      log.log(`[payment] reconcile: credited payment ${payment._id} (${payment.credits} credits, balance ${credits})`);
    } catch (err) {
      stats.failed++;
      log.error(`[payment] reconcile: credits still pending for payment ${payment._id}: ${errText(err)}`);
      await moveToBack(payment._id, now).catch(() => {});
    }
  }
}

/**
 * One reconcile run. Every dependency can be replaced, so tests pass a fake
 * Razorpay client and a stub addCredits. razorpay: null skips pass 1
 * (the default when the Razorpay keys aren't set). Returns counters.
 */
export async function reconcilePayments({
  razorpay = paymentsConfigured() ? getRazorpay() : null,
  addCredits = grantCredits,
  now = Date.now(),
  log = console,
} = {}) {
  const stats = { checked: 0, recovered: 0, credited: 0, failed: 0 };
  // Recover first: a payment marked paid here is credited in the same pass,
  // and its fresh updatedAt keeps pass 2 from picking it up again this run.
  if (razorpay) await recoverUnverified({ razorpay, addCredits, now, log, stats });
  await retryPendingCredits({ addCredits, now, log, stats });
  return stats;
}

/**
 * Run once now, then every intervalMs. Runs never overlap, and the timer
 * doesn't keep the process alive. Returns stop(): it clears the timer and
 * resolves once the run in progress (if any) has finished, so a graceful
 * shutdown doesn't close MongoDB under it.
 */
export function startReconcileJob({ intervalMs = RECONCILE_INTERVAL_MS } = {}) {
  let current = null;
  let stopped = false;
  const tick = () => {
    if (current || stopped) return current;
    current = (async () => {
      try {
        const { recovered, credited, failed } = await reconcilePayments();
        if (recovered || credited || failed) {
          console.log(`[payment] reconcile run: ${recovered} recovered, ${credited} credited, ${failed} failed`);
        }
      } catch (err) {
        console.error(`[payment] reconcile run failed: ${errText(err)}`);
      } finally {
        current = null;
      }
    })();
    return current;
  };
  tick();
  const timer = setInterval(tick, intervalMs);
  timer.unref();
  return async function stop() {
    stopped = true;
    clearInterval(timer);
    await current;
  };
}
