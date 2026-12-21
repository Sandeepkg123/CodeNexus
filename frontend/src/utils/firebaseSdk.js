// The only module that imports the Firebase SDK. utils/firebase.js loads it
// with import(), so it is never in the main bundle; the named re-exports let the
// bundler drop the parts of firebase/auth that aren't used.
export { getApps, initializeApp } from "firebase/app";
export {
  GoogleAuthProvider,
  browserPopupRedirectResolver,
  connectAuthEmulator,
  inMemoryPersistence,
  initializeAuth,
  signInWithPopup,
  signOut,
} from "firebase/auth";
