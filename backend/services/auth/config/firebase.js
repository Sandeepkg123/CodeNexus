// Firebase Admin, initialised lazily so the service can start (and serve
// /health) before credentials are configured.
//
// Credentials come from FIREBASE_SERVICE_ACCOUNT: the service account JSON,
// either base64-encoded (recommended for env vars) or raw. Never commit a
// serviceAccountKey.json file.
import { cert, getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";

function readServiceAccount() {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT?.trim();
  if (!raw) return null;
  const json = raw.startsWith("{") ? raw : Buffer.from(raw, "base64").toString("utf8");
  try {
    return JSON.parse(json);
  } catch {
    throw new Error("FIREBASE_SERVICE_ACCOUNT is not valid JSON or base64-encoded JSON");
  }
}

let firebaseAuth = null;

export function getFirebaseAuth() {
  if (firebaseAuth) return firebaseAuth;

  const usingEmulator = Boolean(process.env.FIREBASE_AUTH_EMULATOR_HOST);
  if (usingEmulator && process.env.NODE_ENV === "production") {
    // The emulator skips token signature checks, so it must never run in production.
    throw new Error("FIREBASE_AUTH_EMULATOR_HOST must not be set in production");
  }

  if (!getApps().length) {
    const serviceAccount = readServiceAccount();
    if (serviceAccount) {
      initializeApp({ credential: cert(serviceAccount) });
    } else if (usingEmulator && process.env.FIREBASE_PROJECT_ID) {
      initializeApp({ projectId: process.env.FIREBASE_PROJECT_ID });
    } else {
      const err = new Error("Firebase is not configured (set FIREBASE_SERVICE_ACCOUNT)");
      err.status = 503;
      throw err;
    }
  }
  firebaseAuth = getAuth();
  return firebaseAuth;
}
