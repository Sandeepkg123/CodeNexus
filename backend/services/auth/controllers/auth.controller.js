import User, { SIGNUP_CREDITS, toSessionUser } from "../models/User.js";
import CreditTransaction from "../models/CreditTransaction.js";
import { getFirebaseAuth } from "../config/firebase.js";
import {
  SESSION_COOKIE,
  cookieOptions,
  createSession,
  destroySession,
} from "../lib/sessions.js";

/** Find the user for a verified Firebase token, creating them on first login. */
async function upsertUser(decoded) {
  const profile = {
    name: decoded.name || decoded.email?.split("@")[0] || "User",
    email: decoded.email || "",
    avatar: decoded.picture || "",
  };

  const existing = await User.findOne({ firebaseUid: decoded.uid });
  if (existing) {
    // Keep the profile in step with the Google account.
    if (existing.name !== profile.name || existing.email !== profile.email || existing.avatar !== profile.avatar) {
      Object.assign(existing, profile);
      await existing.save();
    }
    return existing;
  }

  try {
    const user = await User.create({ firebaseUid: decoded.uid, ...profile });
    await CreditTransaction.create({
      userId: user._id,
      delta: SIGNUP_CREDITS,
      reason: "signup",
      referenceId: "signup",
      balanceAfter: user.credits,
    }).catch((err) => {
      if (err.code !== 11000) throw err;
    });
    return user;
  } catch (err) {
    // Two first logins at the same moment: the other request created the user.
    if (err.code === 11000) return User.findOne({ firebaseUid: decoded.uid });
    throw err;
  }
}

// POST /login  { token }
export async function login(req, res, next) {
  try {
    const token = req.body?.token;
    if (!token || typeof token !== "string") {
      return res.status(400).json({ message: "Token is required" });
    }

    let decoded;
    try {
      decoded = await getFirebaseAuth().verifyIdToken(token);
    } catch (err) {
      if (err.status === 503) throw err; // Firebase not configured
      return res.status(401).json({ message: "Invalid or expired token" });
    }

    const user = await upsertUser(decoded);
    const sessionUser = toSessionUser(user);
    // Logging in again from this browser (or switching accounts) replaces its
    // previous session instead of leaving it valid for the rest of its 7 days.
    await destroySession(req.cookies?.[SESSION_COOKIE]);
    const sessionId = await createSession(sessionUser);

    res.cookie(SESSION_COOKIE, sessionId, cookieOptions());
    return res.json({ message: "Login successful", user: sessionUser });
  } catch (err) {
    next(err);
  }
}

// POST /logout (and GET, kept until the frontend switches)  (idempotent)
export async function logout(req, res, next) {
  try {
    await destroySession(req.cookies?.[SESSION_COOKIE]);
    res.clearCookie(SESSION_COOKIE, cookieOptions());
    return res.json({ message: "Logged out" });
  } catch (err) {
    next(err);
  }
}
