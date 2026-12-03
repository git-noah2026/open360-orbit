// Orbit – Weboberfläche. Vanilla JS. Konten über Firebase, Daten über Supabase (via Orbit-SDK).
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/+esm';
import { Orbit } from './sdk/orbit-client.js';
import * as account from './auth.js';
import { orbitConfig, supabaseConfig } from './config.js';

const supabase = account.configured && supabaseConfig.url && supabaseConfig.publishableKey
  ? createClient(supabaseConfig.url, supabaseConfig.publishableKey, {
    accessToken: async () => (account.auth.currentUser ? account.auth.currentUser.getIdToken() : null),
  })
  : null;
const orbit = supabase ? new Orbit({ supabase }) : null;
const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const icon = (id, cls = 'icon') => `<svg class="${cls}" aria-hidden="true"><use href="#${id}"/></svg>`;
const isMobile = () => matchMedia('(max-width: 860px)').matches;

const state = {
  user: null,
  usage: null,
  config: { maxUpload: orbitConfig.maxUploadMB * 1024 * 1024, trashDays: orbitConfig.trashDays },
  route: null,
  folder: null,
  items: null,
  selected: new Set(),
  anchor: null,
  sorts: { folder: { key: 'name', dir: 1 }, recent: { key: 'date', dir: -1 }, search: { key: 'date', dir: -1 }, trash: { key: 'date', dir: -1 } },
};

// =====================================================================
// Formatierung
// =====================================================================

const nf = new Intl.NumberFormat('de-AT', { maximumFractionDigits: 1 });
function bytes(n) {
  if (n == null) return '—';
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n;
  let i = -1;
  do { v /= 1024; i++; } while (v >= 1024 && i < units.length - 1);
  return `${nf.format(v)} ${units[i]}`;
}

const timeFmt = new Intl.DateTimeFormat('de-AT', { hour: '2-digit', minute: '2-digit' });
const dayFmt = new Intl.DateTimeFormat('de-AT', { day: 'numeric', month: 'short' });
const fullFmt = new Intl.DateTimeFormat('de-AT', { day: 'numeric', month: 'short', year: 'numeric' });
const longFmt = new Intl.DateTimeFormat('de-AT', { dateStyle: 'long', timeStyle: 'short' });
function when(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  const diff = (Date.now() - ts) / 1000;
  if (diff < 60) return 'gerade eben';
  if (diff < 3600) return `vor ${Math.floor(diff / 60)} Min.`;
  const today = new Date(); today.setHours(0, 0, 0, 0);
  if (d >= today) return `heute, ${timeFmt.format(d)}`;
  if (d >= new Date(today - 86400e3)) return `gestern, ${timeFmt.format(d)}`;
  if (d.getFullYear() === today.getFullYear()) return dayFmt.format(d);
  return fullFmt.format(d);
}

const KIND_LABEL = {
  scribe: 'Scribe-Dokument', grid: 'Grid-Tabelle', stage: 'Stage-Präsentation', folio: 'Folio-Notizbuch',
  image: 'Bild', pdf: 'PDF', video: 'Video', audio: 'Audio', zip: 'Archiv', file: 'Datei', folder: 'Ordner',
};
function kindOf(n) {
  if (n.kind === 'folder') return 'folder';
  if (n.app) return n.app;
  const m = n.mime || '';
  if (m.startsWith('image/')) return 'image';
  if (m === 'application/pdf') return 'pdf';
  if (m.startsWith('video/')) return 'video';
  if (m.startsWith('audio/')) return 'audio';
  if (/zip|x-7z|x-rar|gzip|x-tar/.test(m)) return 'zip';
  return 'file';
}
const glyph = (n, cls = 'glyph') => { const k = kindOf(n); return `<svg class="${cls} c-${k}" aria-hidden="true"><use href="#g-${k}"/></svg>`; };
const initials = (name) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '?';
const countLabel = (c) => (c === 1 ? '1 Element' : `${c ?? 0} Elemente`);

// =====================================================================
// Toasts, Dialoge, Menüs
// =====================================================================

function toast(message, { action, error = false, ms = 5000 } = {}) {
  const el = document.createElement('div');
  el.className = `toast${error ? ' err' : ''}`;
  el.innerHTML = `<span>${esc(message)}</span>${action ? `<button type="button">${esc(action.label)}</button>` : ''}`;
  if (action) el.querySelector('button').onclick = () => { el.remove(); action.fn(); };
  $('#toasts').append(el);
  setTimeout(() => el.remove(), ms);
}

/** Aktionen ausführen und Fehler als Toast melden. */
async function run(fn) {
  try {
    return await fn();
  } catch (err) {
    if (err?.code === 'unauthenticated') return account.logOut();
    toast(err?.message || 'Da ist etwas schiefgelaufen.', { error: true });
    return undefined;
  }
}

const dialog = $('#dialog');
function openDialog(html, onSubmit) {
  return new Promise((resolve) => {
    dialog.innerHTML = `<form method="dialog">${html}</form>`;
    const form = $('form', dialog);
    let result = null;
    form.addEventListener('submit', async (e) => {
      if (e.submitter?.value === 'cancel') return;
      e.preventDefault();
      const value = await onSubmit(form);
      if (value === false) return;
      result = value;
      dialog.close();
    });
    dialog.addEventListener('close', () => resolve(result), { once: true });
    dialog.showModal();
    const first = $('input', form);
    if (first) { first.focus(); first.select?.(); }
  });
}

function promptDialog({ title, label, value = '', ok = 'Speichern', selectStem = false }) {
  const p = openDialog(`
    <h3>${esc(title)}</h3>
    <div class="field"><label for="dlg-in">${esc(label)}</label><input id="dlg-in" class="input" name="v" value="${esc(value)}" autocomplete="off" required maxlength="255"></div>
    <div class="row"><button class="btn btn-ghost" value="cancel" formnovalidate>Abbrechen</button><button class="btn btn-ink">${esc(ok)}</button></div>`,
  (form) => form.v.value.trim() || false);
  if (selectStem) {
    const input = $('#dlg-in');
    const dot = value.lastIndexOf('.');
    if (dot > 0) input.setSelectionRange(0, dot);
  }
  return p;
}

function confirmDialog({ title, text, ok = 'OK', danger = false }) {
  return openDialog(`
    <h3>${esc(title)}</h3><p>${esc(text)}</p>
    <div class="row"><button class="btn btn-ghost" value="cancel" formnovalidate>Abbrechen</button><button class="btn ${danger ? 'btn-danger' : 'btn-ink'}">${esc(ok)}</button></div>`,
  () => true);
}

/** Ordnerauswahl zum Verschieben. Gibt die Ziel-ID zurück. */
async function moveDialog(ids) {
  let current = state.route.view === 'folder' ? state.folder?.id : state.user.rootId;
  const moving = new Set(ids);
  const draw = async () => {
    const box = $('#picker');
    box.innerHTML = '<div class="none"><div class="spinner"></div></div>';
    const { folder, items } = await orbit.list(current);
    const folders = items.filter((i) => i.kind === 'folder');
    const up = folder.path.length > 1 ? folder.path[folder.path.length - 2] : null;
    box.innerHTML = `
      <div class="picker-head">${up ? `<button type="button" class="icon-btn" data-go="${esc(up.id)}" title="Zurück zu ${esc(up.name)}" style="transform:rotate(180deg)">${icon('i-chev')}</button>` : ''}
        <b>${esc(folder.name)}</b></div>
      <ul>${folders.map((f) => `<li><button type="button" data-go="${esc(f.id)}" ${moving.has(f.id) ? 'disabled' : ''}>${glyph(f)}${esc(f.name)}${icon('i-chev')}</button></li>`).join('')
        || '<li class="none">Keine Unterordner</li>'}</ul>`;
    const parents = new Set(ids.map((id) => state.items?.find((i) => i.id === id)?.parentId));
    $('#move-ok').disabled = parents.size === 1 && parents.has(folder.id);
    $('#move-ok').textContent = `Nach „${folder.name}“ verschieben`;
  };
  const p = openDialog(`
    <h3>${ids.length === 1 ? 'Verschieben' : `${ids.length} Elemente verschieben`}</h3>
    <div class="picker" id="picker"></div>
    <div class="row"><button class="btn btn-ghost" value="cancel" formnovalidate>Abbrechen</button><button class="btn btn-ink" id="move-ok">Hierher verschieben</button></div>`,
  () => current);
  $('#picker').addEventListener('click', (e) => {
    const b = e.target.closest('[data-go]');
    if (b && !b.disabled) { current = b.dataset.go; run(draw); }
  });
  await run(draw);
  return p;
}

