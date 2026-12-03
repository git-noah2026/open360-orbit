// Tests der Supabase-Migration (Regeln, Funktionen, Storage-Rechte) und des SDK.
// Läuft gegen echtes Postgres (PGlite) mit einem Nachbau von auth.jwt() und storage.objects.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { Orbit } from '../web/sdk/orbit-client.js';
import { asUser, createDb, fakeSupabase, rpc } from './harness.js';

let db;
before(async () => { db = await createDb(); });
after(async () => { await db?.close(); });

/** SDK-Instanz für eine Firebase-UID. */
function client(uid) {
  const supabase = fakeSupabase(() => db, () => uid);
  return { orbit: new Orbit({ supabase }), supabase };
}

describe('Anmeldung und Trennung', () => {
  test('ohne Firebase-Token: kein Zugriff', async () => {
    const r = await rpc(db, null, 'orbit_me');
    assert.equal(r.error.hint, 'orbit:unauthenticated');
  });

  test('Token eines fremden Firebase-Projekts wird ignoriert', async () => {
    const res = await db.transaction(async (tx) => {
      await tx.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ iss: 'https://securetoken.google.com/fremd', aud: 'fremd', sub: 'x' })]);
      await tx.exec('set local role anon');
      return tx.query('select public.firebase_uid() as uid');
    });
    assert.equal(res.rows[0].uid, null);
  });

  test('Wurzelordner wird beim ersten Aufruf angelegt', async () => {
    const { orbit } = client('lena');
    const me = await orbit.me();
    assert.equal(me.uid, 'lena');
    assert.equal(me.usage.used, 0);
    assert.equal(me.usage.quota, 15 * 1024 ** 3);
    const again = await orbit.me();
    assert.equal(again.rootId, me.rootId);
  });

  test('Tabellen sind nur lesbar und nur die eigenen Zeilen', async () => {
    const { orbit: a } = client('a1');
    const { orbit: b } = client('b1');
    await a.createFolder('root', 'Privat');
    await b.me();
    const seen = await asUser(db, 'b1', 'select owner_id from public.orbit_nodes');
    assert.ok(seen.rows.every((r) => r.owner_id === 'b1'));
    await assert.rejects(asUser(db, 'b1', "insert into public.orbit_nodes (owner_id, kind, name) values ('b1', 'folder', 'x')"), /permission denied/);
    await assert.rejects(asUser(db, 'a1', "update public.orbit_nodes set name = 'y'"), /permission denied/);
  });

  test('interne Funktionen sind gesperrt', async () => {
    const r = await rpc(db, 'a1', 'orbit_root_row');
    assert.match(r.error.message, /permission denied/);
  });

  test('fremde Dateien: nicht lesbar, nicht änderbar, nicht freigebbar', async () => {
    const { orbit: a } = client('owner');
    const { orbit: b } = client('thief');
    const f = await a.upload('root', 'geheim.txt', 'nein');
    await assert.rejects(b.read(f.id), { code: 'not_found' });
    await assert.rejects(b.rename(f.id, 'meins.txt'), { code: 'not_found' });
    await assert.rejects(b.trash(f.id), { code: 'not_found' });
    await assert.rejects(b.share(f.id), { code: 'not_found' });
    await assert.rejects(b.write(f.id, 'überschrieben'), { code: 'not_found' });
    const c = await rpc(db, 'owner', 'orbit_content', { p_id: f.id });
    const direct = await asUser(db, 'thief', 'select 1 from storage.objects where name = $1', [c.data.path]);
    assert.equal(direct.rows.length, 0);
  });

  test('Storage: kein Hochladen mehr, wenn der Ordner voll ist (auch ohne eingetragene Versionen)', async () => {
    const { orbit: voll } = client('voll');
    await voll.upload('root', 'erste.txt', 'geht noch');
    await db.query("insert into storage.objects (bucket_id, name, owner_id, metadata) values ('orbit', 'voll/verwaist', 'voll', jsonb_build_object('size', 15::bigint*1024*1024*1024))");
    await assert.rejects(voll.upload('root', 'zweite.txt', 'x'), { code: 'upload_failed' });
    const bucket = await db.query("select file_size_limit from storage.buckets where id = 'orbit'");
    assert.equal(Number(bucket.rows[0].file_size_limit), 50 * 1024 * 1024);
  });

  test('Storage: nur in den eigenen Ordner hochladen', async () => {
    const { supabase } = client('mallory');
    const { error } = await supabase.storage.from('orbit').upload('owner/abc', 'x');
    assert.ok(error);
  });
});

