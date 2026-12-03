// Öffentliche Konfiguration von Orbit – dieselben Werte wie in open360/web/js/config.js.
// Diese Werte sind nicht geheim: Sie stehen in jeder Web-App im Browser.
// Geschützt werden die Daten durch die Firebase-Anmeldung und die Regeln in Supabase.

// Konten: Firebase Authentication
export const firebaseConfig = {
  apiKey: "",
  authDomain: "",
  projectId: "",
  appId: "",
};

// Nutzerdaten: Supabase (akzeptiert die Firebase-Anmeldung über „Third-Party Auth“)
export const supabaseConfig = {
  url: "",
  publishableKey: "",
};

// Größte Datei pro Upload. Im Supabase-Free-Tarif sind es 50 MB (Projekt-Einstellung „Upload file size limit“).
export const orbitConfig = {
  maxUploadMB: 50,
  trashDays: 30,
};
