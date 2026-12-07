// Storage: Upstash Redis (REST) on Vercel, a local JSON file otherwise. Same small command set for both,
// so the rest of the app never knows which one it is talking to.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AsyncLocalStorage } from "node:async_hooks";

const URL_ = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
export const REMOTE = !!(URL_ && TOKEN);

async function redis(...command) {
  const res = await fetch(URL_, { method: "POST", headers: { authorization: `Bearer ${TOKEN}` }, body: JSON.stringify(command.map(String)) });
  const body = await res.json();
  if (body.error) throw new Error("storage: " + body.error);
  return body.result;
}

// Local: the whole store is one JSON file, read and written on every call. Each call is synchronous, so calls
// never interleave inside one process, and a second process (node staff.mjs) sees changes at once.
// shortcut: rewrites the whole file per write; fine for one cafe on a laptop, Upstash is the production path.
const dir = process.env.DATA_DIR || join(import.meta.dirname, "data");
const file = join(dir, "kv.json");
function local(fn) {
  // Vercel's disk is read-only and wiped: refuse clearly instead of losing stamps
  if (process.env.VERCEL) throw Object.assign(new Error("storage is not connected yet: add Upstash Redis to this Vercel project"), { status: 503 });
  mkdirSync(dir, { recursive: true });
  const db = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : { s: {}, l: {}, h: {}, x: {} };
  const now = Date.now();
  for (const [k, t] of Object.entries(db.x)) if (t <= now) { delete db.s[k]; delete db.x[k]; }
  const before = JSON.stringify(db);
  const out = fn(db, now);
  const after = JSON.stringify(db);
  if (after !== before) {
    writeFileSync(file + ".tmp", after, { mode: 0o600 });
    renameSync(file + ".tmp", file);
  }
  return out;
}
const slice = (list, start, stop) => {
  const n = list.length;
  const a = start < 0 ? Math.max(n + start, 0) : start;
  const b = stop < 0 ? n + stop : Math.min(stop, n - 1);
  return list.slice(a, b + 1);
};

const base = REMOTE
  ? {
      get: (k) => redis("GET", k),
      set: async (k, v, { nx = false, px } = {}) => (await redis("SET", k, v, ...(nx ? ["NX"] : []), ...(px ? ["PX", Math.max(1, Math.round(px))] : []))) === "OK",
      del: (k) => redis("DEL", k),
      incr: async (k, ttlMs) => {
        const n = await redis("INCR", k);
        if (n === 1) await redis("PEXPIRE", k, ttlMs);
        return n;
      },
      rpush: (k, v) => redis("RPUSH", k, v),
      lrange: (k, start = 0, stop = -1) => redis("LRANGE", k, start, stop),
      hset: (k, f, v) => redis("HSET", k, f, v),
      hget: (k, f) => redis("HGET", k, f),
      hdel: (k, f) => redis("HDEL", k, f),
      hgetall: async (k) => {
        const flat = (await redis("HGETALL", k)) || [];
        const o = {};
        for (let i = 0; i < flat.length; i += 2) o[flat[i]] = flat[i + 1];
        return o;
      },
    }
  : {
      get: async (k) => local((db) => db.s[k] ?? null),
      set: async (k, v, { nx = false, px } = {}) => local((db, now) => {
        if (nx && db.s[k] !== undefined) return false;
        db.s[k] = String(v);
        if (px) db.x[k] = now + px; else delete db.x[k];
        return true;
      }),
      del: async (k) => local((db) => { delete db.s[k]; delete db.x[k]; delete db.l[k]; delete db.h[k]; }),
      incr: async (k, ttlMs) => local((db, now) => {
        const n = Number(db.s[k] || 0) + 1;
        db.s[k] = String(n);
        if (n === 1) db.x[k] = now + ttlMs;
        return n;
      }),
      rpush: async (k, v) => local((db) => (db.l[k] ||= []).push(String(v))),
      lrange: async (k, start = 0, stop = -1) => local((db) => slice(db.l[k] || [], start, stop)),
      hset: async (k, f, v) => local((db) => { (db.h[k] ||= {})[f] = String(v); }),
      hget: async (k, f) => local((db) => db.h[k]?.[f] ?? null),
      hdel: async (k, f) => local((db) => { if (db.h[k]) delete db.h[k][f]; }),
      hgetall: async (k) => local((db) => ({ ...(db.h[k] || {}) })),
    };

// Namespaces: the practice cafe runs the same code on keys starting "demo:", so it can never touch the real
// log, cards, staff or keys. space.run("demo:", fn) puts everything fn does into that namespace.
export const space = new AsyncLocalStorage();
export const spaceName = () => space.getStore() || "";
export const kv = Object.fromEntries(Object.entries(base).map(([name, fn]) => [name, (k, ...rest) => fn(spaceName() + k, ...rest)]));

// One writer at a time across every server instance (two tills, two Vercel functions).
export async function withLock(name, fn) {
  const key = "lock:" + name;
  for (let i = 0; i < 100; i++) {
    if (await kv.set(key, "1", { nx: true, px: 15000 })) {
      try {
        return await fn();
      } finally {
        await kv.del(key);
      }
    }
    await new Promise((ok) => setTimeout(ok, 50 + Math.random() * 50));
  }
  throw Object.assign(new Error("busy, try again"), { status: 503 });
}
