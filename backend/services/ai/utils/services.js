// Calls to the project and auth services on behalf of a chat request.
import axios from "axios";
import { internalClient } from "../../../shared/internal.js";

const PROJECT_SERVICE_URL = process.env.PROJECT_SERVICE_URL || "http://localhost:8002";
const AUTH_SERVICE_URL = process.env.AUTH_SERVICE_URL || "http://localhost:8001";

const auth = internalClient(AUTH_SERVICE_URL);

/** Error with an HTTP status and code for the controller to return. */
export class ServiceError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const upstream = () => new ServiceError(502, "A required service is unavailable", "UPSTREAM_ERROR");

/**
 * Resolves when the project exists and belongs to the user; otherwise throws 404 or 502.
 * Uses the read-only GET /:id/access, so a chat request doesn't bump the project's
 * updatedAt or clear the dashboard caches the way GET /:id does.
 */
export async function assertProjectOwner({ projectId, userId }) {
  try {
    await axios.get(`${PROJECT_SERVICE_URL}/${projectId}/access`, {
      headers: { "x-user-id": String(userId) },
      timeout: 10_000,
    });
  } catch (err) {
    if (err.response?.status === 404) throw new ServiceError(404, "Project not found");
    console.error(`[ai] project check failed: ${err.message}`);
    throw upstream();
  }
}

/** Deduct credits for one request. Returns the new balance; throws 402 or 502. */
export async function deductCredits({ userId, amount, referenceId }) {
  try {
    const { data } = await auth.post("/internal/credits/deduct", { userId, amount, referenceId });
    return data.credits;
  } catch (err) {
    if (err.response?.status === 402) {
      throw new ServiceError(402, "Insufficient credits", "INSUFFICIENT_CREDITS");
    }
    console.error(`[ai] credit deduction failed: ${err.response?.data?.message || err.message}`);
    throw upstream();
  }
}

/** Give credits back after a failed run. Best-effort: it logs and never throws. Returns the balance or null. */
export async function refundCredits({ userId, amount, referenceId }) {
  try {
    const { data } = await auth.post("/internal/credits/add", {
      userId,
      credits: amount,
      reason: "refund",
      referenceId,
    });
    return data.credits;
  } catch (err) {
    console.error(`[ai] refund failed for ${referenceId}: ${err.response?.data?.message || err.message}`);
    return null;
  }
}
