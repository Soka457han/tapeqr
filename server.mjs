import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { extname, join } from "node:path";
import QRCode from "qrcode";
import { crossCheck, knownVector, readChip, stepOnChain, CHAIN_ID, PROCESSOR, CIRCUIT_ID, FACTORY, RPCS } from "./circuit.mjs";
import { buildStampCard, stepCard } from "./stampcard.mjs";
import * as store from "./store.mjs";
import { anchorAddress, anchorIfDue, unanchored, ANCHOR_ON } from "./anchor.mjs";

const port = Number(process.env.PORT || 4173);
const host = process.env.HOST || "127.0.0.1";
const CAFE = process.env.CAFE_NAME || "Desert Cafe";
const REWARD = process.env.REWARD || "a free mint tea";
const GOAL = Number(process.env.GOAL || 5);
const COOLDOWN_MS = Number(process.env.COOLDOWN_SEC ?? 120) * 1000; // one stamp per card per 2 minutes: stops double taps at the till
const chip = buildStampCard(GOAL);
// After tape-out: CHIP_PROCESSOR + CHIP_ID point at the real chip, and every stamp is asked of it.
const LIVE = process.env.CHIP_PROCESSOR && process.env.CHIP_ID ? { processor: process.env.CHIP_PROCESSOR, id: Number(process.env.CHIP_ID) } : null;
if (LIVE) {
  const onChain = await readChip(LIVE.processor, LIVE.id);
  if (onChain.netlist !== chip.netlistHex || onChain.nIn !== chip.nIn || onChain.nOut !== chip.nOut) {
    throw new Error(`circuit ${LIVE.id} on ${LIVE.processor} is not this cafe's goal-${GOAL} chip; check GOAL, CHIP_PROCESSOR and CHIP_ID`);
  }
}

// The second opinion for one logged action: the taped-out chip when there is one, else the public adder.
async function chainCheck(e) {
  if (!LIVE) return crossCheck(e.before, e.action, e.after, e.unlocked, GOAL);
  const r = await stepOnChain(LIVE.processor, LIVE.id, e.chip.stateIn, e.chip.inputs);
  if (r.stateOut !== e.chip.stateOut || r.outputs !== e.chip.outputs) throw new Error("the chip on X Layer disagrees");
  return { chainId: CHAIN_ID, processor: LIVE.processor, circuitId: LIVE.id, step: r };
}
const root = join(import.meta.dirname, "public");
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".webmanifest": "application/manifest+json" };

// Staff: one PIN per person, so every stamp names who gave it. First run writes random PINs once.
const staffFile = join(process.env.DATA_DIR || join(import.meta.dirname, "data"), "staff.json");
const hashPin = (pin, salt) => scryptSync(String(pin), salt, 32).toString("hex");
if (!existsSync(staffFile)) {
  const people = [["Owner", "owner"], ["Staff 1", "staff"]].map(([name, role]) => {
    const pin = String(100000 + (randomBytes(4).readUInt32BE() % 900000));
    const salt = randomBytes(16).toString("hex");
    console.log(`First run: ${name} (${role}) PIN ${pin}. Change names and PINs with: node staff.mjs`);
    return { name, role, salt, pinHash: hashPin(pin, salt) };
  });
  writeFileSync(staffFile, JSON.stringify(people, null, 2), { mode: 0o600 });
}
const staff = () => JSON.parse(readFileSync(staffFile, "utf8"));

const sessions = new Map(); // token -> { name, role, exp, idle }
const failures = new Map(); // ip -> { n, until }
let globalFails = []; // times of wrong PINs from anywhere: caps guessing even when the attacker rotates IPs
const IDLE_MS = 30 * 60e3;

// Fixed-window rate limit per IP and kind; small cafe, one process, memory is enough.
const hits = new Map();
function limit(ip, kind, max, windowMs) {
  const k = kind + ip;
  const now = Date.now();
  const h = hits.get(k);
  if (!h || h.until < now) return void hits.set(k, { n: 1, until: now + windowMs });
  if (++h.n > max) throw fail(429, "too many requests, try again in a few minutes");
}
setInterval(() => { const now = Date.now(); for (const [k, h] of hits) if (h.until < now) hits.delete(k); }, 60e3).unref();
const fail = (status, message) => Object.assign(new Error(message), { status });

