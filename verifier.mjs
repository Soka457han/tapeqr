// Checks a cafe's stamp log. The same file runs in the browser (/proof) and in Node (verify.mjs).
// Offline: links, hashes, Ed25519 signatures, chip replay, each card's history adding up.
// Online: the taped-out chip and every anchor are read from X Layer itself, not from the cafe.
import { load, beat, pack, unpack, fromHex, hex } from "./netlist.mjs";

export const FIELDS = ["seq", "at", "kind", "card", "staff", "action", "before", "after", "unlocked", "chip", "chain", "ref", "prev"];
const sha256 = async (text) => hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))).slice(2);
const count4 = (b) => b[0] | (b[1] << 1) | (b[2] << 2) | (b[3] << 3);
const word = (n) => BigInt(n).toString(16).padStart(64, "0");

async function rpc(urls, method, params) {
  let last;
  for (const url of urls) {
    try {
      const r = await (await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json();
      if (r.error) throw new Error(r.error.message);
      return r.result;
    } catch (error) {
      last = error;
    }
  }
  throw last;
}

async function chainNetlist(proof) {
  const raw = (await rpc(proof.anchor.rpcs, "eth_call", [{ to: proof.chip.processor, data: "0x3fc4be56" + word(proof.chip.circuitId) }, "latest"])).slice(2);
  const at = Number(BigInt("0x" + raw.slice(0, 64))) * 2;
  const len = Number(BigInt("0x" + raw.slice(at, at + 64)));
  return "0x" + raw.slice(at + 64, at + 64 + len * 2);
}

export async function verifyLog(log, proof, { online = true } = {}) {
  const r = { entries: log.length, actions: 0, signatures: 0, checked: 0, failedChecks: 0, anchors: 0, notes: [] };
  let netlist = proof.chip.netlist;
  if (online && proof.chip.tapedOut) {
    netlist = await chainNetlist(proof);
    if (netlist !== proof.chip.netlist) throw new Error("the chip on X Layer is not the chip this cafe publishes");
    r.notes.push(`Chip read from X Layer: circuit ${proof.chip.circuitId} on ${proof.chip.processor}.`);
  }
  const chip = load(fromHex(netlist), proof.chip.nIn, proof.chip.nOut);
  let key = null;
  try {
    key = await crypto.subtle.importKey("raw", fromHex(proof.signingKey), { name: "Ed25519" }, false, ["verify"]);
  } catch {
    r.notes.push("This browser can't check Ed25519 signatures; the other checks ran.");
  }
  const counts = new Map(); // card ref -> count after its last action
  const anchors = [];
  let prev = "0".repeat(64);
  for (const [i, e] of log.entries()) {
    const bad = (m) => { throw new Error(`entry ${e.seq}: ${m}`); };
    if (e.seq !== i || e.prev !== prev) bad("does not link to the entry before it");
    if ((await sha256(JSON.stringify(FIELDS.map((k) => e[k] ?? null)))) !== e.hash) bad("was changed after it was written");
    if (key) {
      if (!(await crypto.subtle.verify("Ed25519", key, fromHex(e.sig), fromHex(e.hash)))) bad("signature does not match the cafe's key");
      r.signatures++;
    }
    if (e.kind === "action") {
      if (e.chip.inputs !== hex(pack(e.action === "stamp" ? [1, 0] : [0, 1]))) bad("chip inputs don't match the action");
      const out = beat(chip, unpack(fromHex(e.chip.stateIn), 4), unpack(fromHex(e.chip.inputs), 2));
      if (hex(pack(out.newState)) !== e.chip.stateOut || hex(pack(out.outputs)) !== e.chip.outputs || out.outputs[5] !== 1) bad("chip replay gives a different answer");
      if (count4(unpack(fromHex(e.chip.stateIn), 4)) !== e.before || count4(out.outputs) !== e.after) bad("count does not match the chip");
      if ((counts.get(e.card) ?? 0) !== e.before) bad("this card's count jumped since its last entry");
      counts.set(e.card, e.after);
      r.actions++;
    } else if (e.kind === "recheck") {
      if (log[e.ref]?.kind !== "action" || e.ref >= e.seq) bad("checks an entry that isn't an earlier stamp");
      if (e.chain?.failed) r.failedChecks++;
      else r.checked++;
    } else if (e.kind === "anchor") {
      if (e.ref >= e.seq || log[e.ref].hash !== e.chain?.head) bad("anchors a head that isn't in this log");
      if (e.chain.from.toLowerCase() !== proof.anchor.address.toLowerCase()) bad("anchored from a different wallet");
      anchors.push(e);
    } else bad("unknown entry kind");
    prev = e.hash;
  }
  if (online && proof.anchor) {
    const address = proof.anchor.address.toLowerCase();
    for (const a of anchors) {
      const tx = await rpc(proof.anchor.rpcs, "eth_getTransactionByHash", [a.chain.tx]);
      if (!tx?.blockNumber || tx.from.toLowerCase() !== address || tx.input !== "0x" + a.chain.head) throw new Error(`entry ${a.seq}: its anchor is not on X Layer as claimed`);
    }
    const sent = Number(await rpc(proof.anchor.rpcs, "eth_getTransactionCount", [proof.anchor.address, "latest"]));
    r.anchors = anchors.length;
    // The wallet only sends anchors, so more transactions than anchors in the log means anchors went missing (+1: one may be in flight).
    if (sent > anchors.length + 1) r.notes.push(`⚠ The anchor wallet sent ${sent} transactions but the log shows ${anchors.length} anchors. Some history may have been rewritten.`);
  }
  return r;
}
