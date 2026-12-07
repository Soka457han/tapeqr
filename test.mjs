// End-to-end: real server, fresh data dir, live X Layer cross-checks. Needs network.
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verifyLog, FIELDS } from "./verifier.mjs";

const dataDir = mkdtempSync(join(tmpdir(), "tapeqr-"));
const port = 4199;
const base = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, [join(import.meta.dirname, "server.mjs")], {
  env: { ...process.env, PORT: String(port), DATA_DIR: dataDir, GOAL: "3", COOLDOWN_SEC: "0" },
});
let out = "";
await new Promise((ok, no) => {
  server.stdout.on("data", (d) => { out += d; if (out.includes("Stamps for")) ok(); });
  server.on("exit", () => no(new Error("server exited: " + out)));
});
const pins = Object.fromEntries([...out.matchAll(/\((owner|staff)\) PIN (\d{6})/g)].map((m) => [m[1], m[2]]));

const call = async (path, body, cookie = "") => {
  const res = await fetch(base + path, body === undefined ? { headers: { cookie } } : { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json(), cookie: res.headers.get("set-cookie")?.split(";")[0] };
};

try {
  const card = (await call("/api/cards", {})).body;
  assert.match(card.code, /^[2-9A-Z]{4}-[2-9A-Z]{4}$/);
  assert.equal((await call("/api/desk/stamp", { code: card.code })).status, 401, "no stamp without a PIN");
  assert.equal((await call("/api/login", { pin: "000000" })).status, 401);
  const staff = (await call("/api/login", { pin: pins.staff })).cookie;
  const owner = (await call("/api/login", { pin: pins.owner })).cookie;
  assert.equal((await call("/api/desk/report", undefined, staff)).status, 401, "staff can't see the owner report");
  assert.equal((await call("/api/desk/redeem", { code: card.code }, staff)).status, 409, "no reward before the goal");

  for (let i = 1; i <= 3; i++) {
    const started = Date.now();
    const r = await call("/api/desk/stamp", { code: card.code }, staff);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.count, i);
    assert.ok(Date.now() - started < 1000, "stamping doesn't wait for X Layer");
  }
  assert.equal((await call("/api/cards/" + card.code.toLowerCase().replace("-", ""))).body.unlocked, true, "code works lower-case without dash (recovery)");
  assert.equal((await call("/api/desk/stamp", { code: card.code }, staff)).status, 409, "full card takes no more stamps");
  const both = await Promise.all([call("/api/desk/redeem", { code: card.code }, owner), call("/api/desk/redeem", { code: card.code }, staff)]);
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409], "two tills at once give one reward");

  // guest saves name + last 4 digits; staff find the card without the code
  assert.equal((await call(`/api/cards/${card.code}/profile`, { name: "Mina", phone4: "12ab" })).status, 400);
  assert.equal((await call(`/api/cards/${card.code}/profile`, { name: "Mina", phone4: "4821" })).body.saved, true);
  assert.equal((await call("/api/desk/find?name=mina&phone4=4821")).status, 401, "finding cards needs a PIN");
  assert.equal((await call("/api/desk/find?name=mina&phone4=4821", undefined, staff)).body[0].code, card.code);

  // X Layer checks run in the background after each stamp
  let report;
  for (let t = 0; t < 40; t++) {
    report = (await call("/api/desk/report", undefined, owner)).body;
    if (!report.pendingChecks) break;
    await new Promise((ok) => setTimeout(ok, 1000));
  }
  assert.equal(report.pendingChecks, 0, "background X Layer checks finished");
  assert.equal(report.failedChecks, 0);
  assert.equal(report.stamps7d, 3);
  assert.equal(report.rewardsAll, 1);
  assert.deepEqual(report.byStaff7d, { "Staff 1": 3 });
  assert.match(report.anchor.address, /^0x[0-9a-fA-F]{40}$/);
  const anchored = (await call("/api/desk/anchor", {}, owner)).body;
  assert.ok(anchored.waiting, "anchor waits for gas on an unfunded wallet: " + JSON.stringify(anchored));

  const proof = (await call("/api/proof")).body;
  const log = (await (await fetch(base + "/api/log")).text()).split("\n").map((l) => JSON.parse(l));
  const r = await verifyLog(log, proof);
  assert.equal(r.entries, 8);
  assert.equal(r.actions, 4);
  assert.equal(r.checked, 4);
  assert.equal(r.signatures, 8);
  const tampered = structuredClone(log);
  tampered[1].after = 3;
  await assert.rejects(verifyLog(tampered, proof, { online: false }), /changed after/);

  // a cafe that re-signs a forged log still can't make a card's count jump
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const forged = { ...log.find((e) => e.action === "redeem"), seq: 0, card: "ffffffffffffffff", prev: "0".repeat(64) };
  forged.hash = createHash("sha256").update(JSON.stringify(FIELDS.map((k) => forged[k] ?? null))).digest("hex");
  forged.sig = sign(null, Buffer.from(forged.hash, "hex"), privateKey).toString("hex");
  const forgedProof = { ...proof, signingKey: publicKey.export({ type: "spki", format: "der" }).subarray(-32).toString("hex") };
  await assert.rejects(verifyLog([forged], forgedProof, { online: false }), /count jumped/);

  // the owner manages staff on the desk: add, unique PINs, remove signs out at once, can't remove yourself
  assert.equal((await call("/api/desk/staff", { name: "Ana", role: "staff", pin: "482193" }, staff)).status, 401, "staff can't edit staff");
  assert.ok((await call("/api/desk/staff", { name: "Ana", role: "staff", pin: "482193" }, owner)).body.some((p) => p.name === "Ana"));
  assert.equal((await call("/api/desk/staff", { name: "Bo", role: "staff", pin: "482193" }, owner)).status, 409, "PINs are unique");
  const ana = (await call("/api/login", { pin: "482193" })).cookie;
  assert.equal((await call("/api/me", undefined, ana)).body.name, "Ana");
  assert.equal((await call("/api/desk/staff/remove", { name: "Ana" }, owner)).status, 200);
  assert.equal((await call("/api/me", undefined, ana)).body, null, "removed staff are signed out");
  assert.equal((await call("/api/desk/staff/remove", { name: "Owner" }, owner)).status, 409, "the owner can't remove themselves");

  // practice cafe: no PIN, its own sample card and log, and the real cafe never sees any of it
  const logLines = async () => (await (await fetch(base + "/api/log")).text()).split("\n").length;
  const realLog = await logLines();
  const demoRes = await fetch(base + "/api/demo", { method: "POST" });
  const demoCookie = demoRes.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const demo = await demoRes.json();
  assert.equal(demo.role, "owner");
  assert.equal((await call("/api/desk/stamp", { code: demo.sample }, demoCookie)).body.count, 1, "practice stamp works");
  assert.ok((await call("/api/desk/staff", undefined, demoCookie)).body.some((p) => p.name === "Practice owner"));
  assert.equal((await call("/api/cards/" + demo.sample)).status, 404, "practice cards don't exist in the real cafe");
  assert.equal(await logLines(), realLog, "real log untouched");
  assert.equal((await call("/api/desk/report", undefined, owner + "; demo=1")).status, 401, "a real session doesn't open the practice cafe");

  // no SETUP_CODE: nobody can claim or reset the cafe from the browser
  assert.equal((await call("/api/setup", { code: "x", name: "Eve", pin: "111222" })).status, 403);

  // a fresh cafe with a SETUP_CODE: the owner picks their own PIN in the browser; the code also resets a forgotten PIN
  const freshDir = mkdtempSync(join(tmpdir(), "tapeqr-setup-"));
  const fresh = spawn(process.execPath, [join(import.meta.dirname, "server.mjs")], { env: { ...process.env, PORT: "4198", DATA_DIR: freshDir, SETUP_CODE: "test-setup-code-123", ANCHOR: "off" } });
  try {
    await new Promise((ok, no) => { let o = ""; fresh.stdout.on("data", (d) => { o += d; if (o.includes("Stamps for")) ok(); }); fresh.on("exit", () => no(new Error(o))); });
    const f = (path, body, cookie = "") => fetch("http://127.0.0.1:4198" + path, body === undefined ? { headers: { cookie } } : { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify(body) });
    assert.deepEqual(await (await f("/api/setup")).json(), { needed: true, available: true }, "fresh cafe asks for setup");
    assert.equal((await f("/api/setup", { code: "wrong", name: "Mina", pin: "246810" })).status, 401, "wrong setup code refused");
    const made = await f("/api/setup", { code: "test-setup-code-123", name: "Mina", pin: "246810" });
    assert.equal(made.status, 200);
    const mina = made.headers.get("set-cookie").split(";")[0];
    assert.equal((await (await f("/api/me", undefined, mina)).json()).role, "owner", "signed in as owner straight away");
    assert.equal((await (await f("/api/setup")).json()).needed, false);
    assert.equal((await f("/api/setup", { code: "test-setup-code-123", name: "Mina", pin: "135790" })).status, 200, "forgotten PIN reset with the code");
    assert.equal((await f("/api/login", { pin: "246810" })).status, 401, "old PIN stops working");
    assert.equal((await f("/api/login", { pin: "135790" })).status, 200, "new PIN works");
  } finally {
    fresh.kill();
    rmSync(freshDir, { recursive: true, force: true });
  }

  // removing a staff member ends their session at once
  execFileSync(process.execPath, [join(import.meta.dirname, "staff.mjs"), "remove", "Staff 1"], { env: { ...process.env, DATA_DIR: dataDir } });
  assert.equal((await call("/api/desk/stamp", { code: card.code }, staff)).status, 401, "removed staff are signed out");

  let limited = 0;
  for (let i = 0; i < 20; i++) if ((await call("/api/cards", {})).status === 429) limited++;
  assert.ok(limited > 0, "card creation is rate limited");
  assert.equal((await fetch(base + "/..%2fserver.mjs")).status, 404);
  console.log("ok: instant stamps, one reward for two tills, find by name, owner setup and PIN reset, owner staff editor, practice cafe kept apart, background X Layer checks, anchor wallet, verifier catches edits and forged counts, staff removal, rate limit");
} finally {
  server.kill();
  rmSync(dataDir, { recursive: true, force: true });
}
