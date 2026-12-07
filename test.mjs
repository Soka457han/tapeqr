// End-to-end: real server, fresh data dir, live X Layer cross-checks. Needs network.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verifyLog } from "./verify.mjs";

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
    const r = await call("/api/desk/stamp", { code: card.code }, staff);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.count, i);
    assert.equal(r.body.entry.chainChecked, true, "X Layer adder confirmed the stamp");
  }
  assert.equal((await call("/api/cards/" + card.code.toLowerCase().replace("-", ""))).body.unlocked, true, "code works lower-case without dash (recovery)");
  assert.equal((await call("/api/desk/stamp", { code: card.code }, staff)).status, 409, "full card takes no more stamps");
  const redeemed = await call("/api/desk/redeem", { code: card.code }, owner);
  assert.equal(redeemed.body.count, 0);

  const report = (await call("/api/desk/report", undefined, owner)).body;
  assert.equal(report.stamps7d, 3);
  assert.equal(report.rewardsAll, 1);
  assert.deepEqual(report.byStaff7d, { "Staff 1": 3 });

  const proof = (await call("/api/proof")).body;
  const log = (await (await fetch(base + "/api/log")).text()).split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(await verifyLog(log, proof), { entries: 4, actions: 4 });
  log[1].after = 3; // tamper
  await assert.rejects(verifyLog(log, proof), /hash mismatch/);
  assert.equal((await fetch(base + "/..%2fserver.mjs")).status, 404);
  console.log("ok: card, PINs, 3 stamps confirmed on X Layer, reward, owner report, signed log verified, tampering caught");
} finally {
  server.kill();
  rmSync(dataDir, { recursive: true, force: true });
}
