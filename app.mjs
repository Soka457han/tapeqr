// Every route of TapeQR Stamps. Stateless: cards, log, sessions, staff and rate limits live in kv.mjs,
// so the same code runs as one local process (server.mjs) or as Vercel functions (api/index.mjs).
import { readFile } from "node:fs/promises";
import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { extname, join } from "node:path";
import QRCode from "qrcode";
import { waitUntil } from "@vercel/functions";
import { crossCheck, knownVector, readChip, stepOnChain, CHAIN_ID, PROCESSOR, CIRCUIT_ID, FACTORY, RPCS } from "./circuit.mjs";
import { buildStampCard, stepCard } from "./stampcard.mjs";
import * as store from "./store.mjs";
import { kv, REMOTE, space, spaceName } from "./kv.mjs";
import { anchorAddress, anchorIfDue, unanchored, ANCHOR_ON } from "./anchor.mjs";

export const CAFE = process.env.CAFE_NAME || "Desert Cafe";
const REWARD = process.env.REWARD || "a free mint tea";
const GOAL = Number(process.env.GOAL || 5);
const COOLDOWN_MS = Number(process.env.COOLDOWN_SEC ?? 120) * 1000; // one stamp per card per 2 minutes: stops double taps at the till
export const chip = buildStampCard(GOAL);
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

// Staff: one PIN per person, so every stamp names who gave it.
const hashPin = (pin, salt) => scryptSync(String(pin), salt, 32).toString("hex");
const staff = async () => JSON.parse((await kv.get("staff")) || "[]");
// First run on a hosted server: STAFF_SEED holds staff as salted scrypt hashes (made by
// node staff.mjs seed), so no plain PIN is ever stored on the host. Used once, only while storage has no staff.
if (process.env.STAFF_SEED && !(await kv.get("staff"))) await kv.set("staff", JSON.stringify(JSON.parse(process.env.STAFF_SEED)), { nx: true });
// Local first run writes random PINs once and prints them. On Vercel nothing is printed to the logs.
if (!REMOTE && !process.env.VERCEL && !process.env.SETUP_CODE && !(await kv.get("staff"))) {
  const people = [["Owner", "owner"], ["Staff 1", "staff"]].map(([name, role]) => {
    const pin = String(100000 + (randomBytes(4).readUInt32BE() % 900000));
    const salt = randomBytes(16).toString("hex");
    console.log(`First run: ${name} (${role}) PIN ${pin}. Change names and PINs with: node staff.mjs`);
    return { name, role, salt, pinHash: hashPin(pin, salt) };
  });
  await kv.set("staff", JSON.stringify(people), { nx: true });
}

const IDLE_MS = 30 * 60e3;
const fail = (status, message) => Object.assign(new Error(message), { status });
// Fixed-window rate limit per IP and kind, shared by every instance.
async function limit(ip, kind, max, windowMs) {
  if ((await kv.incr(`rl:${kind}:${ip}`, windowMs)) > max) throw fail(429, "too many requests, try again in a few minutes");
}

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

async function who(req) {
  const token = /(?:^|;\s*)desk=([a-f0-9]{64})/.exec(req.headers.cookie || "")?.[1];
  const raw = token && (await kv.get("sess:" + token));
  if (!raw) return null; // gone after 30 idle minutes
  const s = JSON.parse(raw);
  // a removed or demoted staff member is signed out at once
  if (s.exp < Date.now() || !(await staff()).some((p) => p.name === s.name && p.role === s.role)) {
    await kv.del("sess:" + token);
    return null;
  }
  await kv.set("sess:" + token, raw, { px: Math.min(IDLE_MS, s.exp - Date.now()) });
  return { ...s, token };
}
async function need(req, role) {
  const s = await who(req);
  if (!s || (role === "owner" && s.role !== "owner")) throw fail(401, "sign in at the desk first");
  return s;
}
const baseUrl = (req) =>
  process.env.PUBLIC_URL || (req.headers["x-forwarded-proto"] === "https" ? "https://" : "http://") + req.headers.host;