const menu = $('#menu');
function openMenu(x, y, entries) {
  menu.innerHTML = entries.map((e, i) => (e === '-' ? '<hr>'
    : `<button type="button" role="menuitem" data-i="${i}" class="${e.danger ? 'danger' : ''}">${icon(e.icon)}${esc(e.label)}${e.kbd ? `<kbd>${e.kbd}</kbd>` : ''}</button>`)).join('');
  menu.hidden = false;
  const r = menu.getBoundingClientRect();
  menu.style.left = `${Math.min(x, innerWidth - r.width - 8)}px`;
  menu.style.top = `${Math.min(y, innerHeight - r.height - 8)}px`;
  menu.onclick = (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    closeMenu();
    entries[+b.dataset.i].fn();
  };
  $('button', menu)?.focus();
}
function closeMenu() { menu.hidden = true; }
document.addEventListener('pointerdown', (e) => { if (!menu.hidden && !menu.contains(e.target)) closeMenu(); });
addEventListener('blur', closeMenu);

// =====================================================================
// Anmeldung
// =====================================================================

const AUTH_SIDE = `
    <section class="auth-side">
      <a class="brand" href="./">${icon('g-orbit', 'glyph c-orbit')}Orbit <small>Open360</small></a>
      <div>
        <h1>Alles an einem Ort. <em>Auf jedem Gerät.</em></h1>
        <p>Orbit ist der Speicher hinter Open360: Dateien, Dokumente aus Scribe, Tabellen aus Grid, Präsentationen aus Stage und Notizbücher aus Folio, mit Versionen und Freigabelinks.</p>
      </div>
      <small>Ein Konto für alle Open360-Apps</small>
      <svg class="orbits" viewBox="0 0 620 620" aria-hidden="true">
        <g><ellipse cx="310" cy="310" rx="300" ry="300"/><circle class="planet" cx="310" cy="10" r="5"/></g>
        <g><ellipse cx="310" cy="310" rx="200" ry="200"/><circle class="planet" cx="510" cy="310" r="7"/></g>
        <ellipse cx="310" cy="310" rx="100" ry="100"/>
      </svg>
    </section>`;

function renderAuth(mode = 'login') {
  const reg = mode === 'register';
  const reset = mode === 'reset';
  document.title = reg ? 'Konto anlegen – Orbit' : reset ? 'Passwort zurücksetzen – Orbit' : 'Anmelden – Orbit';
  $('#app').innerHTML = `
  <div class="auth">${AUTH_SIDE}
    <main class="auth-main">
      <form class="auth-card" id="auth-form" novalidate>
        <h2>${reg ? 'Open360-Konto anlegen' : reset ? 'Passwort zurücksetzen' : 'Willkommen zurück'}</h2>
        ${reset ? '<p class="muted">Wir schicken dir einen Link, mit dem du ein neues Passwort setzen kannst.</p>' : ''}
        ${reg ? '<div class="field"><label for="f-name">Name</label><input class="input" id="f-name" name="name" autocomplete="name" required></div>' : ''}
        <div class="field"><label for="f-email">E-Mail</label><input class="input" id="f-email" name="email" type="email" autocomplete="email" required></div>
        ${reset ? '' : `<div class="field"><label for="f-pw">Passwort</label><input class="input" id="f-pw" name="password" type="password" autocomplete="${reg ? 'new-password' : 'current-password'}" required>
          ${reg ? '<span class="muted" style="font-size:12.5px">Mindestens 8 Zeichen.</span>' : '<button type="button" class="linkish" data-mode="reset">Passwort vergessen?</button>'}</div>`}
        <p class="form-error" id="auth-error" role="alert"></p>
        <button class="btn btn-ink btn-block" style="height:46px">${reg ? 'Konto anlegen' : reset ? 'Link schicken' : 'Anmelden'}</button>
        ${reset ? '' : `<div class="or"><span>oder</span></div>
        <button type="button" class="btn btn-line btn-block" id="auth-google" style="height:46px">${GOOGLE}Mit Google ${reg ? 'registrieren' : 'anmelden'}</button>`}
        <p class="switch">${reg ? 'Schon ein Konto?' : reset ? 'Doch wieder eingefallen?' : 'Neu bei Open360?'}
          <button type="button" data-mode="${reg || reset ? 'login' : 'register'}">${reg || reset ? 'Anmelden' : 'Konto anlegen'}</button></p>
      </form>
    </main>
  </div>`;
  $$('[data-mode]').forEach((b) => b.addEventListener('click', () => renderAuth(b.dataset.mode)));
  const fail = (err) => { $('#auth-error').textContent = account.explain(err); };
  $('#auth-google')?.addEventListener('click', () => account.signInWithGoogle().catch(fail));
  $('#auth-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    const btn = $('button.btn-ink', f);
    btn.disabled = true;
    $('#auth-error').textContent = '';
    try {
      if (reset) {
        await account.resetPassword(f.email.value.trim());
        toast('Falls es ein Konto gibt, ist der Link unterwegs.');
        return renderAuth('login');
      }
      if (reg) await account.register(f.name.value.trim(), f.email.value.trim(), f.password.value);
      else await account.signIn(f.email.value.trim(), f.password.value);
      // weiter geht es über account.watchUser → start()
    } catch (err) {
      fail(err);
      btn.disabled = false;
    }
  });
  $(reg ? '#f-name' : '#f-email').focus();
}

const GOOGLE = '<svg class="icon" viewBox="0 0 18 18" aria-hidden="true"><path fill="#4285F4" d="M17.6 9.2c0-.6-.1-1.2-.2-1.7H9v3.3h4.8a4.1 4.1 0 0 1-1.8 2.7v2.2h2.9c1.7-1.6 2.7-3.9 2.7-6.5z"/><path fill="#34A853" d="M9 18c2.4 0 4.5-.8 6-2.2l-2.9-2.2c-.8.5-1.8.9-3.1.9-2.4 0-4.4-1.6-5.1-3.7H.9v2.3A9 9 0 0 0 9 18z"/><path fill="#FBBC05" d="M3.9 10.8a5.4 5.4 0 0 1 0-3.5V5H.9a9 9 0 0 0 0 8.1z"/><path fill="#EA4335" d="M9 3.6c1.3 0 2.5.5 3.5 1.4l2.6-2.6A9 9 0 0 0 .9 5l3 2.3C4.6 5.2 6.6 3.6 9 3.6z"/></svg>';

function renderSetup() {
  document.title = 'Orbit einrichten';
  $('#app').innerHTML = `<div class="auth">${AUTH_SIDE}
    <main class="auth-main"><div class="auth-card">
      <h2>Orbit ist noch nicht verbunden</h2>
      <p class="muted">Trag in <code>web/config.js</code> die Firebase-Konfiguration und die Supabase-Adresse samt Publishable Key ein (dieselben Werte wie auf der Open360-Website) und spiel die Migration <code>supabase/migrations/…_orbit.sql</code> ein.</p>
    </div></main></div>`;
}

