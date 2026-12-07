// Check a cafe's stamp log from anywhere: node verify.mjs https://cafe.example
// Links, hashes, Ed25519 signatures, and a replay of every stamp through the published chip.
import { createHash, createPublicKey, verify } from "node:crypto";
import { load, beat, pack, unpack, fromHex, hex } from "./netlist.mjs";

const FIELDS = ["seq", "at", "kind", "card", "staff", "action", "before", "after", "unlocked", "chip", "chain", "ref", "prev"];

export async function verifyLog(log, proof) {
  const chip = load(fromHex(proof.chip.netlist), proof.chip.nIn, proof.chip.nOut);
  const key = createPublicKey({ key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), Buffer.from(proof.signingKey, "hex")]), format: "der", type: "spki" });
  let prev = "0".repeat(64);
  let actions = 0;
  for (const e of log) {
    const bad = (m) => { throw new Error(`entry ${e.seq}: ${m}`); };
    if (e.prev !== prev) bad("broken link");
    if (createHash("sha256").update(JSON.stringify(FIELDS.map((k) => e[k] ?? null))).digest("hex") !== e.hash) bad("hash mismatch");
    if (!verify(null, Buffer.from(e.hash, "hex"), key, Buffer.from(e.sig, "hex"))) bad("bad signature");
    if (e.kind === "action") {
      const r = beat(chip, unpack(fromHex(e.chip.stateIn), 4), unpack(fromHex(e.chip.inputs), 2));
      if (hex(pack(r.newState)) !== e.chip.stateOut || hex(pack(r.outputs)) !== e.chip.outputs || r.outputs[5] !== 1) bad("chip replay differs");
      const n = (b) => b[0] | (b[1] << 1) | (b[2] << 2) | (b[3] << 3);
      if (n(unpack(fromHex(e.chip.stateIn), 4)) !== e.before || n(r.outputs) !== e.after) bad("count differs from chip");
      actions++;
    }
    prev = e.hash;
  }
  return { entries: log.length, actions };
}

if (process.argv[1]?.endsWith("verify.mjs")) {
  const target = process.argv[2];
  if (!target) throw new Error("usage: node verify.mjs <cafe url>");
  const proof = await (await fetch(target + "/api/proof")).json();
  const text = await (await fetch(target + "/api/log")).text();
  const log = text.split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const r = await verifyLog(log, proof);
  console.log(`ok: ${r.entries} entries linked, signed and unchanged; ${r.actions} actions replay through the ${proof.chip.gates}-gate chip`);
}
