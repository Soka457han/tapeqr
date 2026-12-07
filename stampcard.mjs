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
  const recs = [];
  let next = 2 + N_IN;
  const emit = (op, ins) => { recs.push({ op, ins }); return next++; };
  const ZERO = 0, ONE = 1, STAMP = 2, REDEEM = 3;

  const q = [0, 1, 2, 3].map(() => emit(1, [ZERO])); // latches first; d wired at the end
  const nand = (a, b) => emit(0, [a, b]);
  const not = (a) => nand(a, a);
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

  // outputs must be the last N_OUT signals: invert now, invert back as the final records
  const inverted = outs.map(not);
  const finals = inverted.map(not);
  q.forEach((_, i) => { recs[i].ins = [finals[i]]; });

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