// =====================================================================
// Hauptansicht
// =====================================================================

function renderShell() {
  $('#app').innerHTML = `
  <div class="shell" id="shell">
    <aside class="side" id="side">
      <a class="brand" href="#/">${icon('g-orbit', 'glyph c-orbit')}Orbit</a>
      <div class="side-actions">
        <button class="btn btn-orbit" id="btn-upload">${icon('i-upload')}Hochladen</button>
        <button class="btn btn-line" id="btn-folder" title="Neuer Ordner" aria-label="Neuer Ordner">${icon('i-plus')}</button>
        <input type="file" id="file-input" multiple hidden>
      </div>
      <nav class="nav" id="nav">
        <a href="#/" data-nav="folder" data-drop="root">${icon('i-home')}Meine Dateien</a>
        <a href="#/recent" data-nav="recent">${icon('i-clock')}Zuletzt</a>
        <a href="#/trash" data-nav="trash">${icon('i-trash')}Papierkorb</a>
      </nav>
      <div class="side-foot">
        <div class="quota" id="quota"></div>
        <div class="me">
          <span class="avatar">${esc(initials(state.user.name))}</span>
          <span class="me-text"><b>${esc(state.user.name)}</b><span>${esc(state.user.email)}</span></span>
          <button class="icon-btn" id="btn-logout" title="Abmelden" aria-label="Abmelden">${icon('i-close')}</button>
        </div>
      </div>
    </aside>
    <section class="main">
      <div class="topbar">
        <button class="icon-btn menu-btn" id="btn-menu" aria-label="Menü">${icon('i-menu')}</button>
        <form class="search" id="search" role="search">
          ${icon('i-search')}<input class="input" type="search" name="q" placeholder="In Orbit suchen" aria-label="Suchen" autocomplete="off">
        </form>
      </div>
      <div id="view" class="view"></div>
    </section>
    <aside class="details" id="details" hidden></aside>
  </div>`;

  $('#btn-upload').onclick = () => $('#file-input').click();
  $('#file-input').onchange = (e) => {
    uploadFiles([...e.target.files].map((file) => ({ file, dir: '' })), currentFolderId());
    e.target.value = '';
  };
  $('#btn-folder').onclick = newFolder;
  $('#btn-logout').onclick = () => run(async () => { await account.logOut(); location.hash = ''; });
  $('#btn-menu').onclick = () => $('#side').classList.toggle('open');
  $('#nav').addEventListener('click', () => $('#side').classList.remove('open'));
  let t;
  $('#search').addEventListener('input', (e) => {
    clearTimeout(t);
    t = setTimeout(() => {
      const q = e.target.value.trim();
      if (q) location.hash = `#/search/${encodeURIComponent(q)}`;
      else if (state.route?.view === 'search') history.back();
    }, 250);
  });
  $('#search').addEventListener('submit', (e) => e.preventDefault());
  bindListEvents();
  bindDrops();
}

function renderQuota() {
  const { used, quota } = state.usage || {};
  if (quota == null) return;
  const pct = Math.min(100, (used / quota) * 100);
  $('#quota').innerHTML = `
    <div class="quota-bar" role="progressbar" aria-valuenow="${Math.round(pct)}" aria-valuemin="0" aria-valuemax="100" aria-label="Speicher belegt"><i class="${pct > 95 ? 'full' : pct > 80 ? 'warn' : ''}" style="width:${Math.max(pct, used ? 1.5 : 0)}%"></i></div>
    <span><b>${bytes(used)}</b> <span class="muted">von ${bytes(quota)} belegt</span></span>`;
}

async function refreshUsage() {
  const me = await orbit.me();
  state.usage = me.usage;
  renderQuota();
}

function parseRoute() {
  const parts = (location.hash.slice(1) || '/').split('/').filter(Boolean);
  if (parts[0] === 'f' && parts[1]) return { view: 'folder', id: parts[1] };
  if (parts[0] === 'recent') return { view: 'recent' };
  if (parts[0] === 'trash') return { view: 'trash' };
  if (parts[0] === 'search') return { view: 'search', q: decodeURIComponent(parts.slice(1).join('/')) };
  return { view: 'folder', id: 'root' };
}

const currentFolderId = () => (state.route?.view === 'folder' && state.folder?.id) || state.user.rootId;
const folderHref = (id) => (id === state.user.rootId ? '#/' : `#/f/${id}`);
const byId = (id) => state.items?.find((i) => i.id === id);
const selectedNodes = () => [...state.selected].map(byId).filter(Boolean);

let loadSeq = 0;
async function load() {
  const route = parseRoute();
  const seq = ++loadSeq;
  const same = JSON.stringify(route) === JSON.stringify(state.route);
  state.route = route;
  if (!same) {
    state.selected.clear();
    state.items = null;
    state.folder = null;
    renderView();
    renderDetails();
  }
  $$('#nav a').forEach((a) => a.classList.toggle('on', a.dataset.nav === route.view));
  if (route.view !== 'search' && $('#search input')) $('#search input').value = '';
  try {
    let items;
    if (route.view === 'folder') {
      const r = await orbit.list(route.id);
      if (seq !== loadSeq) return;
      state.folder = r.folder;
      items = r.items;
    } else if (route.view === 'recent') items = await orbit.recent();
    else if (route.view === 'trash') items = await orbit.listTrash();
    else items = await orbit.search(route.q);
    if (seq !== loadSeq) return;
    state.items = items;
    for (const id of state.selected) if (!byId(id)) state.selected.delete(id);
    renderView();
    renderDetails();
  } catch (err) {
    if (seq !== loadSeq) return;
    if (err.code === 'not_found' && route.view === 'folder') {
      toast('Diesen Ordner gibt es nicht mehr.');
      location.hash = '#/';
    } else if (err.code === 'unauthenticated') account.logOut();
    else toast(err.message, { error: true });
  }
}

function viewTitle() {
  const r = state.route;
  if (r.view === 'folder') return state.folder?.name ?? '';
  if (r.view === 'recent') return 'Zuletzt geändert';
  if (r.view === 'trash') return 'Papierkorb';
  return `Suche: „${r.q}“`;
}

function sorted(items) {
  const { key, dir } = state.sorts[state.route.view];
  const dateOf = (n) => (state.route.view === 'trash' ? n.trashedAt : n.updatedAt);
  const sizeOf = (n) => (n.kind === 'folder' ? -1 : n.size);
  return [...items].sort((a, b) => {
    if (a.kind !== b.kind && key === 'name') return a.kind === 'folder' ? -1 : 1;
    let r = 0;
    if (key === 'name') r = a.name.localeCompare(b.name, 'de', { numeric: true, sensitivity: 'base' });
    else if (key === 'date') r = dateOf(a) - dateOf(b);
    else r = sizeOf(a) - sizeOf(b);
    return r * dir || a.name.localeCompare(b.name, 'de');
  });
}

