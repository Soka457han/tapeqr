// TAP-02 netlist format: decode, well-formedness, one beat, bit packing.
// Port of TapeOutProtocol/TAPs assets/tap-02/reference.py (MIT). REF is not supported
// (shortcut: our circuits are flat NAND + LATCH; add a resolver if we ever REF other chips).

const NAND = 0x00;
const LATCH = 0x01;

export function decode(bytes, nIn) {
  const els = [];
  let p = 0;
  let next = 2 + nIn;
  const u24 = () => {
    if (p + 3 > bytes.length) throw new Error("truncated record at byte " + p);
    const v = (bytes[p] << 16) | (bytes[p + 1] << 8) | bytes[p + 2];
    p += 3;
    return v;
  };
  while (p < bytes.length) {
    const op = bytes[p++];
    let el;
    if (op === NAND) el = { op, ins: [u24(), u24()] };
    else if (op === LATCH) el = { op, ins: [u24()] };
    else throw new Error("unsupported opcode 0x" + op.toString(16) + " at byte " + (p - 1));
    el.out = next++;
    els.push(el);
  }
  return els;
}

export function load(bytes, nIn, nOut) {
  const els = decode(bytes, nIn);
  const nSig = 2 + nIn + els.length;
  if (nIn < 0 || nIn > 65536 || nOut < 1 || nOut > 65536) throw new Error("nIn/nOut out of range");
  if (nSig - 2 - nIn < nOut) throw new Error("too few signals for outputs");
  let nState = 0;
  for (const el of els) {
    const limit = el.op === LATCH ? nSig : el.out;
    for (const s of el.ins) if (s >= limit) throw new Error("signal " + s + " is not available to element " + el.out);
    if (el.op === LATCH) el.stateBit = nState++;
  }
  return { nIn, nOut, els, nSig, nState, gates: els.length };
}

export function beat(c, state, inputs) {
  const s = [0, 1, ...inputs];
  for (const el of c.els) {
    if (el.op === NAND) s.push(1 - (s[el.ins[0]] & s[el.ins[1]]));
    else s.push(state[el.stateBit]);
  }
  const newState = state.slice();
  for (const el of c.els) if (el.op === LATCH) newState[el.stateBit] = s[el.ins[0]];
  return { newState, outputs: s.slice(s.length - c.nOut) };
}

export function pack(bits) {
  const out = new Uint8Array((bits.length + 7) >> 3);
  bits.forEach((v, i) => { if (v) out[i >> 3] |= 1 << (i & 7); });
  return out;
}

export function unpack(bytes, n) {
  return Array.from({ length: n }, (_, i) => ((i >> 3) < bytes.length ? (bytes[i >> 3] >> (i & 7)) & 1 : 0));
}

// No Buffer: the proof page imports this file in the browser.
export const hex = (bytes) => "0x" + Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
export const fromHex = (h) => Uint8Array.from(h.replace(/^0x/, "").match(/../g) || [], (b) => parseInt(b, 16));
