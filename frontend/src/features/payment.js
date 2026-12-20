import api from "../utils/axios.js";

/** POST /api/payment/create -> { order, plan, keyId } */
export async function createPayment(plan) {
  const { data } = await api.post("/api/payment/create", { plan });
  return data;
}

/** POST /api/payment/verify with Razorpay's handler response -> { message, credits } */
export async function verifyPayment({ razorpay_order_id, razorpay_payment_id, razorpay_signature }) {
  const { data } = await api.post("/api/payment/verify", {
    razorpay_order_id,
    razorpay_payment_id,
    razorpay_signature,
  });
  return data;
}
