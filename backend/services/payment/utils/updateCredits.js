// Grant purchased credits through the auth service's internal endpoint.
// The grant is idempotent on the payment id, so retries never double-credit.
import { internalClient } from "../../../shared/internal.js";

const auth = internalClient(process.env.AUTH_SERVICE_URL || "http://localhost:8001");

/** Returns the new balance. Throws when the auth service can't be reached or refuses. */
export async function addCredits({ userId, credits, paymentId }) {
  const { data } = await auth.post("/internal/credits/add", {
    userId: String(userId),
    credits,
    reason: "payment",
    referenceId: String(paymentId),
  });
  return data.credits;
}