function renderView() {
  const r = state.route;
  const view = $('#view');
  document.title = viewTitle() ? `${viewTitle()} – Orbit` : 'Orbit';

  const crumbs = r.view === 'folder' && state.folder
    ? state.folder.path.slice(0, -1).map((p) => `<a href="${folderHref(p.id)}" data-drop="${esc(p.id)}">${esc(p.name)}</a>${icon('i-chev')}`).join('')
    : '';
  const headActions = r.view === 'trash' && state.items?.length
    ? '<button class="btn btn-line btn-sm" id="btn-empty">Papierkorb leeren</button>'
    : '';

  let body;
  if (!state.items) body = '<div class="loading"><div class="spinner"></div></div>';
  else if (!state.items.length) body = emptyState();
  else body = table();

  const sel = selectedNodes();
  view.innerHTML = `
    <header class="head">
      <div style="min-width:0">${crumbs ? `<nav class="crumbs" aria-label="Pfad">${crumbs}</nav>` : ''}<h1 class="title">${esc(viewTitle())}</h1></div>
      <div class="head-actions">${headActions}</div>
    </header>
    ${sel.length > 1 ? selbar(sel) : ''}
    <div class="list-wrap" id="list">${body}</div>`;
  $('#btn-empty')?.addEventListener('click', emptyTrash);
}

function emptyState() {
  const r = state.route;
  if (r.view === 'trash') return `<div class="empty">${icon('i-trash', 'glyph lg')}<h3>Der Papierkorb ist leer</h3><p>Gelöschtes bleibt hier ${state.config.trashDays ?? 30} Tage, bevor es endgültig verschwindet.</p></div>`;
  if (r.view === 'recent') return `<div class="empty">${icon('i-clock', 'glyph lg')}<h3>Noch nichts geändert</h3><p>Hier erscheinen Dateien, an denen du zuletzt gearbeitet hast.</p></div>`;
  if (r.view === 'search') return `<div class="empty">${icon('i-search', 'glyph lg')}<h3>Nichts gefunden</h3><p>Kein Name enthält „${esc(r.q)}“.</p></div>`;
  return `<div class="empty">${icon('g-orbit', 'glyph xl c-orbit')}<h3>${state.folder?.path.length > 1 ? 'Dieser Ordner ist leer' : 'Hier beginnt dein Orbit'}</h3>
    <p>Zieh Dateien oder ganze Ordner hierher, oder lade sie hoch.</p>
    <button class="btn btn-ink" id="empty-upload">${icon('i-upload')}Dateien hochladen</button></div>`;
}

function table() {
  const r = state.route;
  const { key, dir } = state.sorts[r.view];
  const th = (k, label, cls) => `<th class="${cls}" aria-sort="${key === k ? (dir > 0 ? 'ascending' : 'descending') : 'none'}"><button type="button" data-sort="${k}">${label}${key === k ? `<span class="arrow">${dir > 0 ? '↑' : '↓'}</span>` : ''}</button></th>`;
  const rows = sorted(state.items).map((n) => {
    const sub = r.view === 'folder' ? '' : r.view === 'trash' ? `aus ${n.parentName ?? '—'}` : (n.parentName ?? '');
    const date = r.view === 'trash' ? n.trashedAt : n.updatedAt;
    return `<tr data-id="${esc(n.id)}" class="${state.selected.has(n.id) ? 'sel' : ''}" draggable="${r.view !== 'trash'}" ${n.kind === 'folder' && r.view !== 'trash' ? `data-drop="${esc(n.id)}"` : ''} aria-selected="${state.selected.has(n.id)}">
      <td><div class="name-cell">${glyph(n)}<span class="stack"><span class="nm">${esc(n.name)}</span>${sub ? `<span class="sub">${esc(sub)}</span>` : ''}</span></div></td>
      <td class="col-date" title="${esc(longFmt.format(date))}">${when(date)}</td>
      <td class="col-size size">${n.kind === 'folder' ? `<span class="muted">${countLabel(n.childCount)}</span>` : bytes(n.size)}</td>
      <td class="col-act"><button type="button" class="icon-btn act" data-menu aria-label="Aktionen für ${esc(n.name)}">${icon('i-dots')}</button></td>
    </tr>`;
  }).join('');
  return `<table class="files">
    <thead><tr>${th('name', 'Name', 'col-name')}${th('date', r.view === 'trash' ? 'Gelöscht' : 'Geändert', 'col-date')}${th('size', 'Größe', 'col-size')}<th class="col-act"><span class="sr">Aktionen</span></th></tr></thead>
    <tbody>${rows}</tbody></table>`;
}

function selbar(sel) {
  const trash = state.route.view === 'trash';
  return `<div class="selbar"><b>${sel.length} ausgewählt</b><span class="spacer"></span>
    ${trash
    ? `<button class="btn btn-ghost btn-sm" data-bulk="restore">${icon('i-history')}Wiederherstellen</button><button class="btn btn-ghost btn-sm" data-bulk="purge">${icon('i-trash')}Endgültig löschen</button>`
    : `<button class="btn btn-ghost btn-sm" data-bulk="move">${icon('i-move')}Verschieben</button><button class="btn btn-ghost btn-sm" data-bulk="trash">${icon('i-trash')}Löschen</button>`}
    <button class="icon-btn" data-bulk="clear" aria-label="Auswahl aufheben" style="color:inherit">${icon('i-close')}</button></div>`;
}

function select(ids, { anchor } = {}) {
  state.selected = new Set(ids);
  if (anchor !== undefined) state.anchor = anchor;
  $$('#list tbody tr').forEach((tr) => {
    const on = state.selected.has(tr.dataset.id);
    tr.classList.toggle('sel', on);
    tr.setAttribute('aria-selected', on);
  });
  const hadBar = !!$('.selbar');
  if (hadBar !== state.selected.size > 1 || state.selected.size > 1) {
    $('.selbar')?.remove();
    if (state.selected.size > 1) $('#list').insertAdjacentHTML('beforebegin', selbar(selectedNodes()));
  }
  renderDetails();
}

function orderedIds() { return $$('#list tbody tr').map((tr) => tr.dataset.id); }

function bindListEvents() {
  const view = $('#view');

  view.addEventListener('click', (e) => {
    const sortBtn = e.target.closest('[data-sort]');
    if (sortBtn) {
      const s = state.sorts[state.route.view];
      if (s.key === sortBtn.dataset.sort) s.dir *= -1;
      else { s.key = sortBtn.dataset.sort; s.dir = s.key === 'name' ? 1 : -1; }
      return renderView();
    }
    if (e.target.closest('#empty-upload')) return $('#file-input').click();
    const bulk = e.target.closest('[data-bulk]');
    if (bulk) return bulkAction(bulk.dataset.bulk);

    const tr = e.target.closest('tbody tr');
    if (!tr) {
      if (e.target.closest('#list')) select([]);
      return;
    }
    const id = tr.dataset.id;
    if (e.target.closest('[data-menu]')) {
      if (!state.selected.has(id)) select([id], { anchor: id });
      const b = e.target.closest('[data-menu]').getBoundingClientRect();
      return openMenu(b.right - 210, b.bottom + 4, menuFor(selectedNodes()));
    }
    if (isMobile() && !e.ctrlKey && !e.metaKey && !e.shiftKey && state.route.view !== 'trash') return open(byId(id));
    if (e.shiftKey && state.anchor) {
      const ids = orderedIds();
      const [a, b] = [ids.indexOf(state.anchor), ids.indexOf(id)].sort((x, y) => x - y);
      return select(ids.slice(a, b + 1));
    }
    if (e.ctrlKey || e.metaKey) {
      const next = new Set(state.selected);
      if (next.has(id)) next.delete(id); else next.add(id);
      return select(next, { anchor: id });
    }
    select([id], { anchor: id });
  });

  view.addEventListener('dblclick', (e) => {
    const tr = e.target.closest('tbody tr');
    if (tr && !e.target.closest('[data-menu]') && state.route.view !== 'trash') open(byId(tr.dataset.id));
  });

  view.addEventListener('contextmenu', (e) => {
    const tr = e.target.closest('tbody tr');
    if (!tr) return;
    e.preventDefault();
    if (!state.selected.has(tr.dataset.id)) select([tr.dataset.id], { anchor: tr.dataset.id });
    openMenu(e.clientX, e.clientY, menuFor(selectedNodes()));
  });
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (!menu.hidden) return closeMenu();
    if (!$('#preview').hidden) return closePreview();
  }
  if (!state.user || !state.items || dialog.open || !$('#preview').hidden) return;
  if (e.target.closest?.('input, textarea, [contenteditable]')) return;
  const sel = selectedNodes();
  const trash = state.route.view === 'trash';
  if (e.key === 'Escape') select([]);
  else if ((e.key === 'Delete' || (e.key === 'Backspace' && e.metaKey)) && sel.length) { e.preventDefault(); trash ? purge(sel) : trashNodes(sel); }
  else if (e.key === 'F2' && sel.length === 1 && !trash) { e.preventDefault(); rename(sel[0]); }
  else if (e.key === 'Enter' && sel.length === 1 && !trash) { e.preventDefault(); open(sel[0]); }
  else if (e.key === 'Backspace' && state.route.view === 'folder' && state.folder?.path.length > 1) {
    location.hash = folderHref(state.folder.path[state.folder.path.length - 2].id);
  } else if ((e.key === 'a' || e.key === 'A') && (e.ctrlKey || e.metaKey)) { e.preventDefault(); select(orderedIds()); }
  else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    const ids = orderedIds();
    if (!ids.length) return;
    e.preventDefault();
    const last = state.anchor && ids.includes(state.anchor) ? ids.indexOf(state.anchor) : -1;
    const next = Math.max(0, Math.min(ids.length - 1, last + (e.key === 'ArrowDown' ? 1 : -1)));
    select([ids[next]], { anchor: ids[next] });
    $(`#list tr[data-id="${CSS.escape(ids[next])}"]`)?.scrollIntoView({ block: 'nearest' });
  }
});