describe('Dateien', () => {
  const { orbit, supabase } = client('jonas');

  test('Ordner, Upload, Lesen, Liste', async () => {
    const folder = await orbit.createFolder('root', 'Schule');
    await assert.rejects(orbit.createFolder('root', 'schule'), { code: 'name_taken' });
    const file = await orbit.upload(folder.id, 'Notizen.txt', 'Hallo Orbit');
    assert.equal(file.mime, 'text/plain');
    assert.equal(file.size, 11);

    const { data, version } = await orbit.read(file.id);
    assert.equal(data, 'Hallo Orbit');
    assert.equal(version, file.version);

    const again = await orbit.upload(folder.id, 'Notizen.txt', 'zweite');
    assert.equal(again.name, 'Notizen (2).txt');

    const { folder: f, items } = await orbit.list(folder.id);
    assert.deepEqual(f.path.map((p) => p.name), ['Meine Dateien', 'Schule']);
    assert.deepEqual(items.map((i) => i.name), ['Notizen (2).txt', 'Notizen.txt']);
    const root = await orbit.list();
    assert.equal(root.items.find((i) => i.name === 'Schule').childCount, 2);
  });

  test('ungültige Namen', async () => {
    await assert.rejects(orbit.createFolder('root', 'a/b'), { code: 'invalid_name' });
    await assert.rejects(orbit.createFolder('root', '   '), { code: 'invalid_name' });
    await assert.rejects(orbit.createFolder('root', 'x:y'), { code: 'invalid_name' });
    const ok = await orbit.createFolder('root', '  Projekt.  ');
    assert.equal(ok.name, 'Projekt');
  });

  test('Speichern mit Konfliktschutz und Versionen', async () => {
    const doc = await orbit.upload('root', 'Bericht.scribe', JSON.stringify({ v: 1 }), { meta: { title: 'Bericht' } });
    assert.equal(doc.app, 'scribe');
    assert.equal(doc.mime, 'application/vnd.open360.scribe+json');
    assert.equal(doc.meta.title, 'Bericht');

    const r1 = await orbit.read(doc.id, { as: 'json' });
    const saved = await orbit.write(doc.id, JSON.stringify({ v: 2 }), { ifMatch: r1.version });
    const before = supabase.blobs.size;
    await assert.rejects(orbit.write(doc.id, JSON.stringify({ v: 'alt' }), { ifMatch: r1.version }), (e) => {
      assert.equal(e.code, 'version_conflict');
      assert.equal(e.current.version, saved.version);
      return true;
    });
    assert.equal(supabase.blobs.size, before, 'abgelehnter Upload wird wieder gelöscht');

    await orbit.write(doc.id, JSON.stringify({ v: 3 }));
    const versions = await orbit.versions(doc.id);
    assert.deepEqual(versions.map((v) => v.number), [3, 2, 1]);
    assert.ok(versions[0].current);

    await orbit.restoreVersion(doc.id, versions[2].id);
    assert.deepEqual((await orbit.read(doc.id, { as: 'json' })).data, { v: 1 });
    assert.deepEqual((await orbit.read(doc.id, { as: 'json', version: versions[1].id })).data, { v: 2 });
  });

  test('nur 50 Versionen bleiben, alte Objekte werden gelöscht', async () => {
    const f = await orbit.upload('root', 'zaehler.txt', '0');
    for (let i = 1; i <= 52; i++) await orbit.write(f.id, String(i));
    const versions = await orbit.versions(f.id);
    assert.equal(versions.length, 50);
    assert.equal(versions.at(-1).number, 4);
    const left = await asUser(db, 'jonas', "select count(*)::int as c from storage.objects where metadata->>'size' is not null and name in (select object_path from public.orbit_versions where node_id = $1)", [f.id]);
    assert.equal(left.rows[0].c, 50);
    const stored = [...supabase.blobs.keys()].filter((k) => k.startsWith('orbit/jonas/')).length;
    const referenced = (await asUser(db, 'jonas', 'select count(distinct object_path)::int as c from public.orbit_versions')).rows[0].c;
    assert.equal(stored, referenced);
  });

  test('Upload ohne Objekt wird abgelehnt', async () => {
    const r = await rpc(db, 'jonas', 'orbit_create_file', { p_parent: null, p_name: 'x.txt', p_version: crypto.randomUUID() });
    assert.equal(r.error.hint, 'orbit:upload_missing');
  });

  test('Umbenennen, Verschieben, meta', async () => {
    const a = await orbit.createFolder('root', 'A');
    const b = await orbit.createFolder(a.id, 'B');
    await assert.rejects(orbit.move(a.id, b.id), { code: 'invalid_move' });
    await assert.rejects(orbit.move(a.id, a.id), { code: 'invalid_move' });
    const f = await orbit.upload('root', 'x.txt', 'x');
    assert.equal((await orbit.move(f.id, b.id)).parentId, b.id);
    assert.equal((await orbit.rename(f.id, 'X.txt')).name, 'X.txt');
    const m1 = await orbit.update(f.id, { meta: { farbe: 'blau', weg: 1 } });
    const m2 = await orbit.update(f.id, { meta: { weg: null } });
    assert.deepEqual(m1.meta, { farbe: 'blau', weg: 1 });
    assert.deepEqual(m2.meta, { farbe: 'blau' });
    await orbit.upload(b.id, 'y.txt', 'y');
    await assert.rejects(orbit.rename(f.id, 'Y.TXT'), { code: 'name_taken' });
    await assert.rejects(orbit.rename((await orbit.me()).rootId, 'Neu'), { code: 'is_root' });
  });

  test('Papierkorb: löschen, wiederherstellen, endgültig', async () => {
    const f = await orbit.createFolder('root', 'Alt');
    const inner = await orbit.upload(f.id, 'innen.txt', 'innen');
    await orbit.trash(f.id);
    await assert.rejects(orbit.read(inner.id), { code: 'not_found' });
    assert.ok((await orbit.listTrash()).some((n) => n.id === f.id));
    assert.ok(!(await orbit.list()).items.some((n) => n.id === f.id));
    assert.ok(!(await orbit.search('innen')).length);

    await orbit.createFolder('root', 'Alt');
    const restored = await orbit.restore(f.id);
    assert.equal(restored.name, 'Alt (2)');
    assert.equal((await orbit.read(inner.id)).data, 'innen');

    const c = await rpc(db, 'jonas', 'orbit_content', { p_id: inner.id });
    await orbit.trash(f.id);
    await orbit.purge(f.id);
    await assert.rejects(orbit.get(f.id), { code: 'not_found' });
    await assert.rejects(orbit.get(inner.id), { code: 'not_found' });
    assert.ok(!supabase.blobs.has(`orbit/${c.data.path}`), 'Inhalt ist aus dem Storage gelöscht');
  });

  test('Objekte, die eine Version noch braucht, lassen sich nicht löschen', async () => {
    const f = await orbit.upload('root', 'wichtig.txt', 'bleibt');
    const c = await rpc(db, 'jonas', 'orbit_content', { p_id: f.id });
    const { data } = await supabase.storage.from('orbit').remove([c.data.path]);
    assert.equal(data.length, 0);
    assert.equal((await orbit.read(f.id)).data, 'bleibt');
  });

  test('Pfade für Apps und „zuletzt“', async () => {
    await assert.rejects(orbit.resolve('Apps/Grid'), { code: 'not_found' });
    const grid = await orbit.ensureFolder('Apps/Grid');
    assert.deepEqual(grid.path.map((p) => p.name), ['Meine Dateien', 'Apps', 'Grid']);
    assert.equal((await orbit.ensureFolder('/Apps/Grid/')).id, grid.id);
    await orbit.upload(grid.id, 'Budget.grid', '{}');
    const recent = await orbit.recent({ app: 'grid' });
    assert.equal(recent[0].name, 'Budget.grid');
    assert.equal(recent[0].parentName, 'Grid');
  });

  test('Suche', async () => {
    assert.ok((await orbit.search('notiz')).some((h) => h.name === 'Notizen.txt'));
    assert.deepEqual(await orbit.search('100%_'), []);
  });

  test('Änderungsprotokoll', async () => {
    const { cursor } = await orbit.changes();
    const f = await orbit.upload('root', 'neu.txt', 'n');
    await orbit.rename(f.id, 'neuer.txt');
    const { changes, cursor: next } = await orbit.changes(cursor);
    assert.deepEqual(changes.map((x) => x.action), ['created', 'renamed']);
    assert.ok(next > cursor);
  });

  test('Speicherplatz-Grenze (Tarif aus profiles)', async () => {
    const { orbit: small } = client('klein');
    await small.me();
    // 15 GB „verbrauchen“, ohne sie hochzuladen
    await db.query("insert into public.orbit_versions (id, node_id, owner_id, n, object_path, size) select gen_random_uuid(), id, owner_id, 1, 'klein/fake', 15::bigint*1024*1024*1024 from public.orbit_nodes where owner_id = 'klein' and parent_id is null");
    await assert.rejects(small.upload('root', 'zuviel.txt', 'x'), { code: 'quota_exceeded' });
    await db.query("insert into public.profiles (id, plan) values ('klein', 'plus')");
    const ok = await small.upload('root', 'passt.txt', 'x');
    assert.equal(ok.name, 'passt.txt');
  });
});

