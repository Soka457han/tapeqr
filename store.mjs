// Cards and the append-only stamp log. One process, small cafe: JSON files with sync writes.
// shortcut: whole-file JSON for cards; move to SQLite when a cafe passes ~50k cards.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { join } from "node:path";

const dir = process.env.DATA_DIR || join(import.meta.dirname, "data");
mkdirSync(dir, { recursive: true });
const cardsFile = join(dir, "cards.json");
const logFile = join(dir, "log.jsonl");
const keyFile = join(dir, "signing-key.pem");

// Each log entry is signed by the cafe's server key, so a copy of the log can be checked offline.
if (!existsSync(keyFile)) {
  const { privateKey } = generateKeyPairSync("ed25519");
  writeFileSync(keyFile, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
}
const privateKey = createPrivateKey(readFileSync(keyFile));
export const publicKeyHex = createPublicKey(privateKey).export({ type: "spki", format: "der" }).subarray(-32).toString("hex");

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
export const cardRef = (code) => createHash("sha256").update("tapeqr-card:" + code).digest("hex").slice(0, 16);

export function createCard() {
  let code;
  do code = Array.from(randomBytes(8), (b) => ALPHABET[b % ALPHABET.length]).join("");
  while (cards[code]);
  cards[code] = { count: 0, created: new Date().toISOString(), lastStamp: null, stamps: 0, redeemed: 0 };
  saveCards();
  return code;
}
export const getCard = (code) => cards[code] || null;
export const allCards = () => Object.values(cards);
export function updateCard(code, patch) {
  Object.assign(cards[code], patch);
  saveCards();
}

// Log: each line = entry with prev hash, own hash and signature. Field order is fixed for hashing.
export const LOG_FIELDS = ["seq", "at", "kind", "card", "staff", "action", "before", "after", "unlocked", "chip", "chain", "ref", "prev"];
export const entryHash = (e) => createHash("sha256").update(JSON.stringify(LOG_FIELDS.map((k) => e[k] ?? null))).digest("hex");

let log = existsSync(logFile)
  ? readFileSync(logFile, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line))
  : [];
export const readLog = () => log;

export function appendLog(fields) {
  const entry = { seq: log.length, at: new Date().toISOString(), ...fields, prev: log.at(-1)?.hash ?? "0".repeat(64) };
  entry.hash = entryHash(entry);
  entry.sig = sign(null, Buffer.from(entry.hash, "hex"), privateKey).toString("hex");
  appendFileSync(logFile, JSON.stringify(entry) + "\n");
  log.push(entry);
  return entry;
}
