// Offline checks: our TAP-02 evaluator against the official vectors, then the StampCard chip exhaustively.
import assert from "node:assert/strict";
import { load, beat, pack, unpack, fromHex, hex } from "./netlist.mjs";
import { buildStampCard, stepCard, MAX_GOAL } from "./stampcard.mjs";

// From TapeOutProtocol/TAPs assets/tap-02/vectors.json
const run = (netHex, nIn, nOut, inHex, stateBits = []) => {
  const c = load(fromHex(netHex), nIn, nOut);
  const r = beat(c, stateBits, unpack(fromHex(inHex), nIn));
  return { c, out: hex(pack(r.outputs)), state: r.newState };
};
for (const [i, o] of [["00", "01"], ["01", "01"], ["02", "01"], ["03", "00"], ["ff", "00"], ["", "01"], ["fc", "01"]]) {
  assert.equal(run("0x00000002000003", 2, 1, i).out, "0x" + o, "nand " + i);
}
assert.equal(run("0x0000000200000100000000000002", 1, 2, "00").out, "0x03");
assert.equal(run("0x0000000200000100000000000002", 1, 2, "01").out, "0x02");

const toggle = "0x0100000700000003000002000000030000040000000200000400000005000006";
let st = [0];
for (const [inp, s0, s1, out] of [[1, 0, 1, 1], [1, 1, 0, 0], [0, 0, 0, 0], [1, 0, 1, 1], [0, 1, 1, 1], [0, 1, 1, 1], [1, 1, 0, 0], [1, 0, 1, 1]]) {
  assert.equal(st[0], s0);
  const r = run(toggle, 1, 1, "0" + inp, st);
  assert.equal(r.state[0], s1);
  assert.equal(r.out, "0x0" + out);
  st = r.state;
}

const popcount = "0x000000020000030000000200000a0000000300000a0000000b00000c0000000d0000040000000d00000e0000000400000e0000000f0000100000000a00000e000000050000060000000500001300000006000013000000140000150000001600000700000016000017000000070000170000001800001900000013000017000000080000090000000800001c0000000900001c0000001d00001e0000001c00001c0000001100001a000000110000210000001a000021000000220000230000002400001f000000240000250000001f00002500000026000027000000210000250000001200001b0000001200002a0000001b00002a0000002b00002c0000002d0000200000002d00002e0000002000002e0000002f0000300000002a00002e00000029000031000000290000330000003100003300000034000035000000330000330000003200003700000032000038000000370000380000003900003a0000003800003800000026000027000000340000350000003900003a00000038000038";
for (let x = 0; x < 256; x++) {
  const bits = x.toString(2).split("").filter((b) => b === "1").length;
  assert.equal(run(popcount, 8, 4, x.toString(16).padStart(2, "0")).out, "0x0" + bits.toString(16), "popcount " + x);
}
for (const [net, nIn, nOut] of [["0x03000002000003", 2, 1], ["0x0000000200", 2, 1], ["0x0000000200000500000002000003", 2, 1], ["0x00000002000003", 2, 2], ["0x", 1, 1]]) {
  assert.throws(() => load(fromHex(net), nIn, nOut), "ill-formed " + net);
}

// StampCard: every goal, every reachable count, every action
for (let goal = 2; goal <= MAX_GOAL; goal++) {
  const chip = buildStampCard(goal);
  assert.equal(chip.nState, 4);
  for (let count = 0; count <= goal; count++) {
    for (const action of ["stamp", "redeem", "none"]) {
      const r = stepCard(chip, count, action);
      let want = count, accepted = false;
      if (action === "redeem" && count >= goal) { want = 0; accepted = true; }
      if (action === "stamp" && count < goal) { want = count + 1; accepted = true; }
      assert.equal(r.count, want, `goal ${goal} count ${count} ${action}`);
      assert.equal(r.accepted, accepted);
      assert.equal(r.unlocked, want >= goal);
      assert.equal(r.stateOut, hex(pack(unpack([want], 4))), "latches hold the next count");
    }
  }
}
const five = buildStampCard(5);
console.log("ok: TAP-02 vectors pass; StampCard chips for goals 2-15 pass; goal 5 chip =", five.gates, "gates,", five.netlist.length, "bytes");
