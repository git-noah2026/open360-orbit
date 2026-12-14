# Orbit – Cloud-Speicher von Open360

Orbit speichert Dateien und alles, was die anderen Open360-Apps (Scribe, Grid, Stage, Folio) erzeugen.

- **Konten:** Firebase Authentication – dasselbe Open360-Konto wie auf der Website.
- **Daten:** Supabase. Metadaten und alle Regeln in Postgres (`supabase/migrations/20261203100000_orbit.sql`),
  Inhalte im Storage-Bucket `orbit`. Supabase prüft das Firebase-ID-Token selbst („Third-Party Auth“).
- **Kein eigener Server.** `web/` ist eine statische Seite. Live unter https://orbit-360.andrerer.org
  (Cloudflare Worker `open360-orbit`, deployt per Cloudflare Workers Builds automatisch bei jedem Push auf `main`).

```
npm start      # Weboberfläche lokal auf http://localhost:4360
npm test       # Migration + SDK gegen echtes Postgres (PGlite) – Start dauert ein bis zwei Minuten
```

## Aufbau

```
web/
  index.html, app.css, app.js   Weboberfläche (Dateien, Zuletzt, Papierkorb, Freigaben, Vorschau)
  auth.js                       Firebase-Anmeldung (E-Mail/Passwort, Google, Passwort vergessen)
  config.js                     Firebase- und Supabase-Werte (öffentlich, wie auf der Website)
  sdk/orbit-client.js           SDK für die anderen Apps
../supabase/migrations/…_orbit.sql   Tabellen, Zeilenregeln, Funktionen, Storage-Bucket und -Regeln
test/                           PGlite-Tests mit nachgebautem auth.jwt() und storage.objects
```

## Wie gespeichert wird

1. Der Browser lädt den Inhalt als neues Objekt nach `orbit/<firebase-uid>/<zufällige-uuid>` hoch.
   Storage-Regel: nur in den eigenen Ordner.
2. Dann ruft er `orbit_create_file` bzw. `orbit_commit_version` auf. Die Funktion liest Größe und Typ aus
   `storage.objects` (nicht vom Browser), prüft Konflikt (`ifMatch`) und Speicherplatz und trägt die Version ein.
3. Liefert eine Funktion `deleteObjects` zurück (alte Versionen, endgültig Gelöschtes), entfernt das SDK diese Objekte.
   Objekte, auf die noch eine Version zeigt, lassen sich per Storage-Regel gar nicht löschen.

Tabellen sind für den Browser nur lesbar (nur eigene Zeilen). Alle Änderungen laufen über die `orbit_*`-Funktionen.
Freigabelinks (`?s=<token>`) funktionieren ohne Anmeldung: `orbit_public_view` zeigt den Inhalt, und die
Storage-Regel `orbit_object_shared` erlaubt das Lesen der aktuellen Version, solange die Freigabe gilt.

## Für App-Entwickler

```js
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/+esm';
import { Orbit } from '…/orbit/sdk/orbit-client.js';

const supabase = createClient(url, publishableKey, { accessToken: () => auth.currentUser?.getIdToken() ?? null });
const orbit = new Orbit({ supabase });

const folder = await orbit.ensureFolder('Apps/Scribe');
const doc = await orbit.upload(folder.id, 'Bericht.scribe', JSON.stringify(data), { meta: { title: 'Bericht' } });

const { data, version } = await orbit.read(doc.id, { as: 'json' });
await orbit.write(doc.id, JSON.stringify(next), { ifMatch: version }); // OrbitError code 'version_conflict', wenn jemand schneller war
await orbit.recent({ app: 'scribe' });
const stop = await orbit.subscribe((change) => …);                     // Live über Supabase Realtime
```

Weitere Methoden: `list`, `get`, `createFolder`, `resolve`, `url` (signierter Link), `rename`, `move`, `update` (meta/app),
`trash`, `restore`, `listTrash`, `purge`, `emptyTrash`, `versions`, `restoreVersion`, `search`, `shares`, `share`, `unshare`,
`publicView`, `publicUrl`, `changes`. Fehler sind `OrbitError` mit `code` (z. B. `not_found`, `name_taken`, `quota_exceeded`).

Jedes Speichern erzeugt eine Version (die letzten 50 bleiben). Speicherplatz je Tarif aus `profiles.plan`:
free 15 GB, plus 200 GB, team 1 TB (wie auf der Website).

## Einrichten

1. Firebase- und Supabase-Projekt anlegen, in Supabase „Third-Party Auth → Firebase“ aktivieren.
2. Migrationen einspielen (`supabase db push`); vorher in `…_profiles.sql` `__FIREBASE_PROJECT_ID__` ersetzen.
3. Werte in `web/config.js` eintragen (dieselben wie in `open360/web/js/config.js`).
4. In Firebase die Domain, auf der Orbit läuft, unter „Authorized domains“ eintragen.

## Noch offen

- Upload-Grenze: Im Supabase-Free-Tarif max. 50 MB pro Datei (`maxUploadMB` in `config.js`). Für große Dateien
  später resumable Uploads (TUS) einbauen – die bringen auch eine Fortschrittsanzeige.
- Der Papierkorb wird noch nicht automatisch nach 30 Tagen geleert, und abgebrochene Uploads (Objekte ohne
  Version) werden nicht aufgeräumt. Beides braucht einen geplanten Job (Edge Function mit Service-Role).
- Speicherplatz wird zweimal geprüft: beim Hochladen (Storage-Regel zählt alles im eigenen Ordner, auch
  noch nicht eingetragene Uploads) und beim Eintragen der Version. Der Bucket nimmt höchstens 50 MB pro Datei.
  Verwaiste Uploads (ohne Version, älter als 24 h) räumt erst der geplante Job oben weg.
