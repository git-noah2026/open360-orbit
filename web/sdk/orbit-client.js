/**
 * Orbit-Client – so speichern Scribe, Grid, Stage und Folio ihre Dateien in Orbit.
 *
 * Orbit hat keinen eigenen Server: Metadaten und Regeln liegen in Supabase (Postgres-Funktionen
 * orbit_* mit Zeilenregeln), die Inhalte in Supabase Storage (Bucket „orbit“). Angemeldet wird über
 * Firebase; der Supabase-Client schickt das Firebase-ID-Token bei jeder Anfrage mit.
 *
 *   import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/+esm';
 *   import { Orbit } from '…/orbit/sdk/orbit-client.js';
 *
 *   const supabase = createClient(url, publishableKey, { accessToken: () => auth.currentUser?.getIdToken() ?? null });
 *   const orbit = new Orbit({ supabase });
 *
 *   const folder = await orbit.ensureFolder('Apps/Scribe');
 *   const doc = await orbit.upload(folder.id, 'Bericht.scribe', JSON.stringify(data), { app: 'scribe' });
 *   const { data, version } = await orbit.read(doc.id, { as: 'json' });
 *   try {
 *     await orbit.write(doc.id, JSON.stringify(next), { ifMatch: version });
 *   } catch (e) {
 *     if (e.code === 'version_conflict') { … jemand anderer war schneller: e.current … }
 *   }
 */

const BUCKET = 'orbit';

export class OrbitError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'OrbitError';
    this.code = code;
    Object.assign(this, details);
  }
}

const root = (id) => (id == null || id === 'root' ? null : id);

export class Orbit {
  /** @param {{ supabase: import('@supabase/supabase-js').SupabaseClient, bucket?: string }} opts */
  constructor({ supabase, bucket = BUCKET }) {
    if (!supabase) throw new Error('Orbit braucht einen Supabase-Client.');
    this.supabase = supabase;
    this.bucket = bucket;
    this._uid = null;
  }

  // ------------------------------------------------------------ intern

  async call(fn, args = {}) {
    const { data, error } = await this.supabase.rpc(fn, args);
    if (error) throw toOrbitError(error);
    return data;
  }

  get store() { return this.supabase.storage.from(this.bucket); }

  async uid() {
    if (!this._uid) this._uid = (await this.me()).uid;
    return this._uid;
  }

  /** Inhalt als neues, unveränderliches Objekt hochladen. Gibt die neue Versions-ID zurück. */
  async putObject(content, contentType) {
    const version = crypto.randomUUID();
    const path = `${await this.uid()}/${version}`;
    const { error } = await this.store.upload(path, content, { contentType: contentType || 'application/octet-stream', upsert: false });
    if (error) throw new OrbitError(/exceeded|too large|413/i.test(error.message) ? 'too_large' : 'upload_failed', uploadMessage(error));
    return { version, path };
  }

  async dropObjects(paths) {
    if (paths?.length) await this.store.remove(paths).catch(() => {});
  }

  /** RPC, das ein frisch hochgeladenes Objekt einträgt. Schlägt es fehl, wird das Objekt wieder gelöscht. */
  async commit(path, fn, args) {
    let result;
    try {
      result = await this.call(fn, args);
    } catch (err) {
      await this.dropObjects([path]);
      throw err;
    }
    await this.dropObjects(result.deleteObjects);
    return result.node;
  }

  // ------------------------------------------------------------ Konto

  /** { uid, rootId, usage: { used, quota } } */
  me() { return this.call('orbit_me'); }

  // ------------------------------------------------------------ Ordner & Dateien

  /** Knoten mit Pfad (Brotkrumen). 'root' = „Meine Dateien“. */
  get(id = 'root') { return this.call('orbit_get', { p_id: root(id) }); }

  /** { folder, items } */
  list(folderId = 'root') { return this.call('orbit_list', { p_folder: root(folderId) }); }

  createFolder(parentId, name, { onConflict = 'error' } = {}) {
    return this.call('orbit_create_folder', { p_parent: root(parentId), p_name: name, p_on_conflict: onConflict });
  }

  /** Ordnerpfad wie 'Apps/Scribe' holen und bei Bedarf anlegen. */
  ensureFolder(path) { return this.call('orbit_resolve_path', { p_path: path, p_create: true }); }

  /** Pfad auflösen, ohne etwas anzulegen (Fehler not_found, wenn er fehlt). */
  resolve(path) { return this.call('orbit_resolve_path', { p_path: path, p_create: false }); }

  /**
   * Neue Datei hochladen.
   * @param {string|Blob|ArrayBuffer|Uint8Array} content
   * @param {{ app?: string, mime?: string, meta?: object, onConflict?: 'rename'|'replace'|'error' }} [opts]
   */
  async upload(parentId, name, content, { app, mime, meta, onConflict = 'rename' } = {}) {
    const type = mime || (typeof Blob !== 'undefined' && content instanceof Blob && content.type) || (typeof content === 'string' ? 'text/plain' : '');
    const { version, path } = await this.putObject(content, type);
    return this.commit(path, 'orbit_create_file', {
      p_parent: root(parentId), p_name: name, p_version: version, p_app: app ?? null, p_meta: meta ?? null, p_on_conflict: onConflict,
    });
  }

  /**
   * Neue Version speichern. Mit ifMatch (Versions-ID vom Lesen) gibt es bei gleichzeitigen
   * Änderungen einen OrbitError mit code 'version_conflict' und .current (aktueller Stand).
   */
  async write(id, content, { ifMatch, mime } = {}) {
    const type = mime || (typeof Blob !== 'undefined' && content instanceof Blob && content.type) || '';
    const { version, path } = await this.putObject(content, type);
    return this.commit(path, 'orbit_commit_version', { p_id: id, p_version: version, p_if_match: ifMatch ?? null });
  }

