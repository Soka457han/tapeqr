// Live read of the public 16-bit adder on X Layer, used to cross-check every chip decision.
// Processor 39, circuit 13. TAP-02 eval. No wallet, no key.

export const CHAIN_ID = 196;
export const FACTORY = "0x1f09DAeFA827f02CBb40967cc91b259763760761";
export const PROCESSOR_INDEX = 39;
export const CIRCUIT_ID = 13;
export const PROCESSOR = "0xca6fa40e0b548aba9132f3f5050ee4c4c5eb7340";
export const RPCS = ["https://rpc.xlayer.tech", "https://xlayerrpc.okx.com"];

const EVAL = "0x934d06ea";
const KNOWN = { a: 1200, b: 345, sum: 1545 };

function hexWord(n) {
  return BigInt(n).toString(16).padStart(64, "0");
}

function encodeEval(id, input) {
  const body = Buffer.from(input).toString("hex").padEnd(64, "0");
  return EVAL + hexWord(id) + hexWord(64) + hexWord(input.length) + body;
}

function decodeBytes(result) {
  if (!result || result === "0x") throw new Error("empty circuit answer");
  const raw = result.slice(2);
  const offset = Number(BigInt("0x" + raw.slice(0, 64)));
  const length = Number(BigInt("0x" + raw.slice(offset * 2, offset * 2 + 64)));
  const start = (offset + 32) * 2;
  return Buffer.from(raw.slice(start, start + length * 2), "hex");
}

function pack16(a, b) {
  if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b < 0 || a > 65535 || b > 65535) {
    throw new Error("each amount must be an integer from 0 to 65535");
  }
  return Buffer.from([a & 0xff, (a >> 8) & 0xff, b & 0xff, (b >> 8) & 0xff]);
}

function unpackSum(buf) {
  if (buf.length < 3) throw new Error("adder returned fewer than 3 bytes");
  return buf[0] | (buf[1] << 8) | (buf[2] << 16);
}

async function post(rpc, data, to) {
  // public RPCs reset connections under quick bursts; two short retries are enough
  for (let attempt = 0; ; attempt++) {
    try {
      return await fetch(rpc, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to, data }, "latest"] }),
        signal: AbortSignal.timeout(8000),
      });
    } catch (error) {
      if (attempt === 2) throw error;
      await new Promise((ok) => setTimeout(ok, 400 * (attempt + 1)));
    }
  }
}

async function ethCall(rpc, data, to = PROCESSOR) {
  const res = await post(rpc, data, to);
  if (!res.ok) throw new Error(rpc + " HTTP " + res.status);
  const body = await res.json();
  if (body.error) throw new Error(rpc + " " + (body.error.message || "eth_call failed"));
  return body.result;
}

export async function addOnChain(a, b) {
  const input = pack16(a, b);
  const data = encodeEval(CIRCUIT_ID, input);
  const answers = await Promise.all(
    RPCS.map(async (rpc) => {
      const result = await ethCall(rpc, data);
      const bytes = decodeBytes(result);
      return { rpc, outputHex: "0x" + bytes.toString("hex"), sum: unpackSum(bytes) };
    }),
  );
  const sum = answers[0].sum;
  if (sum !== a + b) {
    throw new Error("circuit sum did not match the two inputs");
  }
  if (answers.some((row) => row.sum !== sum || row.outputHex !== answers[0].outputHex)) {
    throw new Error("X Layer nodes disagreed on the adder");
  }
  return {
    a,
    b,
    sum,
    inputHex: "0x" + input.toString("hex"),
    outputHex: answers[0].outputHex,
    rpcs: answers.map((row) => row.rpc),
  };
}

// The chip's decision, re-derived by the public X Layer adder (circuit 13):
// a stamp is before + 1; "reward unlocked" is the carry out of count + (65536 - goal).
export async function crossCheck(before, action, after, unlocked, goal) {
  const calls = [];
  const carry = async (n) => {
    const r = await addOnChain(n, 65536 - goal);
    calls.push(r);
    return r.sum >= 65536;
  };
  if (action === "stamp") {
    const r = await addOnChain(before, 1);
    calls.push(r);
    if (r.sum !== after) throw new Error("adder disagrees with the chip on the stamp count");
    if ((await carry(after)) !== unlocked) throw new Error("adder disagrees with the chip on the reward");
  } else if (action === "redeem") {
    if (!(await carry(before)) || after !== 0) throw new Error("adder says this card had not reached the reward");
  }
  return {
    chainId: CHAIN_ID,
    processor: PROCESSOR,
    circuitId: CIRCUIT_ID,
    calls: calls.map(({ a, b, sum, inputHex, outputHex }) => ({ a, b, sum, inputHex, outputHex })),
  };
}

export async function knownVector() {
  const step = await addOnChain(KNOWN.a, KNOWN.b);
  return { ...step, expected: KNOWN.sum, ok: step.sum === KNOWN.sum };
}

// --- The taped-out stamp chip (TAP-02 step / netlist / circuitInfo), once CHIP_PROCESSOR and CHIP_ID are set ---

const bytesArg = (hex) => {
  const h = hex.replace(/^0x/, "");
  return hexWord(h.length / 2) + h.padEnd(Math.ceil(h.length / 64) * 64, "0");
};
const word = (raw, i) => BigInt("0x" + raw.slice(i * 64, i * 64 + 64));
const bytesAt = (raw, offset) => {
  const len = Number(word(raw, offset / 32));
  return "0x" + raw.slice(offset * 2 + 64, offset * 2 + 64 + len * 2);
};

async function agreed(to, data) {
  const answers = await Promise.all(RPCS.map((rpc) => ethCall(rpc, data, to)));
  if (answers.some((a) => a !== answers[0])) throw new Error("X Layer nodes disagreed on the chip");
  return answers[0].slice(2);
}

// step(uint256 id, bytes state, bytes inputs) -> (bytes newState, bytes outputs). Read-only: state is ours to keep.
export async function stepOnChain(processor, id, stateHex, inputsHex) {
  const a = bytesArg(stateHex);
  const data = "0xe8281a1a" + hexWord(id) + hexWord(96) + hexWord(96 + a.length / 2) + a + bytesArg(inputsHex);
  const raw = await agreed(processor, data);
  return { stateOut: bytesAt(raw, Number(word(raw, 0))), outputs: bytesAt(raw, Number(word(raw, 1))) };
}

export async function readChip(processor, id) {
  const info = await agreed(processor, "0x084d60f1" + hexWord(id));
  const net = await agreed(processor, "0x3fc4be56" + hexWord(id));
  return {
    nIn: Number(word(info, 0)), nOut: Number(word(info, 1)), nState: Number(word(info, 2)), gates: Number(word(info, 3)),
    netlist: bytesAt(net, Number(word(net, 0))),
  };
}