// =====================================================================
// Aktionen
// =====================================================================

function menuFor(nodes) {
  if (!nodes.length) return [];
  if (state.route.view === 'trash') {
    return [
      { icon: 'i-history', label: 'Wiederherstellen', fn: () => restore(nodes) },
      '-',
      { icon: 'i-trash', label: 'Endgültig löschen', danger: true, fn: () => purge(nodes), kbd: 'Entf' },
    ];
  }
  if (nodes.length > 1) {
    return [
      { icon: 'i-move', label: 'Verschieben …', fn: () => move(nodes) },
      '-',
      { icon: 'i-trash', label: 'In den Papierkorb', danger: true, fn: () => trashNodes(nodes), kbd: 'Entf' },
    ];
  }
  const n = nodes[0];
  return [
    { icon: n.kind === 'folder' ? 'i-home' : 'i-search', label: n.kind === 'folder' ? 'Öffnen' : 'Vorschau', fn: () => open(n), kbd: '↵' },
    ...(n.kind === 'file' ? [{ icon: 'i-down', label: 'Herunterladen', fn: () => download(n) }] : []),
    { icon: 'i-link', label: 'Link teilen', fn: () => shareLink(n) },
    '-',
    { icon: 'i-pen', label: 'Umbenennen', fn: () => rename(n), kbd: 'F2' },
    { icon: 'i-move', label: 'Verschieben …', fn: () => move(nodes) },
    ...(state.route.view !== 'folder' && n.parentId ? [{ icon: 'i-home', label: 'Im Ordner zeigen', fn: () => { location.hash = folderHref(n.parentId); } }] : []),
    '-',
    { icon: 'i-trash', label: 'In den Papierkorb', danger: true, fn: () => trashNodes(nodes), kbd: 'Entf' },
  ];
}

function open(n) {
  if (!n) return;
  if (n.kind === 'folder') { location.hash = folderHref(n.id); return; }
  const files = sorted(state.items).filter((i) => i.kind === 'file');
  preview(n, files, (f, dl) => orbit.url(f.id, { download: dl }));
}

async function download(n, version) {
  const url = await run(() => orbit.url(n.id, { download: true, version }));
  if (url) saveUrl(url);
}

function saveUrl(url) {
  const a = document.createElement('a');
  a.href = url;
  a.download = '';
  document.body.append(a);
  a.click();
  a.remove();
}

async function newFolder() {
  const parentId = currentFolderId();
  const name = await promptDialog({ title: 'Neuer Ordner', label: 'Name', value: 'Neuer Ordner', ok: 'Anlegen' });
  if (!name) return;
  await run(async () => {
    const f = await orbit.createFolder(parentId, name, { onConflict: 'rename' });
    if (state.route.view !== 'folder' || state.folder?.id !== parentId) location.hash = folderHref(parentId);
    await load();
    select([f.id], { anchor: f.id });
  });
}

async function rename(n) {
  const name = await promptDialog({ title: 'Umbenennen', label: 'Neuer Name', value: n.name, selectStem: n.kind === 'file' });
  if (!name || name === n.name) return;
  await run(async () => { await orbit.rename(n.id, name); await load(); });
}

async function move(nodes) {
  const target = await moveDialog(nodes.map((n) => n.id));
  if (!target) return;
  await moveTo(nodes.map((n) => n.id), target);
}

async function moveTo(ids, target) {
  const todo = ids.filter((id) => id !== target && byId(id)?.parentId !== target);
  if (!todo.length) return;
  let ok = 0;
  for (const id of todo) {
    const res = await run(() => orbit.move(id, target));
    if (res) ok++;
  }
  if (ok) toast(ok === 1 ? 'Verschoben.' : `${ok} Elemente verschoben.`);
  await load();
}

async function trashNodes(nodes) {
  const ids = nodes.map((n) => n.id);
  for (const id of ids) await run(() => orbit.trash(id));
  select([]);
  await load();
  toast(ids.length === 1 ? `„${nodes[0].name}“ ist im Papierkorb.` : `${ids.length} Elemente im Papierkorb.`, {
    action: { label: 'Rückgängig', fn: () => run(async () => { for (const id of ids) await orbit.restore(id); await load(); }) },
  });
}

async function restore(nodes) {
  for (const n of nodes) await run(() => orbit.restore(n.id));
  toast(nodes.length === 1 ? `„${nodes[0].name}“ wiederhergestellt.` : `${nodes.length} Elemente wiederhergestellt.`);
  select([]);
  await load();
}

async function purge(nodes) {
  const ok = await confirmDialog({
    title: 'Endgültig löschen?',
    text: nodes.length === 1 ? `„${nodes[0].name}“ wird mit allen Versionen gelöscht. Das lässt sich nicht rückgängig machen.` : `${nodes.length} Elemente werden mit allen Versionen gelöscht. Das lässt sich nicht rückgängig machen.`,
    ok: 'Endgültig löschen',
    danger: true,
  });
  if (!ok) return;
  for (const n of nodes) await run(() => orbit.purge(n.id));
  select([]);
  await Promise.all([load(), refreshUsage()]);
}

async function emptyTrash() {
  const ok = await confirmDialog({ title: 'Papierkorb leeren?', text: 'Alles im Papierkorb wird mit allen Versionen endgültig gelöscht.', ok: 'Leeren', danger: true });
  if (!ok) return;
  await run(async () => { await orbit.emptyTrash(); await Promise.all([load(), refreshUsage()]); });
}

function bulkAction(kind) {
  const sel = selectedNodes();
  if (kind === 'clear') return select([]);
  if (kind === 'move') return move(sel);
  if (kind === 'trash') return trashNodes(sel);
  if (kind === 'restore') return restore(sel);
  if (kind === 'purge') return purge(sel);
}

async function shareLink(n) {
  await run(async () => {
    const existing = await orbit.shares(n.id);
    const share = existing[0] || await orbit.share(n.id);
    if (await copy(shareUrl(share.token))) toast('Link kopiert. Wer ihn hat, kann ansehen und herunterladen.');
    if (state.selected.size === 1 && state.selected.has(n.id)) renderDetails();
  });
}

