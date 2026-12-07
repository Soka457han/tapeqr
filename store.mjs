// Cards and the append-only stamp log, on kv.mjs (Upstash on Vercel, a file locally).
// The log is the record: card counts are always rebuilt from it, never stored on their own.
import { createHash, createHmac, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { kv, withLock, spaceName } from "./kv.mjs";

// Keys are made once, on first use, and kept in storage. "nx" means two cold starts can't both make one.
async function once(name, make) {
  await kv.set("key:" + name, make(), { nx: true });
  return kv.get("key:" + name);
}
const keysBySpace = new Map(); // each namespace (real cafe, practice cafe) has its own keys
function getKeys() {
  const name = spaceName();
  if (!keysBySpace.has(name)) keysBySpace.set(name, loadKeys().catch((error) => { keysBySpace.delete(name); throw error; }));
  return keysBySpace.get(name);
}
async function loadKeys() {
  const pem = await once("signing", () => generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }));
  const privateKey = createPrivateKey(pem);
  return {
    privateKey,
    publicKeyHex: createPublicKey(privateKey).export({ type: "spki", format: "der" }).subarray(-32).toString("hex"),
    ref: await once("ref", () => randomBytes(32).toString("hex")), // keys the card refs, so codes can't be brute-forced from the log
  };
}
export const publicKeyHex = async () => (await getKeys()).publicKeyHex;

const ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"; // no 0/O, 1/I/L: read aloud at a counter
export function normalizeCode(code) {
  const c = String(code || "").toUpperCase().replace(/[^0-9A-Z]/g, "");
  if (c.length !== 8 || [...c].some((ch) => !ALPHABET.includes(ch))) throw new Error("card code is 8 letters and digits");
  return c;
}
export const prettyCode = (c) => c.slice(0, 4) + "-" + c.slice(4);
// Public log shows this instead of the code, so the code stays the guest's secret.
export const cardRef = async (code) => createHmac("sha256", (await getKeys()).ref).update(code).digest("hex").slice(0, 16);

export async function createCard() {
  for (;;) {
    const code = Array.from(randomBytes(8), (b) => ALPHABET[b % ALPHABET.length]).join("");
    if (await kv.hget("cards", code)) continue;
    await kv.hset("cards", code, JSON.stringify({ created: new Date().toISOString() }));
    return code;
  }
}
export async function getProfile(code) {
  const raw = await kv.hget("cards", code);
  return raw ? JSON.parse(raw) : null;
}
export async function allProfiles() {
  return Object.entries(await kv.hgetall("cards")).map(([code, raw]) => ({ code, ...JSON.parse(raw) }));
}
export async function setProfile(code, { name, phone4 }) {
  await kv.hset("cards", code, JSON.stringify({ ...(await getProfile(code)), name, phone4 }));
}
// Staff search when the guest has no code with them: first name and last 4 phone digits must both match.
export async function findCards(name, phone4) {
  return (await allProfiles()).filter((c) => c.phone4 === phone4 && c.name?.toLowerCase() === name.toLowerCase()).map((c) => c.code);
}

// One card's counts, rebuilt from the log.
export function tally(log, ref) {
  const t = { count: 0, stamps: 0, redeemed: 0, lastStamp: null };
  for (const e of log) {
    if (e.kind !== "action" || e.card !== ref) continue;
    t.count = e.after;
    if (e.action === "stamp") { t.stamps++; t.lastStamp = e.at; } else t.redeemed++;
  }
  return t;
}

// Log: each line = entry with prev hash, own hash and signature. Field order is fixed for hashing.
export const LOG_FIELDS = ["seq", "at", "kind", "card", "staff", "action", "before", "after", "unlocked", "chip", "chain", "ref", "prev"];
export const entryHash = (e) => createHash("sha256").update(JSON.stringify(LOG_FIELDS.map((k) => e[k] ?? null))).digest("hex");
// shortcut: reads the whole log per request; fine for one cafe (thousands of lines), page it past ~50k.
export const readLog = async () => (await kv.lrange("log")).map((line) => JSON.parse(line));

// Read the log, decide, append: all under one lock, so two tills can't both pass the same check.
// decide(log) returns the fields to append, null to write nothing, or throws to refuse.
export async function transact(decide) {
  return withLock("log", async () => {
    const log = await readLog();
    const fields = await decide(log);
    if (!fields) return null; // decide found nothing to write
    const { privateKey } = await getKeys();
    const entry = { seq: log.length, at: new Date().toISOString(), ...fields, prev: log.at(-1)?.hash ?? "0".repeat(64) };
    entry.hash = entryHash(entry);
    entry.sig = sign(null, Buffer.from(entry.hash, "hex"), privateKey).toString("hex");
    await kv.rpush("log", JSON.stringify(entry));
    return entry;
  });
}
export const appendLog = (fields) => transact(() => fields);

// Read-change-write of the staff list under its own lock, so two owners editing at once don't lose a change.
export async function transactStaff(change) {
  return withLock("staff", async () => {
    const list = await change(JSON.parse((await kv.get("staff")) || "[]"));
    await kv.set("staff", JSON.stringify(list));
    return list;
  });
}
