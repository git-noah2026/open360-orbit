// Firebase: nur für Konten (Anmeldung, Registrierung, Passwort) – gleiche Open360-Konten wie auf der Website.
import { initializeApp } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js";
import {
  getAuth, onAuthStateChanged, signInWithEmailAndPassword, createUserWithEmailAndPassword,
  signInWithPopup, GoogleAuthProvider, sendPasswordResetEmail, sendEmailVerification,
  updateProfile, signOut,
} from "https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js";
import { firebaseConfig } from "./config.js";

export const configured = Boolean(firebaseConfig.apiKey && firebaseConfig.projectId);
export const auth = configured ? getAuth(initializeApp(firebaseConfig)) : null;
if (auth) auth.languageCode = "de";

/** Ruft cb(user|null) auf, sobald der Anmeldestatus bekannt ist – und bei jeder Änderung. */
export function watchUser(cb) {
  if (!auth) { cb(null); return () => {}; }
  return onAuthStateChanged(auth, cb);
}

export const signIn = (email, pw) => signInWithEmailAndPassword(auth, email, pw);

export async function register(name, email, pw) {
  const { user } = await createUserWithEmailAndPassword(auth, email, pw);
  if (name) await updateProfile(user, { displayName: name });
  await sendEmailVerification(user).catch(() => {});
  return user;
}

export function signInWithGoogle() {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  return signInWithPopup(auth, provider);
}

export const resetPassword = (email) => sendPasswordResetEmail(auth, email);
export const resendVerification = () => sendEmailVerification(auth.currentUser);
export const rename = (name) => updateProfile(auth.currentUser, { displayName: name });
export const logOut = () => signOut(auth);

/** Verständliche Fehlermeldungen statt Firebase-Codes. */
export function explain(err) {
  const map = {
    "auth/invalid-credential": "E-Mail-Adresse oder Passwort stimmt nicht.",
    "auth/wrong-password": "E-Mail-Adresse oder Passwort stimmt nicht.",
    "auth/user-not-found": "E-Mail-Adresse oder Passwort stimmt nicht.",
    "auth/email-already-in-use": "Für diese E-Mail-Adresse gibt es schon ein Konto. Melde dich einfach an.",
    "auth/weak-password": "Das Passwort ist zu schwach – nimm mindestens 8 Zeichen.",
    "auth/invalid-email": "Das ist keine gültige E-Mail-Adresse.",
    "auth/missing-password": "Bitte gib dein Passwort ein.",
    "auth/too-many-requests": "Zu viele Versuche. Warte bitte kurz und probier es dann noch einmal.",
    "auth/popup-closed-by-user": "Das Google-Fenster wurde geschlossen, bevor die Anmeldung fertig war.",
    "auth/cancelled-popup-request": "Das Google-Fenster wurde geschlossen, bevor die Anmeldung fertig war.",
    "auth/popup-blocked": "Dein Browser hat das Google-Fenster blockiert. Erlaube Pop-ups für diese Seite.",
    "auth/network-request-failed": "Keine Verbindung. Bist du online?",
    "auth/operation-not-allowed": "Diese Anmeldemethode ist noch nicht freigeschaltet.",
    "auth/unauthorized-domain": "Diese Adresse ist für die Anmeldung noch nicht freigegeben.",
    "auth/requires-recent-login": "Bitte melde dich dafür noch einmal neu an.",
  };
  return map[err?.code] || "Da ist etwas schiefgegangen. Bitte versuch es noch einmal.";
}
