// Öffentliche Konfiguration von Orbit – dieselben Werte wie in open360/web/js/config.js.
// Diese Werte sind nicht geheim: Sie stehen in jeder Web-App im Browser.
// Geschützt werden die Daten durch die Firebase-Anmeldung und die Regeln in Supabase.

// Konten: Firebase Authentication
export const firebaseConfig = {
  apiKey: "AIzaSyBIgKq_75U8rxHlmEXQqU27BmEQX6KPlyo",
  authDomain: "open360-andrerer.firebaseapp.com",
  projectId: "open360-andrerer",
  appId: "1:716630219408:web:ae4ee2aa552b8000afd615",
};

// Nutzerdaten: Supabase (akzeptiert die Firebase-Anmeldung über „Third-Party Auth“)
export const supabaseConfig = {
  url: "https://ellotxqcmifycogifqth.supabase.co",
  publishableKey: "sb_publishable_sWGIXy2mZlC20dgadFXr2w_fAbwu-Zd",
};

// Größte Datei pro Upload. Im Supabase-Free-Tarif sind es 50 MB (Projekt-Einstellung „Upload file size limit“).
export const orbitConfig = {
  maxUploadMB: 50,
  trashDays: 30,
};
