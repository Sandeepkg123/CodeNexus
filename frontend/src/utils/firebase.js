// Firebase web SDK: only used for Google sign-in. The server verifies the ID token.
//
// The SDK is about 100 kB, so it is never part of the main bundle: it is
// imported on demand. Login calls preloadFirebase() on mount, so by the time
// the button is clicked the SDK is ready and the popup opens straight from the
// click (a network wait in between invites the browser's popup blocker).

const config = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
};

export const firebaseConfigured = Boolean(config.apiKey && config.authDomain && config.projectId);

let loading = null; // Promise<{ auth, sdk }>
let ready = null; // { auth, sdk } once loaded

function loadFirebase() {
  if (!firebaseConfigured) {
    return Promise.reject(new Error("Firebase is not configured. Fill in VITE_FIREBASE_* in frontend/.env."));
  }
  if (!loading) {
    loading = import("./firebaseSdk.js")
      .catch((cause) => {
        loading = null; // the next click tries again
        throw Object.assign(new Error("Couldn't load Google sign-in"), { code: "app/sdk-load-failed", cause });
      })
      .then((sdk) => {
        const app = sdk.getApps()[0] ?? sdk.initializeApp(config);
        // Keep the Firebase user in memory only. The app's session is the
        // httpOnly cookie; the Firebase user is needed just long enough to get
        // an ID token for /api/auth/login, so nothing is left in IndexedDB.
        const auth = sdk.initializeAuth(app, {
          persistence: sdk.inMemoryPersistence,
          popupRedirectResolver: sdk.browserPopupRedirectResolver,
        });
        const emulator = import.meta.env.VITE_FIREBASE_AUTH_EMULATOR_URL;
        if (emulator && import.meta.env.DEV) sdk.connectAuthEmulator(auth, emulator, { disableWarnings: true });
        ready = { auth, sdk };
        return ready;
      });
  }
  return loading;
}

/** Download and set up the SDK ahead of the click. Errors surface on the click instead. */
export function preloadFirebase() {
  if (firebaseConfigured) loadFirebase().catch(() => {});
}

/** Opens the Google popup and returns a Firebase ID token for the backend. */
export async function signInWithGoogle() {
  // When the SDK is already loaded there is no await before signInWithPopup,
  // so the popup still counts as opened by the click.
  const { auth, sdk } = ready ?? (await loadFirebase());
  const provider = new sdk.GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  const result = await sdk.signInWithPopup(auth, provider);
  return result.user.getIdToken();
}

/**
 * Signs out of Firebase too. The user only ever lives in memory, so if the
 * SDK was never loaded in this tab there is nothing to sign out of, and
 * logging out doesn't download it.
 */
export async function signOutOfFirebase() {
  if (ready) await ready.sdk.signOut(ready.auth).catch(() => {});
}
