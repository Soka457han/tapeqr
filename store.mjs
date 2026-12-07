// Cards and the append-only stamp log. One process, small cafe: JSON files with sync writes.
// shortcut: whole-file JSON for cards; move to SQLite when a cafe passes ~50k cards.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createHash, createHmac, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { join } from "node:path";

const dir = process.env.DATA_DIR || join(import.meta.dirname, "data");
mkdirSync(dir, { recursive: true });
const cardsFile = join(dir, "cards.json");
const logFile = join(dir, "log.jsonl");
const keyFile = join(dir, "signing-key.pem");
const refKeyFile = join(dir, "ref-key");

// Each log entry is signed by the cafe's server key, so a copy of the log can be checked offline.
if (!existsSync(keyFile)) {
  const { privateKey } = generateKeyPairSync("ed25519");
  writeFileSync(keyFile, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
}
const privateKey = createPrivateKey(readFileSync(keyFile));
export const publicKeyHex = createPublicKey(privateKey).export({ type: "spki", format: "der" }).subarray(-32).toString("hex");

// Card refs in the public log are keyed with a server secret, so nobody can brute-force codes from the log.
if (!existsSync(refKeyFile)) writeFileSync(refKeyFile, randomBytes(32).toString("hex"), { mode: 0o600 });
const refKey = readFileSync(refKeyFile, "utf8").trim();

let cards = existsSync(cardsFile) ? JSON.parse(readFileSync(cardsFile, "utf8")) : {};
const saveCards = () => {
  writeFileSync(cardsFile + ".tmp", JSON.stringify(cards));
  renameSync(cardsFile + ".tmp", cardsFile);
};

const ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"; // no 0/O, 1/I/L: read aloud at a counter
export function normalizeCode(code) {
  const c = String(code || "").toUpperCase().replace(/[^0-9A-Z]/g, "");
  if (c.length !== 8 || [...c].some((ch) => !ALPHABET.includes(ch))) throw new Error("card code is 8 letters and digits");
  return c;
}
export const prettyCode = (c) => c.slice(0, 4) + "-" + c.slice(4);
// Public log shows this instead of the code, so the code stays the guest's secret.
export const cardRef = (code) => createHmac("sha256", refKey).update(code).digest("hex").slice(0, 16);

export function createCard() {
  let code;
  do code = Array.from(randomBytes(8), (b) => ALPHABET[b % ALPHABET.length]).join("");
  while (cards[code]);
  cards[code] = { created: new Date().toISOString() };
  saveCards();
  return code;
}
// Counts come from the log, never from cards.json: the log is the record, cards.json only holds profiles.
const fresh = () => ({ count: 0, stamps: 0, redeemed: 0, lastStamp: null });
const tally = new Map(); // ref -> counts
function count(e) {
  if (e.kind !== "action") return;
  const t = tally.get(e.card) || fresh();
  t.count = e.after;
  if (e.action === "stamp") { t.stamps++; t.lastStamp = e.at; } else t.redeemed++;
  tally.set(e.card, t);
}
export const getCard = (code) => (cards[code] ? { ...cards[code], ...(tally.get(cardRef(code)) || fresh()) } : null);
export const allCards = () => Object.keys(cards).map(getCard);
export function setProfile(code, { name, phone4 }) {
  Object.assign(cards[code], { name, phone4 });
  saveCards();
}
// Staff search when the guest has no code with them: first name and last 4 phone digits must both match.
export const findCards = (name, phone4) =>
  Object.entries(cards).filter(([, c]) => c.phone4 === phone4 && c.name?.toLowerCase() === name.toLowerCase()).map(([code]) => code);

// Log: each line = entry with prev hash, own hash and signature. Field order is fixed for hashing.
export const LOG_FIELDS = ["seq", "at", "kind", "card", "staff", "action", "before", "after", "unlocked", "chip", "chain", "ref", "prev"];
export const entryHash = (e) => createHash("sha256").update(JSON.stringify(LOG_FIELDS.map((k) => e[k] ?? null))).digest("hex");

let log = existsSync(logFile)
  ? readFileSync(logFile, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line))
  : [];
log.forEach(count);
export const readLog = () => log;

export function appendLog(fields) {
  const entry = { seq: log.length, at: new Date().toISOString(), ...fields, prev: log.at(-1)?.hash ?? "0".repeat(64) };
  entry.hash = entryHash(entry);
  entry.sig = sign(null, Buffer.from(entry.hash, "hex"), privateKey).toString("hex");
  appendFileSync(logFile, JSON.stringify(entry) + "\n");
  log.push(entry);
  count(entry);
  return entry;
}
