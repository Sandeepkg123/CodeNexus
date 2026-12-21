import { useEffect, useState } from "react";
import { useDispatch, useSelector } from "react-redux";
import { useNavigate } from "react-router-dom";
import { motion } from "motion/react";
import { ArrowLeft, Check, Coins, Crown, Loader2, ShieldCheck, Sparkles, Zap } from "lucide-react";
import toast from "react-hot-toast";

import { createPayment, verifyPayment } from "../features/payment.js";
import { errorMessage } from "../utils/axios.js";
import { setCredits } from "../redux/userSlice.js";
import { useAuth } from "../hooks/useAuth.js";
import { loadRazorpay } from "../utils/loadRazorpay.js";

// Display copy only: the server decides price and credits from the plan name.
const PLANS = [
  {
    key: "free",
    name: "Free",
    price: "₹0",
    credits: 100,
    icon: Zap,
    features: ["100 credits on sign-up", "10 AI requests", "Editor, preview and terminal"],
  },
  {
    key: "pro",
    name: "Pro",
    price: "₹299",
    credits: 500,
    icon: Sparkles,
    popular: true,
    features: ["500 credits", "50 AI requests", "Everything in Free"],
  },
  {
    key: "team",
    name: "Team",
    price: "₹799",
    credits: 2000,
    icon: Crown,
    features: ["2000 credits", "200 AI requests", "Best value per credit"],
  },
];

/**
 * Opens Razorpay Checkout. Resolves with the handler response on success and
 * rejects (cancelled) when the modal is closed. A failed attempt does NOT
 * settle: Checkout keeps the modal open so the customer can retry (retry is
 * enabled by default), and a later success still has to reach verify.
 */