const shareUrl = (token) => `${location.origin}${location.pathname}?s=${encodeURIComponent(token)}`;

async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Kein Zugriff auf die Zwischenablage: Link zum Selbstkopieren anzeigen.
    await promptDialog({ title: 'Link kopieren', label: 'Wer diesen Link hat, kann ansehen und herunterladen.', value: text, ok: 'Fertig' });
    return false;
  }
}

// =====================================================================
// Details
// =====================================================================

let detailsSeq = 0;
async function renderDetails() {
  const box = $('#details');
  if (!box) return;
  const sel = selectedNodes();
  const n = sel.length === 1 && !isMobile() ? sel[0] : null;
  $('#shell').classList.toggle('with-details', !!n);
  box.hidden = !n;
  if (!n) return;
  const seq = ++detailsSeq;
  const trash = state.route.view === 'trash';
  const k = kindOf(n);
  const thumb = k === 'image' && !trash
    ? `<img alt="" data-thumb="${esc(n.id)}">`
    : glyph(n, 'glyph xl');
  box.innerHTML = `
    <div class="details-head"><span>Details</span><button class="icon-btn" id="d-close" aria-label="Details schließen">${icon('i-close')}</button></div>
    <div class="thumb">${thumb}</div>
    <div class="details-body">
      <h2>${esc(n.name)}</h2>
      ${trash ? `<div class="actions"><button class="btn btn-ink btn-sm" id="d-restore">${icon('i-history')}Wiederherstellen</button></div>` : `<div class="actions">
        ${n.kind === 'file' ? `<button class="btn btn-ink btn-sm" id="d-download">${icon('i-down')}Herunterladen</button>` : `<a class="btn btn-ink btn-sm" href="${folderHref(n.id)}">Öffnen</a>`}
        <button class="btn btn-line btn-sm" id="d-rename">${icon('i-pen')}Umbenennen</button>
        <button class="btn btn-line btn-sm" id="d-move">${icon('i-move')}Verschieben</button></div>`}
      <dl class="facts">
        <dt>Art</dt><dd>${KIND_LABEL[k]}${n.kind === 'file' && n.mime ? ` <span class="muted mono" style="font-size:11.5px">${esc(n.name.includes('.') ? n.name.split('.').pop().toUpperCase() : '')}</span>` : ''}</dd>
        <dt>Größe</dt><dd>${n.kind === 'folder' ? countLabel(n.childCount) : bytes(n.size)}</dd>
        <dt>Geändert</dt><dd>${longFmt.format(n.updatedAt)}</dd>
        <dt>Erstellt</dt><dd>${longFmt.format(n.createdAt)}</dd>
        ${trash ? `<dt>Gelöscht</dt><dd>${longFmt.format(n.trashedAt)}</dd>` : ''}
        ${n.parentName ? `<dt>Ort</dt><dd>${esc(n.parentName)}</dd>` : ''}
      </dl>
      ${trash ? '' : '<section><div class="section-label">Freigabe</div><div class="share-box" id="d-shares"><div class="spinner"></div></div></section>'}
      ${n.kind === 'file' ? '<section><div class="section-label">Versionen</div><ul class="versions" id="d-versions"><li><div class="spinner"></div></li></ul></section>' : ''}
    </div>`;

  $('#d-close').onclick = () => select([]);
  const img = $('[data-thumb]', box);
  if (img) orbit.url(n.id).then((u) => { if (seq === detailsSeq) img.src = u; }).catch(() => {});
  $('#d-download')?.addEventListener('click', () => download(n));
  $('#d-rename')?.addEventListener('click', () => rename(n));
  $('#d-move')?.addEventListener('click', () => move([n]));
  $('#d-restore')?.addEventListener('click', () => restore([n]));

  const [versions, shares] = await Promise.all([
    n.kind === 'file' ? orbit.versions(n.id).catch(() => []) : null,
    trash ? null : orbit.shares(n.id).catch(() => []),
  ]);
  if (seq !== detailsSeq) return;

  if (versions) {
    $('#d-versions').innerHTML = versions.map((v) => `
      <li><span class="n">v${v.number}</span>
        <span class="when">${esc(when(v.createdAt))}<small>${bytes(v.size)}${v.author ? ` · ${esc(v.author)}` : ''}</small></span>
        ${v.current ? '<span class="cur">Aktuell</span>' : `${trash ? '' : `<button class="icon-btn" data-restore="${esc(v.id)}" title="Diese Version wiederherstellen" aria-label="Version ${v.number} wiederherstellen">${icon('i-history')}</button>`}`}
        <button class="icon-btn" data-vdl="${esc(v.id)}" title="Herunterladen" aria-label="Version ${v.number} herunterladen">${icon('i-down')}</button></li>`).join('');
    $('#d-versions').onclick = (e) => {
      const r = e.target.closest('[data-restore]');
      const dl = e.target.closest('[data-vdl]');
      if (dl) download(n, dl.dataset.vdl);
      if (r) run(async () => { await orbit.restoreVersion(n.id, r.dataset.restore); toast('Version wiederhergestellt.'); await load(); });
    };
  }
  if (shares) {
    const box2 = $('#d-shares');
    box2.innerHTML = shares.length
      ? shares.map((s) => `<div class="share-row">${icon('i-link')}<code>${esc(shareUrl(s.token))}</code>
          <button class="btn btn-line btn-sm" data-copy="${esc(shareUrl(s.token))}">Kopieren</button>
          <button class="icon-btn" data-revoke="${esc(s.token)}" title="Link löschen" aria-label="Link löschen">${icon('i-close')}</button></div>`).join('')
        + '<p class="muted" style="font-size:12.5px">Alle mit dem Link können ansehen und herunterladen.</p>'
      : `<p class="muted" style="font-size:13.5px">Nur du hast Zugriff.</p><button class="btn btn-line btn-sm" id="d-share" style="justify-self:start">${icon('i-link')}Link erstellen</button>`;
    box2.onclick = (e) => {
      const c = e.target.closest('[data-copy]');
      const r = e.target.closest('[data-revoke]');
      if (e.target.closest('#d-share')) shareLink(n);
      if (c) copy(c.dataset.copy).then((ok) => ok && toast('Link kopiert.'));
      if (r) run(async () => { await orbit.unshare(r.dataset.revoke); toast('Link gelöscht – er funktioniert nicht mehr.'); renderDetails(); });
    };
  }
}

// =====================================================================
// Vorschau
// =====================================================================

let previewState = null;
function preview(n, files, urlFor) {
  previewState = { files, urlFor, index: Math.max(0, files.findIndex((f) => f.id === n.id)) };
  drawPreview();
}