function send(res, status, body, type = "application/json; charset=utf-8", extra = {}) {
  res.writeHead(status, {
    "content-type": type,
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "content-security-policy": `default-src 'self'; connect-src 'self' ${RPCS.join(" ")}; img-src 'self' data:; style-src 'self'; script-src 'self'; frame-ancestors 'none'`,
    ...extra,
  });
  res.end(body);
}
const json = (res, obj, status = 200, extra) => send(res, status, JSON.stringify(obj), undefined, extra);

async function readBody(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 4096) throw fail(413, "request too large");
    chunks.push(chunk);
  }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
}

function who(req) {
  const token = /(?:^|;\s*)desk=([a-f0-9]{64})/.exec(req.headers.cookie || "")?.[1];
  const s = token && sessions.get(token);
  const now = Date.now();
  // a removed or demoted staff member is signed out at once; an idle tablet signs out after 30 minutes
  if (!s || s.exp < now || s.idle < now || !staff().some((p) => p.name === s.name && p.role === s.role)) {
    if (s) sessions.delete(token);
    return null;
  }
  s.idle = now + IDLE_MS;
  return { ...s, token };
}
function need(req, role) {
  const s = who(req);
  if (!s || (role === "owner" && s.role !== "owner")) throw fail(401, "sign in at the desk first");
  return s;
}
const baseUrl = (req) =>
  process.env.PUBLIC_URL || (req.headers["x-forwarded-proto"] === "https" ? "https://" : "http://") + req.headers.host;

function cardView(code) {
  const card = store.getCard(code);
  if (!card) throw fail(404, "no card with that code");
  const ref = store.cardRef(code);
  const history = store.readLog().filter((e) => e.card === ref && e.kind === "action").slice(-10).map((e) => ({ at: e.at, action: e.action }));
  return { code: store.prettyCode(code), ref, count: card.count, goal: GOAL, reward: REWARD, cafe: CAFE, unlocked: card.count >= GOAL, history, saved: !!card.name };
}

async function act(req, action) {
  const s = need(req, "staff");
  const code = store.normalizeCode((await readBody(req)).code);
  // From here to the log write nothing awaits, so two taps or two tills can't both pass the checks.
  const card = store.getCard(code);
  if (!card) throw fail(404, "no card with that code");
  if (action === "stamp" && card.lastStamp && Date.now() - Date.parse(card.lastStamp) < COOLDOWN_MS) {
    throw fail(409, "this card was stamped in the last 2 minutes");
  }
  const r = stepCard(chip, card.count, action);
  if (!r.accepted) throw fail(409, action === "redeem" ? "not enough stamps yet" : "card is full: give the reward first");
  const entry = store.appendLog({
    kind: "action", card: store.cardRef(code), staff: s.name, action,
    before: card.count, after: r.count, unlocked: r.unlocked,
    chip: { stateIn: r.stateIn, inputs: r.inputs, stateOut: r.stateOut, outputs: r.outputs },
    chain: { pending: true },
  });
  checkSoon(); // X Layer check runs after the answer, so the till never waits on the chain
  return { ...cardView(code), entry: { seq: entry.seq, hash: entry.hash } };
}

function report() {
  const now = Date.now();
  const day = 864e5;
  const cards = store.allCards();
  const log = store.readLog();
  const actions = log.filter((e) => e.kind === "action");
  const since = (ms) => actions.filter((e) => now - Date.parse(e.at) < ms);
  const byStaff = {};
  for (const e of since(7 * day)) if (e.action === "stamp") byStaff[e.staff] = (byStaff[e.staff] || 0) + 1;
  const checks = log.filter((e) => e.kind === "recheck");
  const checked = new Set(checks.map((e) => e.ref));
  return {
    cards: cards.length,
    returning: cards.filter((c) => c.stamps >= 2).length,
    activeLast30: cards.filter((c) => c.lastStamp && now - Date.parse(c.lastStamp) < 30 * day).length,
    notBackIn30: cards.filter((c) => c.lastStamp && now - Date.parse(c.lastStamp) >= 30 * day).length,
    stampsToday: actions.filter((e) => e.action === "stamp" && Date.parse(e.at) >= new Date().setHours(0, 0, 0, 0)).length,
    stamps7d: since(7 * day).filter((e) => e.action === "stamp").length,
    rewards7d: since(7 * day).filter((e) => e.action === "redeem").length,
    rewardsAll: actions.filter((e) => e.action === "redeem").length,
    byStaff7d: byStaff,
    pendingChecks: actions.filter((e) => e.chain?.pending && !checked.has(e.seq)).length,
    failedChecks: checks.filter((e) => e.chain?.failed).length,
    anchor: { on: ANCHOR_ON, address: anchorAddress, last: log.findLast((e) => e.kind === "anchor")?.at ?? null, waiting: unanchored().length },
    recent: actions.slice(-15).reverse().map((e) => ({ at: e.at, staff: e.staff, action: e.action, after: e.after, card: e.card.slice(0, 6) })),
  };
}

