// StampCard chip: a TAP-02 netlist (NAND + LATCH) whose 4 latches hold a guest's stamp count.
// Inputs: bit0 stamp, bit1 redeem. State: 4 count bits. Outputs (LSB first):
// next count (4 bits), reward unlocked (next >= goal), accepted.
// One beat = one staff action. Each cafe gets its own chip: the goal is wired into the gates.

import { load, beat, pack, unpack, hex } from "./netlist.mjs";

export const N_IN = 2;
export const N_OUT = 6;
export const MAX_GOAL = 15;

export function buildStampCard(goal) {
  if (!Number.isInteger(goal) || goal < 2 || goal > MAX_GOAL) throw new Error("goal must be 2 to " + MAX_GOAL);
  // Gates are built as a graph first (identical gates shared, double NOTs removed), then numbered
  // so the 6 outputs come last without padding: an output that other gates also read is re-emitted once.
  const ZERO = 0, ONE = 1, STAMP = 2, REDEEM = 3;
  const q = [4, 5, 6, 7]; // latches are the first records; d is wired at the end
  const seen = new Map();
  let made = 0;
  const nand = (a, b) => {
    const [x, y] = [a, b].sort((m, n) => key(m) - key(n));
    const k = key(x) + "," + key(y);
    if (!seen.has(k)) seen.set(k, { a: x, b: y, key: 100 + made++ });
    return seen.get(k);
  };
  const key = (s) => (typeof s === "number" ? s : s.key);
  const not = (a) => (typeof a === "object" && a.a === a.b ? a.a : nand(a, a));
  const and = (a, b) => (a === ONE ? b : b === ONE ? a : not(nand(a, b)));
  const or = (a, b) => (a === ONE || b === ONE ? ONE : nand(not(a), not(b)));
  const xor = (a, b) => { const t = nand(a, b); return nand(nand(a, t), nand(b, t)); };
  const mux = (sel, a, b) => nand(nand(not(sel), a), nand(sel, b)); // sel ? b : a
  const atLeastGoal = (bits) => {
    let ge = ONE; // walking up from bit 0: "lower bits >= lower bits of goal"
    for (let i = 0; i < 4; i++) ge = (goal >> i) & 1 ? and(bits[i], ge) : or(bits[i], ge);
    return ge;
  };

  const full = atLeastGoal(q);
  const inc = [];
  let carry = q[0];
  inc.push(not(q[0]));
  for (let i = 1; i < 4; i++) { inc.push(xor(q[i], carry)); carry = and(q[i], carry); }
  const doReset = and(REDEEM, full);
  const doInc = and(and(STAMP, not(full)), not(REDEEM));
  const keepIfNoReset = not(doReset);
  const nextCount = q.map((qi, i) => and(mux(doInc, qi, inc[i]), keepIfNoReset));
  const outs = [...nextCount, atLeastGoal(nextCount), or(doReset, doInc)];

  const readBy = new Set();
  const walk = (n) => { if (typeof n !== "object" || n.walked) return; n.walked = true; for (const s of [n.a, n.b]) { if (typeof s === "object") readBy.add(s); walk(s); } };
  outs.forEach(walk);
  const finals = outs.map((o, i) => {
    const repeated = outs.indexOf(o) !== i;
    if (typeof o === "object" && !readBy.has(o) && !repeated) return o;
    const src = typeof o === "object" ? o : not(o); // a constant or latch output needs a gate of its own
    return { a: typeof o === "object" ? o.a : src, b: typeof o === "object" ? o.b : src, key: -1 };
  });
  const recs = q.map(() => ({ op: 1, ins: [0] }));
  const id = (s) => (typeof s === "number" ? s : s.id);
  const place = (n) => {
    if (typeof n !== "object" || n.id !== undefined) return;
    place(n.a); place(n.b);
    n.id = 2 + N_IN + recs.length;
    recs.push({ op: 0, ins: [n.a, n.b] });
  };
  for (const f of finals) { place(f.a); place(f.b); }
  for (const f of finals) { f.id = 2 + N_IN + recs.length; recs.push({ op: 0, ins: [f.a, f.b] }); }
  for (const r of recs) r.ins = r.ins.map(id);
  q.forEach((_, i) => { recs[i].ins = [finals[i].id]; });

  const bytes = new Uint8Array(recs.reduce((n, r) => n + 1 + 3 * r.ins.length, 0));
  let p = 0;
  for (const r of recs) {
    bytes[p++] = r.op;
    for (const s of r.ins) { bytes[p++] = s >> 16; bytes[p++] = (s >> 8) & 255; bytes[p++] = s & 255; }
  }
  const circuit = load(bytes, N_IN, N_OUT);
  return { goal, netlist: bytes, netlistHex: hex(bytes), circuit, nIn: N_IN, nOut: N_OUT, nState: circuit.nState, gates: circuit.gates };
}

// One staff action through the chip. Returns the new count and what the chip decided.
export function stepCard(chip, count, action) {
  const state = unpack([count], 4);
  const inputs = [action === "stamp" ? 1 : 0, action === "redeem" ? 1 : 0];
  const { newState, outputs } = beat(chip.circuit, state, inputs);
  const next = outputs[0] | (outputs[1] << 1) | (outputs[2] << 2) | (outputs[3] << 3);
  return {
    count: next,
    unlocked: outputs[4] === 1,
    accepted: outputs[5] === 1,
    stateIn: hex(pack(state)),
    inputs: hex(pack(inputs)),
    stateOut: hex(pack(newState)),
    outputs: hex(pack(outputs)),
  };
}