function openCheckout(Razorpay, options, onAttemptFailed) {
  return new Promise((resolve, reject) => {
    const checkout = new Razorpay({
      ...options,
      handler: resolve,
      modal: { ondismiss: () => reject(Object.assign(new Error("Payment cancelled"), { cancelled: true })) },
    });
    checkout.on("payment.failed", (response) => onAttemptFailed?.(response?.error?.description || "Payment failed"));
    checkout.open();
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Verify the payment, retrying when the money was taken but the credits
 * weren't added yet (502 CREDITS_PENDING) or the network failed. Verify is
 * idempotent on the server, and 409 means an earlier attempt already
 * credited the payment, so both are safe.
 */
async function verifyWithRetry(response, attempts = 4) {
  for (let i = 0; ; i++) {
    try {
      return await verifyPayment(response);
    } catch (err) {
      const status = err.response?.status;
      if (status === 409 && err.response?.data?.code === "PAYMENT_ALREADY_VERIFIED") return { alreadyVerified: true };
      const retryable = !err.response || status === 502 || status === 503;
      if (!retryable || i >= attempts - 1) throw err;
      await sleep(1000 * 2 ** i); // 1s, 2s, 4s
    }
  }
}

const POLL_EVERY_MS = 10_000;
const POLL_FOR_MS = 4 * 60_000; // the reconcile job picks up an unverified order 2–3 min after it was created

/**
 * After CREDITS_PENDING or a lost verify response, the payment service's
 * reconcile job adds the credits within a few minutes. Poll /api/me (checking
 * once right away) until the balance is above the one from before checkout.
 * Resolves true when the credits arrived, false after POLL_FOR_MS.
 */
async function waitForCredits(refreshUser, before) {
  const deadline = Date.now() + POLL_FOR_MS;
  for (;;) {
    const user = await refreshUser();
    if (Number.isFinite(user?.credits) && user.credits > before) return true;
    if (Date.now() + POLL_EVERY_MS > deadline) return false;
    await sleep(POLL_EVERY_MS);
  }
}

export default function Plan() {
  const dispatch = useDispatch();
  const navigate = useNavigate();
  const userData = useSelector((state) => state.user.userData);
  const { refreshUser } = useAuth();
  const [buying, setBuying] = useState(null);
  const [verifying, setVerifying] = useState(false);

  // Start loading Checkout as soon as the page opens, so it's ready by the click.
  useEffect(() => {
    loadRazorpay().catch(() => {}); // the click shows the error if it still fails
  }, []);

  // Opened directly (a bookmark or a new tab), there is no page to go back to.
  const goBack = () => (window.history.state?.idx > 0 ? navigate(-1) : navigate("/dashboard"));

  async function handlePayment(plan) {
    setBuying(plan.key);
    // The balance before checkout. A fresh fetch after a lost verify response
    // could already include the new credits, and no increase would ever show.
    const creditsBefore = userData?.credits ?? 0;
    try {
      // Load Checkout before creating the order, so a blocked script doesn't leave an unused order behind.
      const Razorpay = await loadRazorpay();
      const { order, plan: serverPlan, keyId } = await createPayment(plan.key);
      const response = await openCheckout(Razorpay, {
        key: keyId,
        order_id: order.id,
        amount: order.amount,
        currency: order.currency,
        name: "CodeNexus",
        description: `${serverPlan.name} plan: ${serverPlan.credits} credits`,
        prefill: { name: userData?.name, email: userData?.email },
        theme: { color: "#8b5cf6" },
      }, (reason) => toast.error(`${reason}. You can try again in the checkout window.`));
      let result;
      setVerifying(true);
      try {
        result = await verifyWithRetry(response);
      } catch (err) {
        if (err.response?.data?.code === "CREDITS_PENDING" || !err.response) {
          // The money was taken. The server's reconcile job adds the credits
          // (it also recovers a verify that never arrived), so wait for them.
          const orderId = response.razorpay_order_id;
          const toastId = toast.loading(
            "Payment received. Your credits will be added automatically within a few minutes."
          );
          // Not awaited, so the page stays usable while we wait.
          waitForCredits(refreshUser, creditsBefore).then((arrived) => {
            if (arrived) {
              toast.success(`Payment successful. ${serverPlan.credits} credits added!`, { id: toastId });
            } else {
              toast.error(
                `Your credits are still on the way and will appear on their own. If they don't, contact support with order ${orderId}.`,
                { id: toastId, duration: 15000 }
              );
            }
          });
          return;
        }
        throw err;
      }
      if (Number.isFinite(result.credits)) dispatch(setCredits(result.credits));
      await refreshUser();
      toast.success(`Payment successful. ${serverPlan.credits} credits added!`);
    } catch (err) {
      if (err.cancelled) toast("Payment cancelled. You weren't charged.");
      else toast.error(errorMessage(err, "Payment failed"));
    } finally {
      setVerifying(false);
      setBuying(null);
    }
  }

  return (
    <div className="min-h-full overflow-y-auto">
      {verifying && (
        <div
          role="alertdialog"
          aria-live="assertive"
          aria-label="Verifying payment"
          className="fixed inset-0 z-50 grid place-items-center bg-canvas/80 backdrop-blur-sm"
        >
          <div className="flex max-w-sm flex-col items-center gap-3 rounded-2xl border border-line bg-panel px-6 py-5 text-center shadow-2xl">
            <ShieldCheck className="h-8 w-8 text-emerald-400" />
            <p className="font-medium">Verifying your payment…</p>
            <p className="text-sm text-muted">Please don't close or refresh this tab. This takes a few seconds.</p>
            <Loader2 className="h-5 w-5 animate-spin text-accent" />
          </div>
        </div>
      )}
      <div className="mx-auto max-w-6xl px-4 py-6 sm:px-6 lg:py-10">
        <div className="flex items-center justify-between gap-3">
          <button onClick={goBack} className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm text-muted hover:bg-panel hover:text-white">
            <ArrowLeft className="h-4 w-4" /> Back
          </button>
          <div className="flex items-center gap-2 rounded-lg border border-line bg-panel px-3 py-1.5 text-sm">
            <Coins className="h-4 w-4 text-amber-400" />
            <span className="text-muted">Balance</span>
            <span className="font-semibold">{userData?.credits ?? 0}</span>
          </div>
        </div>

        <div className="mt-8 text-center">
          <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">
            Get more <span className="text-brand">AI credits</span>
          </h1>
          <p className="mt-3 text-muted">Pick a pack. Credits are added to your account as soon as the payment is verified.</p>
        </div>

        <div className="mt-10 grid grid-cols-1 gap-5 md:grid-cols-3">
          {PLANS.map((plan, i) => {
            const Icon = plan.icon;
            const isFree = plan.key === "free";
            return (
              <motion.div
                key={plan.key}
                initial={{ opacity: 0, y: 16 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: i * 0.08 }}
                className={`relative flex flex-col rounded-2xl border bg-panel p-6 ${
                  plan.popular ? "border-violet-500/60 shadow-xl shadow-violet-500/10" : "border-line"
                }`}
              >
                {plan.popular && (
                  <span className="bg-brand absolute -top-3 left-1/2 -translate-x-1/2 rounded-full px-3 py-0.5 text-xs font-medium text-white">
                    Most popular
                  </span>
                )}
                <div className="flex items-center gap-3">
                  <div className="grid h-10 w-10 place-items-center rounded-xl bg-panel-2 text-accent">
                    <Icon className="h-5 w-5" />
                  </div>
                  <h2 className="text-lg font-semibold">{plan.name}</h2>
                </div>
                <div className="mt-5 flex items-baseline gap-2">
                  <span className="text-4xl font-semibold">{plan.price}</span>
                  <span className="text-sm text-muted">{isFree ? "" : "one-time"}</span>
                </div>
                <div className="mt-1 text-sm text-muted">{plan.credits} credits</div>

                <ul className="mt-6 flex-1 space-y-2.5">
                  {plan.features.map((f) => (
                    <li key={f} className="flex items-center gap-2 text-sm text-slate-300">
                      <Check className="h-4 w-4 shrink-0 text-emerald-400" />
                      {f}
                    </li>
                  ))}
                </ul>

                {isFree ? (
                  <div className="mt-6 rounded-lg border border-line px-4 py-2.5 text-center text-sm text-muted">Included</div>
                ) : (
                  <button
                    onClick={() => handlePayment(plan)}
                    disabled={Boolean(buying)}
                    className={`mt-6 flex items-center justify-center gap-2 rounded-lg px-4 py-2.5 text-sm font-medium transition disabled:opacity-60 ${
                      plan.popular ? "bg-brand text-white hover:opacity-90" : "bg-panel-2 text-white hover:bg-line"
                    }`}
                  >
                    {buying === plan.key && <Loader2 className="h-4 w-4 animate-spin" />}
                    Buy {plan.name}
                  </button>
                )}
              </motion.div>
            );
          })}
        </div>

        <p className="mt-10 text-center text-sm text-muted">
          One-time credit packs. Credits never expire. 1 AI request = 10 credits.
        </p>
      </div>
    </div>
  );
}