describe('Freigaben', () => {
  test('Freigabelink für Ordner – ohne Anmeldung', async () => {
    const { orbit: a } = client('teilt');
    const anon = new Orbit({ supabase: fakeSupabase(() => db, () => null) });
    await db.query("insert into public.profiles (id, display_name) values ('teilt', 'Lena Muster')");
    const folder = await a.createFolder('root', 'Klassenfotos');
    const sub = await a.createFolder(folder.id, 'Ausflug');
    const pic = await a.upload(sub.id, 'bild.txt', 'pixel');
    const secret = await a.upload('root', 'geheim.txt', 'nein');
    const share = await a.share(folder.id);

    const view = await anon.publicView(share.token);
    assert.equal(view.node.name, 'Klassenfotos');
    assert.equal(view.share.owner, 'Lena Muster');
    assert.deepEqual(view.path.map((p) => p.name), ['Klassenfotos']);
    assert.equal(view.items[0].name, 'Ausflug');

    const inner = await anon.publicView(share.token, sub.id);
    assert.deepEqual(inner.path.map((p) => p.name), ['Klassenfotos', 'Ausflug']);
    assert.equal(await anon.publicUrl(share.token, pic.id), `signed://orbit/${(await rpc(db, 'teilt', 'orbit_content', { p_id: pic.id })).data.path}`);

    // Außerhalb der Freigabe: weder per Funktion noch direkt im Storage erreichbar
    await assert.rejects(anon.publicView(share.token, secret.id), { code: 'not_found' });
    const secretPath = (await rpc(db, 'teilt', 'orbit_content', { p_id: secret.id })).data.path;
    assert.equal((await asUser(db, null, 'select 1 from storage.objects where name = $1', [secretPath])).rows.length, 0);

    await a.unshare(share.token);
    await assert.rejects(anon.publicView(share.token), { code: 'share_not_found' });
    await assert.rejects(anon.publicUrl(share.token, pic.id), { code: 'share_not_found' });
    const picPath = (await rpc(db, 'teilt', 'orbit_content', { p_id: pic.id })).data.path;
    assert.equal((await asUser(db, null, 'select 1 from storage.objects where name = $1', [picPath])).rows.length, 0);
  });

  test('abgelaufene und gelöschte Freigaben', async () => {
    const { orbit: a } = client('teilt2');
    const anon = new Orbit({ supabase: fakeSupabase(() => db, () => null) });
    const f = await a.upload('root', 'kurz.txt', 'k');
    const share = await a.share(f.id, { expiresInDays: 1 });
    assert.equal((await anon.publicView(share.token)).node.name, 'kurz.txt');
    await db.query("update public.orbit_shares set expires_at = now() - interval '1 minute' where token = $1", [share.token]);
    await assert.rejects(anon.publicView(share.token), { code: 'share_not_found' });

    const s2 = await a.share(f.id);
    await a.trash(f.id);
    await assert.rejects(anon.publicView(s2.token), { code: 'share_not_found' });
    await assert.rejects(client('fremd').orbit.unshare(s2.token), { code: 'not_found' });
  });
});