async function drawPreview() {
  const { files, urlFor, index } = previewState;
  const n = files[index];
  const el = $('#preview');
  const k = kindOf(n);
  el.hidden = false;
  el.innerHTML = '<div class="stage"><div class="spinner"></div></div>';
  let url;
  let dlUrl;
  try {
    [url, dlUrl] = await Promise.all([urlFor(n, false), urlFor(n, true)]);
  } catch (err) {
    closePreview();
    return toast(err.message || 'Die Datei konnte nicht geladen werden.', { error: true });
  }
  if (previewState?.files[previewState.index] !== n) return;
  el.innerHTML = `
    <header>${glyph(n)}<b>${esc(n.name)}</b>
      ${files.length > 1 ? `<span class="muted mono" style="font-size:12px">${index + 1} / ${files.length}</span>
        <button class="icon-btn" data-step="-1" aria-label="Vorherige" style="transform:rotate(180deg)">${icon('i-chev')}</button>
        <button class="icon-btn" data-step="1" aria-label="Nächste">${icon('i-chev')}</button>` : ''}
      <a class="btn btn-line btn-sm" href="${esc(dlUrl)}" download>${icon('i-down')}Herunterladen</a>
      <button class="icon-btn" data-close aria-label="Schließen">${icon('i-close')}</button></header>
    <div class="stage" data-close-bg></div>`;
  const stage = $('.stage', el);
  const isText = /^(text\/|application\/json)/.test(n.mime || '') && n.size < 1024 * 1024;
  if (k === 'image') stage.innerHTML = `<img src="${esc(url)}" alt="${esc(n.name)}">`;
  else if (k === 'video') stage.innerHTML = `<video src="${esc(url)}" controls autoplay></video>`;
  else if (k === 'audio') stage.innerHTML = `<audio src="${esc(url)}" controls autoplay></audio>`;
  else if (k === 'pdf') stage.innerHTML = `<iframe src="${esc(url)}" title="${esc(n.name)}"></iframe>`;
  else if (isText) {
    stage.innerHTML = '<div class="spinner"></div>';
    const text = await fetch(url).then((r) => (r.ok ? r.text() : null)).catch(() => null);
    if (previewState?.files[previewState.index] !== n) return;
    stage.innerHTML = text == null ? noPreview(n) : `<pre>${esc(text)}</pre>`;
  } else stage.innerHTML = noPreview(n);

  el.onclick = (e) => {
    const step = e.target.closest('[data-step]');
    if (step) { previewState.index = (index + +step.dataset.step + files.length) % files.length; return drawPreview(); }
    if (e.target.closest('[data-close]') || e.target.hasAttribute('data-close-bg')) closePreview();
  };
}

const noPreview = (n) => `<div class="none">${glyph(n, 'glyph xl')}<p>Für ${esc(KIND_LABEL[kindOf(n)])}-Dateien gibt es noch keine Vorschau.</p></div>`;

function closePreview() {
  $('#preview').hidden = true;
  $('#preview').innerHTML = '';
  previewState = null;
}
document.addEventListener('keydown', (e) => {
  if (!previewState) return;
  if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
    const d = e.key === 'ArrowRight' ? 1 : -1;
    previewState.index = (previewState.index + d + previewState.files.length) % previewState.files.length;
    drawPreview();
  }
});

// =====================================================================
// Hochladen & Ziehen
// =====================================================================

const queue = [];
let active = 0;
let uploadBatch = [];

function uploadFiles(entries, parentId) {
  if (!entries.length) return;
  const folderCache = new Map([['', Promise.resolve(parentId)]]);
  const ensureDir = (dir) => {
    if (!folderCache.has(dir)) {
      const cut = dir.lastIndexOf('/');
      const parentDir = cut < 0 ? '' : dir.slice(0, cut);
      const name = dir.slice(cut + 1);
      folderCache.set(dir, ensureDir(parentDir).then((pid) => orbit.createFolder(pid, name, { onConflict: 'reuse' })).then((f) => f.id));
    }
    return folderCache.get(dir);
  };
  for (const { file, dir } of entries) {
    const job = { id: Math.random().toString(36).slice(2), file, name: dir ? `${dir}/${file.name}` : file.name, loaded: 0, status: 'wait', target: () => ensureDir(dir) };
    if (file.size > state.config.maxUpload) { job.status = 'error'; job.error = `Zu groß (max. ${bytes(state.config.maxUpload)})`; }
    uploadBatch.push(job);
    if (job.status === 'wait') queue.push(job);
  }
  drawUploads();
  pump();
}

function pump() {
  while (active < 3 && queue.length) {
    const job = queue.shift();
    active++;
    job.status = 'run';
    job.target()
      .then((pid) => orbit.upload(pid, job.file.name, job.file, { mime: job.file.type }))
      .then(() => { job.status = 'done'; })
      .catch((err) => { job.status = 'error'; job.error = err.message; })
      .finally(() => {
        active--;
        drawUploads();
        if (!active && !queue.length) {
          const failed = uploadBatch.filter((j) => j.status === 'error').length;
          const done = uploadBatch.filter((j) => j.status === 'done').length;
          if (done) toast(done === 1 ? '1 Datei hochgeladen.' : `${done} Dateien hochgeladen.`);
          if (failed) toast(`${failed} ${failed === 1 ? 'Datei' : 'Dateien'} nicht hochgeladen.`, { error: true });
          run(async () => { await load(); await refreshUsage(); });
          if (!failed) setTimeout(() => { if (!active && !queue.length) { uploadBatch = []; drawUploads(); } }, 4000);
        } else pump();
      });
  }
}

function drawUploads() {
  const box = $('#uploads');
  if (!uploadBatch.length) { box.hidden = true; return; }
  const running = uploadBatch.filter((j) => j.status === 'run' || j.status === 'wait').length;
  box.hidden = false;
  box.innerHTML = `<header><span>${running ? `${running} ${running === 1 ? 'Upload läuft' : 'Uploads laufen'} …` : 'Uploads fertig'}</span>
    ${running ? '' : `<button class="icon-btn" id="up-close" aria-label="Schließen">${icon('i-close')}</button>`}</header>
    <ul>${uploadBatch.map((j) => {
      const pct = j.status === 'done' || j.status === 'error' ? 100 : 0;
      const st = j.status === 'done' ? 'Fertig' : j.status === 'error' ? j.error : j.status === 'wait' ? 'Wartet' : `Lädt … ${bytes(j.file.size)}`;
      return `<li class="${j.status}">${glyph({ kind: 'file', mime: j.file.type, name: j.file.name }, 'glyph')}<span class="nm" title="${esc(j.name)}">${esc(j.name)}</span><span class="st">${esc(st)}</span><span class="bar"><i style="width:${pct}%"></i></span></li>`;
    }).join('')}</ul>`;
  $('#up-close')?.addEventListener('click', () => { uploadBatch = []; drawUploads(); });
}

/** Dateien und Ordner aus einem Drop einsammeln (Ordner rekursiv). */
async function collect(dataTransfer) {
  const out = [];
  const items = [...(dataTransfer.items || [])].map((i) => i.webkitGetAsEntry?.()).filter(Boolean);
  if (!items.length) return [...dataTransfer.files].map((file) => ({ file, dir: '' }));
  const walk = async (entry, dir) => {
    if (entry.isFile) {
      const file = await new Promise((res, rej) => entry.file(res, rej));
      out.push({ file, dir });
    } else if (entry.isDirectory) {
      const reader = entry.createReader();
      const sub = dir ? `${dir}/${entry.name}` : entry.name;
      let batch;
      do {
        batch = await new Promise((res, rej) => reader.readEntries(res, rej));
        for (const e of batch) await walk(e, sub);
      } while (batch.length);
    }
  };
  for (const entry of items) await walk(entry, '');
  return out;
}