async function cardView(code, log) {
  const profile = await store.getProfile(code);
  if (!profile) throw fail(404, "no card with that code");
  log ??= await store.readLog();
  const ref = await store.cardRef(code);
  const card = store.tally(log, ref);
  const history = log.filter((e) => e.card === ref && e.kind === "action").slice(-10).map((e) => ({ at: e.at, action: e.action }));
  return { code: store.prettyCode(code), ref, count: card.count, goal: GOAL, reward: REWARD, cafe: CAFE, unlocked: card.count >= GOAL, history, saved: !!profile.name };
}

async function act(req, action) {
  const s = await need(req, "staff");
  const code = store.normalizeCode((await readBody(req)).code);
  if (!(await store.getProfile(code))) throw fail(404, "no card with that code");
  const ref = await store.cardRef(code);
  // Check and write under one lock, so two taps or two tills can't both pass the checks.
  const entry = await store.transact((log) => {
    const card = store.tally(log, ref);
    if (action === "stamp" && card.lastStamp && Date.now() - Date.parse(card.lastStamp) < COOLDOWN_MS) {
      throw fail(409, "this card was stamped in the last 2 minutes");
    }
    const r = stepCard(chip, card.count, action);
    if (!r.accepted) throw fail(409, action === "redeem" ? "not enough stamps yet" : "card is full: give the reward first");
    return {
      kind: "action", card: ref, staff: s.name, action,
      before: card.count, after: r.count, unlocked: r.unlocked,
      chip: { stateIn: r.stateIn, inputs: r.inputs, stateOut: r.stateOut, outputs: r.outputs },
      chain: { pending: true },
    };
  });
  checkSoon(); // X Layer check runs after the answer, so the till never waits on the chain
  return { ...(await cardView(code)), entry: { seq: entry.seq, hash: entry.hash } };
}

async function report() {
  const now = Date.now();
  const day = 864e5;
  const log = await store.readLog();
  const cards = await Promise.all((await store.allProfiles()).map(async (p) => store.tally(log, await store.cardRef(p.code))));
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
    anchor: { on: ANCHOR_ON, address: await anchorAddress(), last: log.findLast((e) => e.kind === "anchor")?.at ?? null, waiting: unanchored(log).length },
    recent: actions.slice(-15).reverse().map((e) => ({ at: e.at, staff: e.staff, action: e.action, after: e.after, card: e.card.slice(0, 6) })),
  };
}

// Checks every saved action on X Layer, oldest first. One run per instance at a time; a new action during
// a run triggers another. On Vercel, waitUntil keeps the function alive until the check is written.
const runs = new Map(); // namespace -> { again }: one check run per cafe (real or practice) at a time
function checkSoon() {
  const name = spaceName();
  const run = runs.get(name);
  if (run) return void (run.again = true);
  const me = { again: false };
  runs.set(name, me);
  const done = recheck().catch(() => {}).finally(() => {
    runs.delete(name);
    if (me.again) checkSoon();
  });
  waitUntil(done);
}
const checkedSeqs = (log) => new Set(log.filter((e) => e.kind === "recheck").map((e) => e.ref));
export async function recheck() {
  const log = await store.readLog();
  const done = checkedSeqs(log);
  let n = 0;
  for (const e of log.filter((x) => x.kind === "action" && x.chain?.pending && !done.has(x.seq))) {
    let chain;
    try {
      chain = await chainCheck(e);
    } catch (error) {
      if (!/disagree|had not reached/.test(error.message)) break; // chain unreachable: try again later
      chain = { failed: error.message };
      console.log(`Entry ${e.seq}: X Layer disagrees with the local chip: ${error.message}`);
    }
    // another instance may have checked it meanwhile: write each check once
    if (await store.transact((now) => (checkedSeqs(now).has(e.seq) ? null : { kind: "recheck", ref: e.seq, chain }))) n++;
  }
  return { rechecked: n };
}
// The regular sweep: X Layer checks that didn't finish, then the anchor if one is due.
export async function sweep() {
  return { ...(await recheck()), anchor: await anchorIfDue() };
}