  /**
   * Inhalt lesen. as: 'text' | 'json' | 'blob' | 'arrayBuffer'
   * @returns {Promise<{ data: any, version: string, type: string }>}
   */
  async read(id, { as = 'text', version } = {}) {
    const c = await this.call('orbit_content', { p_id: id, p_version: version ?? null });
    const { data, error } = await this.store.download(c.path);
    if (error) throw new OrbitError('download_failed', 'Die Datei konnte nicht geladen werden.');
    const body = as === 'json' ? JSON.parse(await data.text()) : as === 'blob' ? data : await data[as]();
    return { data: body, version: c.version, type: c.mime };
  }

  /** Zeitlich begrenzter Link zum Anzeigen oder Herunterladen (z. B. für <img src>). */
  async url(id, { version, download = false, expiresIn = 3600 } = {}) {
    const c = await this.call('orbit_content', { p_id: id, p_version: version ?? null });
    return this.signed(c, { download, expiresIn });
  }

  async signed(c, { download, expiresIn = 3600 }) {
    const { data, error } = await this.store.createSignedUrl(c.path, expiresIn, download ? { download: c.name } : undefined);
    if (error) throw new OrbitError('download_failed', 'Die Datei konnte nicht geladen werden.');
    return data.signedUrl;
  }

  /** Umbenennen, verschieben, meta (wird zusammengeführt; null löscht einen Schlüssel) oder app setzen. */
  update(id, patch) { return this.call('orbit_update', { p_id: id, p_patch: patch }); }
  rename(id, name) { return this.update(id, { name }); }
  move(id, parentId) { return this.update(id, { parentId: root(parentId) }); }

  /** In den Papierkorb. */
  trash(id) { return this.call('orbit_trash', { p_id: id }); }
  restore(id) { return this.call('orbit_restore', { p_id: id }); }
  listTrash() { return this.call('orbit_list_trash'); }
  async purge(id) { await this.dropObjects((await this.call('orbit_purge', { p_id: id })).deleteObjects); }
  async emptyTrash() { await this.dropObjects((await this.call('orbit_empty_trash')).deleteObjects); }

  versions(id) { return this.call('orbit_versions_of', { p_id: id }); }
  async restoreVersion(id, versionId) {
    const r = await this.call('orbit_restore_version', { p_id: id, p_version: versionId });
    await this.dropObjects(r.deleteObjects);
    return r.node;
  }

  search(q) { return this.call('orbit_search', { p_q: q }); }
  /** Zuletzt geänderte Dateien, optional nur einer App: recent({ app: 'scribe' }) */
  recent({ app, limit } = {}) { return this.call('orbit_recent', { p_app: app ?? null, p_limit: limit ?? 50 }); }

  // ------------------------------------------------------------ Freigaben

  shares(id) { return this.call('orbit_share_list', { p_id: id }); }
  share(id, { expiresInDays } = {}) { return this.call('orbit_share_create', { p_id: id, p_days: expiresInDays ?? null }); }
  unshare(token) { return this.call('orbit_share_revoke', { p_token: token }); }

  /** Ohne Anmeldung: Inhalt einer Freigabe (Ordnerinhalt oder Datei). */
  publicView(token, nodeId) { return this.call('orbit_public_view', { p_token: token, p_node: nodeId ?? null }); }
  async publicUrl(token, nodeId, { download = false } = {}) {
    const c = await this.call('orbit_public_content', { p_token: token, p_node: nodeId ?? null });
    return this.signed(c, { download });
  }

  // ------------------------------------------------------------ Synchronisation

  /** Änderungen seit cursor. Ohne cursor: nur den aktuellen Stand holen. */
  changes(since, { limit } = {}) { return this.call('orbit_changes_since', { p_since: since ?? null, p_limit: limit ?? 500 }); }

  /**
   * Live-Änderungen über Supabase Realtime. Gibt eine Funktion zum Beenden zurück.
   *   const stop = await orbit.subscribe((change) => …);
   */
  async subscribe(onChange) {
    const uid = await this.uid();
    const channel = this.supabase
      .channel(`orbit-changes-${uid}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'orbit_changes', filter: `owner_id=eq.${uid}` }, ({ new: c }) => {
        onChange({ seq: c.seq, nodeId: c.node_id, parentId: c.parent_id, action: c.action, at: Date.parse(c.at) });
      })
      .subscribe();
    return () => this.supabase.removeChannel(channel);
  }
}

function toOrbitError(error) {
  const hint = error.hint || '';
  const code = hint.startsWith('orbit:') ? hint.slice(6) : error.code === 'PGRST202' ? 'not_deployed' : 'error';
  let details = {};
  if (error.details) { try { details = JSON.parse(error.details); } catch { /* kein JSON */ } }
  const message = code === 'error' ? 'Orbit ist gerade nicht erreichbar.' : code === 'not_deployed' ? 'Orbit ist in Supabase noch nicht eingerichtet.' : error.message;
  return new OrbitError(code, message, details);
}

function uploadMessage(error) {
  if (/exceeded|too large|413/i.test(error.message)) return 'Die Datei ist zu groß.';
  if (/row-level security|unauthori|403/i.test(error.message)) return 'Hochladen nicht erlaubt – bitte neu anmelden.';
  return 'Hochladen fehlgeschlagen.';
}

export default Orbit;