function bindDrops() {
  const zone = $('#dropzone');
  let depth = 0;
  let internal = null;
  const isFiles = (e) => !internal && [...(e.dataTransfer?.types || [])].includes('Files');
  const targetOf = (e) => e.target.closest?.('[data-drop]');
  const targetId = (el) => (el.dataset.drop === 'root' ? state.user.rootId : el.dataset.drop);
  const clearTargets = () => $$('.drop-target').forEach((el) => el.classList.remove('drop-target'));

  document.addEventListener('dragstart', (e) => {
    const tr = e.target.closest?.('#list tbody tr');
    if (!tr) return;
    if (!state.selected.has(tr.dataset.id)) select([tr.dataset.id], { anchor: tr.dataset.id });
    internal = [...state.selected];
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', internal.map((id) => byId(id)?.name).join('\n'));
  });
  document.addEventListener('dragend', () => { internal = null; clearTargets(); });

  document.addEventListener('dragenter', (e) => {
    if (isFiles(e) && state.route?.view !== 'trash') { depth++; zone.hidden = false; }
  });
  document.addEventListener('dragleave', (e) => {
    if (isFiles(e) && --depth <= 0) { depth = 0; zone.hidden = true; clearTargets(); }
  });
  document.addEventListener('dragover', (e) => {
    const t = targetOf(e);
    const valid = t && !(internal && internal.includes(targetId(t)));
    if (internal || isFiles(e)) e.preventDefault();
    if (internal) e.dataTransfer.dropEffect = valid ? 'move' : 'none';
    clearTargets();
    if (valid) t.classList.add('drop-target');
    if (isFiles(e)) {
      const name = valid ? (t.tagName === 'TR' ? byId(t.dataset.drop)?.name : t.textContent.trim()) : (state.route.view === 'folder' ? state.folder?.name : 'Meine Dateien');
      $('#dropzone-target').textContent = `nach „${name ?? ''}“`;
    }
  });
  document.addEventListener('drop', async (e) => {
    const t = targetOf(e);
    clearTargets();
    zone.hidden = true;
    depth = 0;
    if (internal) {
      e.preventDefault();
      const ids = internal;
      internal = null;
      if (t && !ids.includes(targetId(t))) await moveTo(ids, targetId(t));
      return;
    }
    if (!isFiles(e) || state.route?.view === 'trash') return;
    e.preventDefault();
    const target = t ? targetId(t) : currentFolderId();
    uploadFiles(await collect(e.dataTransfer), target);
  });
}

// =====================================================================
// Live-Aktualisierung
// =====================================================================

let liveTimer;
function live() {
  orbit.subscribe((change) => {
    const r = state.route;
    const relevant = r.view !== 'folder' || change.parentId === state.folder?.id || byId(change.nodeId) || change.nodeId === state.folder?.id;
    if (!relevant) return;
    clearTimeout(liveTimer);
    liveTimer = setTimeout(() => { if (!dialog.open) load(); refreshUsage().catch(() => {}); }, 300);
  });
}

// =====================================================================
// Öffentliche Freigabe (/s/<token>)
// =====================================================================

async function renderPublic(token) {
  const params = new URLSearchParams(location.search);
  const nodeId = params.get('node');
  const urlFor = (n, dl) => orbit.publicUrl(token, n.id, { download: dl });
  const href = (id) => `?s=${encodeURIComponent(token)}${id ? `&node=${encodeURIComponent(id)}` : ''}`;
  let data;
  try {
    data = await orbit.publicView(token, nodeId);
  } catch (err) {
    document.title = 'Link ungültig – Orbit';
    $('#app').innerHTML = `<div class="public"><div class="public-top"><a class="brand" href="./">${icon('g-orbit', 'glyph c-orbit')}Orbit</a></div>
      <div class="public-error"><div>${icon('i-link', 'glyph lg')}</div><h1>Dieser Link funktioniert nicht.</h1><p class="muted">${esc(err.message || 'Er ist ungültig, abgelaufen oder wurde gelöscht.')}</p></div></div>`;
    return;
  }
  const { node, path, items, share } = data;
  document.title = `${node.name} – Orbit`;
  const crumbs = path.slice(0, -1).map((p, i) => `<a href="${href(i ? p.id : null)}">${esc(p.name)}</a>${icon('i-chev')}`).join('');
  const rows = (items || []).map((n) => `<tr data-id="${esc(n.id)}">
      <td><div class="name-cell">${glyph(n)}<span class="nm">${esc(n.name)}</span></div></td>
      <td class="col-date">${when(n.updatedAt)}</td>
      <td class="col-size size">${n.kind === 'folder' ? `<span class="muted">${countLabel(n.childCount)}</span>` : bytes(n.size)}</td>
      <td class="col-act">${n.kind === 'file' ? `<button class="icon-btn" data-dl="${esc(n.id)}" aria-label="${esc(n.name)} herunterladen">${icon('i-down')}</button>` : ''}</td></tr>`).join('');

  $('#app').innerHTML = `<div class="public">
    <div class="public-top"><a class="brand" href="./">${icon('g-orbit', 'glyph c-orbit')}Orbit</a>${share.owner ? `<span class="who">Geteilt von <b>${esc(share.owner)}</b></span>` : ''}</div>
    <section class="main"><div class="view">
      <header class="head"><div style="min-width:0">${crumbs ? `<nav class="crumbs">${crumbs}</nav>` : ''}<h1 class="title">${esc(node.name)}</h1></div>
        <div class="head-actions">${node.kind === 'file' ? `<button class="btn btn-ink" data-dl="${esc(node.id)}">${icon('i-down')}Herunterladen</button>` : ''}</div></header>
      <div class="list-wrap" id="list">${node.kind === 'folder'
    ? (rows ? `<table class="files"><thead><tr><th class="col-name">Name</th><th class="col-date">Geändert</th><th class="col-size">Größe</th><th class="col-act"></th></tr></thead><tbody>${rows}</tbody></table>`
      : '<div class="empty"><h3>Dieser Ordner ist leer</h3></div>')
    : `<div class="empty">${glyph(node, 'glyph xl')}<h3>${esc(node.name)}</h3><p>${bytes(node.size)} · geändert ${when(node.updatedAt)}</p>
        <button class="btn btn-line" id="pub-preview">${icon('i-search')}Vorschau</button></div>`}</div>
    </div></section></div>`;

  const files = (items || []).filter((i) => i.kind === 'file');
  $('#pub-preview')?.addEventListener('click', () => preview(node, [node], urlFor));
  $('#app').onclick = async (e) => {
    const dl = e.target.closest('[data-dl]');
    if (dl) {
      const n = dl.dataset.dl === node.id ? node : files.find((f) => f.id === dl.dataset.dl);
      const url = await run(() => urlFor(n, true));
      if (url) saveUrl(url);
      return;
    }
    const tr = e.target.closest('#list tbody tr');
    if (!tr) return;
    const n = items.find((i) => i.id === tr.dataset.id);
    if (n.kind === 'folder') { history.pushState(null, '', href(n.id)); renderPublic(token); } else preview(n, files, urlFor);
 };
  $$('.crumbs a').forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); history.pushState(null, '', a.getAttribute('href')); renderPublic(token); }));
}

// =====================================================================
// Start
// =====================================================================

async function start(user) {
  try {
    const me = await orbit.me();
    state.user = { uid: me.uid, rootId: me.rootId, name: user.displayName || user.email || 'Open360-Konto', email: user.email || '' };
    state.usage = me.usage;
    // Profil anlegen bzw. Name aktuell halten (für „Geteilt von …“).
    supabase.from('profiles').upsert({ id: user.uid, email: user.email, display_name: user.displayName || null }, { onConflict: 'id' })
      .then(({ error }) => { if (error) console.warn('[orbit] Profil:', error.message); });
  } catch (err) {
    $('#app').innerHTML = `<div class="public-error" style="min-height:100vh"><h1>Orbit ist gerade nicht erreichbar.</h1><p class="muted">${esc(err.message)}</p></div>`;
    return;
  }
  renderShell();
  renderQuota();
  await load();
  live();
}

(async () => {
  if (!orbit) return renderSetup();
  const token = new URLSearchParams(location.search).get('s');
  if (token) {
    renderPublic(token);
    addEventListener('popstate', () => renderPublic(token));
    return;
  }
  addEventListener('hashchange', () => { if (state.user) { closePreview(); load(); } });
  let current = null;
  account.watchUser((user) => {
    if (user?.uid === current) return;
    current = user?.uid ?? null;
    state.user = null;
    if (user) start(user);
    else renderAuth();
  });
})();