// Checks every saved action on X Layer, oldest first. One run at a time; a new action during a run triggers another.
let checking = null;
let again = false;
function checkSoon() {
  if (checking) return void (again = true);
  checking = recheck().catch(() => {}).finally(() => {
    checking = null;
    if (again) { again = false; checkSoon(); }
  });
}
async function recheck() {
  const done = new Set(store.readLog().filter((e) => e.kind === "recheck").map((e) => e.ref));
  let n = 0;
  for (const e of store.readLog().filter((x) => x.kind === "action" && x.chain?.pending && !done.has(x.seq))) {
    let chain;
    try {
      chain = await chainCheck(e);
    } catch (error) {
      if (!/disagree|had not reached/.test(error.message)) break; // chain unreachable: try again later
      chain = { failed: error.message };
      console.log(`Entry ${e.seq}: X Layer disagrees with the local chip: ${error.message}`);
    }
    store.appendLog({ kind: "recheck", ref: e.seq, chain });
    n++;
  }
  return { rechecked: n };
}
setInterval(() => { checkSoon(); anchorIfDue(); }, 5 * 60e3).unref();
checkSoon();

async function route(req, res) {
  const url = new URL(req.url, "http://x");
  const path = url.pathname;
  const ip = req.socket.remoteAddress;
  const get = req.method === "GET";
  const post = req.method === "POST";
  if (get && path === "/api/config") return json(res, { cafe: CAFE, reward: REWARD, goal: GOAL });
  if (post && path === "/api/cards") return limit(ip, "new", 20, 3600e3), json(res, cardView(store.createCard()));
  const cardPath = path.match(/^\/api\/cards\/([A-Za-z0-9-]+)(\/qr\.svg|\/profile)?$/);
  if (post && cardPath?.[2] === "/profile") {
    limit(ip, "card", 60, 60e3);
    const code = store.normalizeCode(cardPath[1]);
    if (!store.getCard(code)) throw fail(404, "no card with that code");
    const body = await readBody(req);
    const name = String(body.name || "").trim().slice(0, 30);
    const phone4 = String(body.phone4 || "").trim();
    if (!name || !/^\d{4}$/.test(phone4)) throw fail(400, "first name and the last 4 digits of your phone, please");
    store.setProfile(code, { name, phone4 });
    return json(res, cardView(code));
  }
  if (get && cardPath) {
    if (!who(req)) limit(ip, "card", 60, 60e3); // slows code guessing; staff at the till are exempt
    const code = store.normalizeCode(cardPath[1]);
    if (!cardPath[2]) return json(res, cardView(code));
    if (!store.getCard(code)) throw fail(404, "no card with that code");
    return send(res, 200, await QRCode.toString("TQR:" + code, { type: "svg", margin: 1 }), types[".svg"]);
  }
  if (post && path === "/api/login") {
    const f = failures.get(ip);
    if (f && f.n >= 5 && f.until > Date.now()) throw fail(429, "too many wrong PINs, wait 10 minutes");
    globalFails = globalFails.filter((t) => Date.now() - t < 6e5);
    if (globalFails.length >= 30) throw fail(429, "too many wrong PINs on this desk, wait 10 minutes");
    const pin = String((await readBody(req)).pin || "");
    const person = staff().find((p) => timingSafeEqual(Buffer.from(hashPin(pin, p.salt), "hex"), Buffer.from(p.pinHash, "hex")));
    if (!person) {
      failures.set(ip, { n: (f && f.until > Date.now() ? f.n : 0) + 1, until: Date.now() + 6e5 });
      globalFails.push(Date.now());
      throw fail(401, "wrong PIN");
    }
    failures.delete(ip);
    const token = randomBytes(32).toString("hex");
    sessions.set(token, { name: person.name, role: person.role, exp: Date.now() + 12 * 3600e3, idle: Date.now() + IDLE_MS });
    const secure = baseUrl(req).startsWith("https") ? "; Secure" : "";
    return json(res, { name: person.name, role: person.role }, 200, { "set-cookie": `desk=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200${secure}` });
  }
  if (post && path === "/api/logout") {
    const s = who(req);
    if (s) sessions.delete(s.token);
    return json(res, { ok: true }, 200, { "set-cookie": "desk=; Path=/; Max-Age=0" });
  }
  if (get && path === "/api/me") {
    const s = who(req);
    return json(res, s ? { name: s.name, role: s.role } : null);
  }
  if (post && path === "/api/desk/stamp") return json(res, await act(req, "stamp"));
  if (post && path === "/api/desk/redeem") return json(res, await act(req, "redeem"));
  if (get && path === "/api/desk/report") return need(req, "owner"), json(res, report());
  if (post && path === "/api/desk/recheck") return need(req, "owner"), json(res, await recheck());
  if (post && path === "/api/desk/anchor") return need(req, "owner"), json(res, (await anchorIfDue(true)) ?? { nothing: "no new entries since the last anchor" });
  if (get && path === "/api/desk/find") {
    need(req, "staff");
    const codes = store.findCards(String(url.searchParams.get("name") || "").trim(), String(url.searchParams.get("phone4") || "").trim());
    return json(res, codes.map((c) => ({ ...cardView(c), name: store.getCard(c).name })));
  }
  if (get && path === "/api/log") return send(res, 200, store.readLog().map((e) => JSON.stringify(e)).join("\n"), "application/x-ndjson; charset=utf-8");
  if (get && path === "/api/proof") {
    return json(res, {
      cafe: CAFE, goal: GOAL, reward: REWARD,
      chip: { netlist: chip.netlistHex, nIn: chip.nIn, nOut: chip.nOut, nState: chip.nState, gates: chip.gates, format: "TAP-02", tapedOut: !!LIVE, processor: LIVE?.processor, circuitId: LIVE?.id },
      adder: { chainId: CHAIN_ID, factory: FACTORY, processor: PROCESSOR, circuitId: CIRCUIT_ID },
      anchor: { address: anchorAddress, chainId: CHAIN_ID, rpcs: RPCS },
      signingKey: store.publicKeyHex,
      entries: store.readLog().length,
      head: store.readLog().at(-1)?.hash ?? null,
    });
  }
  if (get && path === "/api/check") return json(res, await knownVector());
  if (get && path === "/table.svg") {
    const svg = await QRCode.toString(baseUrl(req) + "/", { type: "svg", margin: 1, color: { dark: "#1a120b", light: "#f3e6d0" } });
    return send(res, 200, svg, types[".svg"]);
  }
  const pages = { "/": "index.html", "/desk": "desk.html", "/proof": "proof.html", "/table": "table.html", "/tapeout": "tapeout.html" };
  const rel = pages[path] || path.replace(/^\/+/, "");
  if (!get || !/^[a-z0-9-]+\.(html|js|mjs|css|svg|webmanifest)$/.test(rel)) return send(res, 404, "not found", "text/plain");
  const file = ["netlist.mjs", "verifier.mjs"].includes(rel) ? join(import.meta.dirname, rel) : join(root, rel); // proof page runs the verifier in the browser
  send(res, 200, await readFile(file), types[extname(file)]);
}

const server = createServer(async (req, res) => {
  try {
    await route(req, res);
  } catch (error) {
    const missing = error.code === "ENOENT";
    json(res, { error: missing ? "not found" : error.message || "request failed" }, error.status || (missing ? 404 : 400));
  }
});

server.listen(port, host, () => {
  console.log(`TapeQR Stamps for ${CAFE} on http://${host}:${port} (goal ${GOAL}, chip ${chip.gates} gates)`);
  console.log(`Anchor wallet ${anchorAddress}${ANCHOR_ON ? "" : " (anchoring off)"}`);
});
