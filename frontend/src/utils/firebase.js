// Firebase web SDK: only used for Google sign-in. The server verifies the ID token.
import { initializeApp } from "firebase/app";
import { GoogleAuthProvider, connectAuthEmulator, getAuth, signInWithPopup, signOut } from "firebase/auth";

const config = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
};

export const firebaseConfigured = Boolean(config.apiKey && config.authDomain && config.projectId);

let auth = null;

function getFirebaseAuth() {
  if (!firebaseConfigured) return null;
  if (!auth) {
    auth = getAuth(initializeApp(config));
    const emulator = import.meta.env.VITE_FIREBASE_AUTH_EMULATOR_URL;
    if (emulator && import.meta.env.DEV) connectAuthEmulator(auth, emulator, { disableWarnings: true });
  }
  return auth;
}

/** Opens the Google popup and returns a Firebase ID token for the backend. */
export async function signInWithGoogle() {
  const firebaseAuth = getFirebaseAuth();
  if (!firebaseAuth) throw new Error("Firebase is not configured. Fill in VITE_FIREBASE_* in frontend/.env.");
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  const result = await signInWithPopup(firebaseAuth, provider);
  return result.user.getIdToken();
}

/** Signs out of Firebase too, so the next login shows the account picker. */
export async function signOutOfFirebase() {
  const firebaseAuth = getFirebaseAuth();
  if (firebaseAuth) await signOut(firebaseAuth).catch(() => {});
}
