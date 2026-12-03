// Testumgebung: echtes Postgres (PGlite, läuft in Node) mit den Supabase-Migrationen
// und ein nachgebauter Supabase-Client, damit auch das SDK getestet werden kann.
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const migrations = path.resolve(here, '../../supabase/migrations');
// Firebase-Projekt-ID so, wie sie in der Profil-Migration steht (Platzhalter oder echte ID).
const PROJECT = (() => {
  for (const f of readdirSync(migrations).filter((f) => f.endsWith('.sql'))) {
    const m = /firebase_project_id\(\)[\s\S]*?select '([^']+)'::text/.exec(readFileSync(path.join(migrations, f), 'utf8'));
    if (m) return m[1];
  }
  throw new Error('firebase_project_id() nicht gefunden');
})();

export const claims = (uid) => (uid
  ? JSON.stringify({ iss: `https://securetoken.google.com/${PROJECT}`, aud: PROJECT, sub: uid })
  : '');

export async function createDb() {
  const db = new PGlite();
  await db.exec(readFileSync(path.join(here, 'supabase-stub.sql'), 'utf8'));
  for (const f of readdirSync(migrations).filter((f) => f.endsWith('.sql')).sort()) {
    await db.exec(readFileSync(path.join(migrations, f), 'utf8'));
  }
  return db;
}

/** SQL als Browser (Rolle anon, mit Firebase-Token von uid) ausführen. */
export async function asUser(db, uid, sql, params = []) {
  return db.transaction(async (tx) => {
    await tx.query("select set_config('request.jwt.claims', $1, true)", [claims(uid)]);
    await tx.exec('set local role anon');
    return tx.query(sql, params);
  });
}

/** Wie supabase.rpc(): benannte Parameter, Ergebnis oder { error }. */
export async function rpc(db, uid, fn, args = {}) {
  const keys = Object.keys(args).filter((k) => args[k] !== undefined);
  const list = keys.map((k, i) => `${k} => $${i + 1}`).join(', ');
  try {
    const res = await asUser(db, uid, `select public.${fn}(${list}) as r`, keys.map((k) => toParam(args[k])));
    return { data: res.rows[0].r, error: null };
  } catch (e) {
    return { data: null, error: { message: e.message, hint: e.hint, details: e.detail, code: e.code } };
  }
}

const toParam = (v) => (v !== null && typeof v === 'object' ? JSON.stringify(v) : v);

/** Nachgebauter Supabase-Client (rpc + storage), Inhalte liegen im Speicher. */
export function fakeSupabase(dbOrGetter, getUid) {
  const blobs = new Map();
  const getDb = typeof dbOrGetter === 'function' ? dbOrGetter : () => dbOrGetter;
  const client = {
    blobs,
    rpc: (fn, args) => rpc(getDb(), getUid(), fn, args),
    storage: {
      from(bucket) {
        return {
          async upload(name, body, opts = {}) {
            const bytes = await toBytes(body);
            try {
              await asUser(getDb(), getUid(), 'insert into storage.objects (bucket_id, name, owner_id, metadata) values ($1, $2, $3, $4)',
                [bucket, name, getUid(), JSON.stringify({ size: bytes.length, mimetype: opts.contentType || 'application/octet-stream' })]);
            } catch (e) {
              return { data: null, error: { message: e.message, statusCode: '403' } };
            }
            blobs.set(`${bucket}/${name}`, bytes);
            return { data: { path: name }, error: null };
          },
          async download(name) {
            const res = await asUser(getDb(), getUid(), 'select metadata from storage.objects where bucket_id = $1 and name = $2', [bucket, name]);
            if (!res.rows.length) return { data: null, error: { message: 'Object not found', statusCode: '404' } };
            return { data: new Blob([blobs.get(`${bucket}/${name}`)], { type: res.rows[0].metadata.mimetype }), error: null };
          },
          async remove(names) {
            const removed = [];
            for (const name of names) {
              const res = await asUser(getDb(), getUid(), 'delete from storage.objects where bucket_id = $1 and name = $2 returning name', [bucket, name]);
              if (res.rows.length) { blobs.delete(`${bucket}/${name}`); removed.push({ name }); }
            }
            return { data: removed, error: null };
          },
          async createSignedUrl(name) {
            const res = await asUser(getDb(), getUid(), 'select 1 from storage.objects where bucket_id = $1 and name = $2', [bucket, name]);
            if (!res.rows.length) return { data: null, error: { message: 'Object not found' } };
            return { data: { signedUrl: `signed://${bucket}/${name}` }, error: null };
          },
        };
      },
    },
  };
  return client;
}

async function toBytes(body) {
  if (typeof body === 'string') return new TextEncoder().encode(body);
  if (body instanceof Blob) return new Uint8Array(await body.arrayBuffer());
  if (body instanceof ArrayBuffer) return new Uint8Array(body);
  return new Uint8Array(body);
}