// Owner's staff list: add (or change someone's PIN or role), list, remove. PINs stay unique and there is
// always at least one owner. Changes take effect at once: who() re-reads the list on every request.
async function addStaff({ name, role, pin }) {
  name = String(name || "").trim().slice(0, 30);
  pin = String(pin || "");
  if (!name || !["owner", "staff"].includes(role)) throw fail(400, "a name and a role, please");
  if (!/^\d{6}$/.test(pin)) throw fail(400, "the PIN must be 6 digits");
  return store.transactStaff((list) => {
    const rest = list.filter((p) => p.name !== name);
    if (rest.some((p) => hashPin(pin, p.salt) === p.pinHash)) throw fail(409, "someone else already has that PIN; pick another");
    const salt = randomBytes(16).toString("hex");
    rest.push({ name, role, salt, pinHash: hashPin(pin, salt) });
    if (!rest.some((p) => p.role === "owner")) throw fail(409, "keep at least one owner");
    return rest;
  });
}
async function removeStaff(name, by) {
  if (name === by) throw fail(409, "you can't remove yourself while signed in");
  return store.transactStaff((list) => {
    if (!list.some((p) => p.name === name)) throw fail(404, "no one with that name");
    const rest = list.filter((p) => p.name !== name);
    if (!rest.some((p) => p.role === "owner")) throw fail(409, "keep at least one owner");
    return rest;
  });
}
const staffView = async () => (await staff()).map((p) => ({ name: p.name, role: p.role }));

// Owner setup in the browser. SETUP_CODE is a secret the person who deploys the cafe hands to its owner once.
// With no staff yet it creates the first owner; afterwards it lets an owner who forgot their PIN set a new one.
// Without SETUP_CODE the feature is off, and nobody can claim a fresh cafe.
const sameSecret = (a, b) => timingSafeEqual(createHash("sha256").update(String(a)).digest(), createHash("sha256").update(String(b)).digest());
async function setup(req, res, ip) {
  if (!process.env.SETUP_CODE) throw fail(403, "setup isn't turned on for this cafe; ask whoever runs it");
  // same guessing limits as PIN sign-in
  if (Number(await kv.get("fail:setup:" + ip)) >= 5) throw fail(429, "too many wrong setup codes, wait 10 minutes");
  if (Number(await kv.get("fail:setup")) >= 20) throw fail(429, "too many wrong setup codes, wait 10 minutes");
  const body = await readBody(req);
  if (!sameSecret(body.code || "", process.env.SETUP_CODE)) {
    await kv.incr("fail:setup:" + ip, 6e5);
    await kv.incr("fail:setup", 6e5);
    throw fail(401, "that setup code isn't right");
  }
  const name = String(body.name || "").trim().slice(0, 30);
  await addStaff({ name, role: "owner", pin: body.pin });
  const token = randomBytes(32).toString("hex");
  await kv.set("sess:" + token, JSON.stringify({ name, role: "owner", exp: Date.now() + 12 * 3600e3 }), { px: IDLE_MS });
  const secure = baseUrl(req).startsWith("https") ? "; Secure" : "";
  return json(res, { name, role: "owner" }, 200, { "set-cookie": `desk=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200${secure}` });
}

// Practice cafe for judges and new owners: same code, its own namespace, signed in as its owner without a PIN.
const DEMO = "demo:";
const inDemo = (req) => /(?:^|;\s*)demo=1(?:;|$)/.test(req.headers.cookie || "");
const unguessable = () => ({ salt: randomBytes(16).toString("hex"), pinHash: randomBytes(32).toString("hex") }); // no PIN matches it
async function enterDemo(req, res, ip) {
  await limit(ip, "demo", 30, 3600e3);
  return space.run(DEMO, async () => {
    // the practice owner always exists, even after a visitor edits the practice staff list
    await store.transactStaff((list) => {
      const rest = list.filter((p) => p.name !== "Practice owner");
      if (!rest.some((p) => p.name === "Practice staff")) rest.push({ name: "Practice staff", role: "staff", ...unguessable() });
      return [{ name: "Practice owner", role: "owner", ...unguessable() }, ...rest];
    });
    const token = randomBytes(32).toString("hex");
    await kv.set("sess:" + token, JSON.stringify({ name: "Practice owner", role: "owner", exp: Date.now() + 2 * 3600e3 }), { px: IDLE_MS });
    const sample = await cardView(await store.createCard(), []); // a guest card to try the till on straight away
    const secure = baseUrl(req).startsWith("https") ? "; Secure" : "";
    return json(res, { name: "Practice owner", role: "owner", sample: sample.code }, 200, {
      "set-cookie": [`desk=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=7200${secure}`, `demo=1; SameSite=Strict; Path=/; Max-Age=7200${secure}`],
    });
  });
}

export async function route(req, res) {
  const url = new URL(req.url, "http://x");
  const path = url.pathname;
  // Behind Vercel the socket is Vercel's proxy, which sets x-real-ip. Locally that header is not trusted.
  const ip = (process.env.VERCEL && req.headers["x-real-ip"]) || req.socket.remoteAddress;
  const get = req.method === "GET";
  const post = req.method === "POST";
  if (get && path === "/api/config") return json(res, { cafe: CAFE, reward: REWARD, goal: GOAL });
  if (get && path === "/api/cron") {
    // Vercel Cron sends the CRON_SECRET; nobody else can start the sweep
    if (!process.env.CRON_SECRET || req.headers.authorization !== `Bearer ${process.env.CRON_SECRET}`) throw fail(401, "cron only");
    return json(res, await sweep());
  }
  if (post && path === "/api/cards") {
    await limit(ip, "new", 20, 3600e3);
    return json(res, await cardView(await store.createCard(), []));
  }
  const cardPath = path.match(/^\/api\/cards\/([A-Za-z0-9-]+)(\/qr\.svg|\/profile)?$/);
  if (post && cardPath?.[2] === "/profile") {
    await limit(ip, "card", 60, 60e3);
    const code = store.normalizeCode(cardPath[1]);
    if (!(await store.getProfile(code))) throw fail(404, "no card with that code");
    const body = await readBody(req);
    const name = String(body.name || "").trim().slice(0, 30);
    const phone4 = String(body.phone4 || "").trim();
    if (!name || !/^\d{4}$/.test(phone4)) throw fail(400, "first name and the last 4 digits of your phone, please");
    await store.setProfile(code, { name, phone4 });
    return json(res, await cardView(code));
  }
  if (get && cardPath) {
    if (!(await who(req))) await limit(ip, "card", 60, 60e3); // slows code guessing; staff at the till are exempt
    const code = store.normalizeCode(cardPath[1]);
    if (!cardPath[2]) return json(res, await cardView(code));
    if (!(await store.getProfile(code))) throw fail(404, "no card with that code");
    return send(res, 200, await QRCode.toString("TQR:" + code, { type: "svg", margin: 1 }), types[".svg"]);
  }
  if (post && path === "/api/login") {
    if (Number(await kv.get("fail:" + ip)) >= 5) throw fail(429, "too many wrong PINs, wait 10 minutes");
    // caps guessing even when the attacker rotates IPs
    if (Number(await kv.get("fail:all")) >= 30) throw fail(429, "too many wrong PINs on this desk, wait 10 minutes");
    const pin = String((await readBody(req)).pin || "");
    const person = (await staff()).find((p) => timingSafeEqual(Buffer.from(hashPin(pin, p.salt), "hex"), Buffer.from(p.pinHash, "hex")));
    if (!person) {
      await kv.incr("fail:" + ip, 6e5);
      await kv.incr("fail:all", 6e5);
      throw fail(401, "wrong PIN");
    }
    await kv.del("fail:" + ip);
    const token = randomBytes(32).toString("hex");
    await kv.set("sess:" + token, JSON.stringify({ name: person.name, role: person.role, exp: Date.now() + 12 * 3600e3 }), { px: IDLE_MS });
    const secure = baseUrl(req).startsWith("https") ? "; Secure" : "";
    return json(res, { name: person.name, role: person.role }, 200, { "set-cookie": `desk=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200${secure}` });
  }
  if (get && path === "/api/setup") return json(res, { needed: !(await staff()).length, available: !!process.env.SETUP_CODE });
  if (post && path === "/api/setup") return setup(req, res, ip);
  if (post && path === "/api/logout") {
    const s = await who(req);
    if (s) await kv.del("sess:" + s.token);
    return json(res, { ok: true }, 200, { "set-cookie": "desk=; Path=/; Max-Age=0" });
  }
  if (get && path === "/api/me") {
    const s = await who(req);
    return json(res, s ? { name: s.name, role: s.role } : null);
  }
  if (post && path === "/api/desk/stamp") return json(res, await act(req, "stamp"));
  if (post && path === "/api/desk/redeem") return json(res, await act(req, "redeem"));
  if (get && path === "/api/desk/report") return await need(req, "owner"), json(res, await report());
  if (post && path === "/api/desk/recheck") return await need(req, "owner"), json(res, await recheck());
  if (post && path === "/api/desk/anchor") return await need(req, "owner"), json(res, (await anchorIfDue(true)) ?? { nothing: "no new entries since the last anchor" });
  if (get && path === "/api/desk/staff") return await need(req, "owner"), json(res, await staffView());
  if (post && path === "/api/desk/staff") {
    await need(req, "owner");
    await addStaff(await readBody(req));
    return json(res, await staffView());
  }
  if (post && path === "/api/desk/staff/remove") {
    const s = await need(req, "owner");
    await removeStaff(String((await readBody(req)).name || ""), s.name);
    return json(res, await staffView());
  }
  if (get && path === "/api/desk/find") {
    await need(req, "staff");
    const codes = await store.findCards(String(url.searchParams.get("name") || "").trim(), String(url.searchParams.get("phone4") || "").trim());
    const log = await store.readLog();
    return json(res, await Promise.all(codes.map(async (c) => ({ ...(await cardView(c, log)), name: (await store.getProfile(c)).name }))));
  }
  if (get && path === "/api/log") return send(res, 200, (await store.readLog()).map((e) => JSON.stringify(e)).join("\n"), "application/x-ndjson; charset=utf-8");
  if (get && path === "/api/proof") {
    const log = await store.readLog();
    return json(res, {
      cafe: CAFE, goal: GOAL, reward: REWARD,
      chip: { netlist: chip.netlistHex, nIn: chip.nIn, nOut: chip.nOut, nState: chip.nState, gates: chip.gates, format: "TAP-02", tapedOut: !!LIVE, processor: LIVE?.processor, circuitId: LIVE?.id },
      adder: { chainId: CHAIN_ID, factory: FACTORY, processor: PROCESSOR, circuitId: CIRCUIT_ID },
      anchor: { address: await anchorAddress(), chainId: CHAIN_ID, rpcs: RPCS },
      signingKey: await store.publicKeyHex(),
      entries: log.length,
      head: log.at(-1)?.hash ?? null,
    });
  }
  if (get && path === "/api/check") return json(res, await knownVector());
  if (get && path === "/table.svg") {
    const svg = await QRCode.toString(baseUrl(req) + "/", { type: "svg", margin: 1, color: { dark: "#0a0a0b", light: "#ffffff" } });
    return send(res, 200, svg, types[".svg"]);
  }
  const pages = { "/": "index.html", "/desk": "desk.html", "/proof": "proof.html", "/table": "table.html", "/tapeout": "tapeout.html" };
  const rel = pages[path] || path.replace(/^\/+/, "");
  if (!get || !/^[a-z0-9-]+\.(html|js|mjs|css|svg|webmanifest)$/.test(rel)) return send(res, 404, "not found", "text/plain");
  const file = ["netlist.mjs", "verifier.mjs"].includes(rel) ? join(import.meta.dirname, rel) : join(root, rel); // proof page runs the verifier in the browser
  send(res, 200, await readFile(file), types[extname(file)]);
}

export async function handle(req, res) {
  try {
    const url = req.url.split("?")[0];
    const ip = (process.env.VERCEL && req.headers["x-real-ip"]) || req.socket.remoteAddress;
    if (req.method === "POST" && url === "/api/demo") return await enterDemo(req, res, ip);
    if (req.method === "POST" && url === "/api/demo/leave") {
      return json(res, { ok: true }, 200, { "set-cookie": ["desk=; Path=/; Max-Age=0", "demo=; Path=/; Max-Age=0"] });
    }
    // a visitor in the practice cafe sees only practice data; the real cafe and the cron never run in it
    if (inDemo(req) && !url.startsWith("/api/cron")) await space.run(DEMO, () => route(req, res));
    else await route(req, res);
  } catch (error) {
    const missing = error.code === "ENOENT";
    if (!error.status && !missing) console.log("request failed:", error.message);
    json(res, { error: missing ? "not found" : error.message || "request failed" }, error.status || (missing ? 404 : 400));
  }
}

// Vercel runs this file as the server function (it detects app.mjs); locally server.mjs imports handle.
export default handle;
