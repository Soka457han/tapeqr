// Writes the log's latest hash to X Layer with the server's own small wallet, so the cafe can't
// rewrite history later: an anchored head that no longer appears in the log shows the rewrite.
// The wallet only ever sends 0 OKB to itself; fund it with a little OKB for gas.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { JsonRpcProvider, Wallet } from "ethers";
import { CHAIN_ID, RPCS } from "./circuit.mjs";
import * as store from "./store.mjs";

const keyFile = join(process.env.DATA_DIR || join(import.meta.dirname, "data"), "anchor-key");
if (!existsSync(keyFile)) writeFileSync(keyFile, Wallet.createRandom().privateKey, { mode: 0o600 });
const wallets = RPCS.map((url) => new Wallet(readFileSync(keyFile, "utf8").trim(), new JsonRpcProvider(url, CHAIN_ID, { staticNetwork: true })));
const wallet = wallets[0];
// Same wallet through each RPC node in turn: one node dropping a connection shouldn't stop anchoring.
async function either(fn) {
  let last;
  for (const w of wallets) {
    try { return await fn(w); } catch (error) { last = error; }
  }
  throw last;
}
export const anchorAddress = wallet.address;

const EVERY = Number(process.env.ANCHOR_EVERY || 100); // entries
const HOURS = Number(process.env.ANCHOR_HOURS || 24);
export const ANCHOR_ON = process.env.ANCHOR !== "off";

// Entries written since the last anchor (anchor entries themselves don't count).
export function unanchored() {
  const log = store.readLog();
  const last = log.findLast((e) => e.kind === "anchor");
  return log.slice(last ? last.ref + 1 : 0).filter((e) => e.kind !== "anchor");
}

let busy = false;
let warned = false;
export async function anchorIfDue(force = false) {
  const todo = unanchored();
  if (!ANCHOR_ON || busy || !todo.length) return null;
  if (!force && todo.length < EVERY && Date.now() - Date.parse(todo[0].at) < HOURS * 3600e3) return null;
  busy = true;
  try {
    if ((await either((w) => w.provider.getBalance(w.address))) === 0n) {
      if (!warned) console.log(`Anchoring is waiting for gas: send a little OKB on X Layer to ${wallet.address}`);
      warned = true;
      return { waiting: "the anchor wallet has no OKB for gas yet" };
    }
    const head = todo.at(-1);
    // a send that fails on node 1 is retried on node 2 with the same nonce, so it can't go out twice
    const tx = await either((w) => w.sendTransaction({ to: w.address, value: 0n, data: "0x" + head.hash }));
    const receipt = await tx.wait(1, 180000);
    if (receipt.status !== 1) throw new Error("anchor transaction failed: " + tx.hash);
    return store.appendLog({ kind: "anchor", ref: head.seq, chain: { chainId: CHAIN_ID, tx: tx.hash, block: receipt.blockNumber, from: wallet.address, head: head.hash } });
  } catch (error) {
    console.log("Anchor failed, will retry:", error.shortMessage || error.message);
    return { error: error.shortMessage || error.message };
  } finally {
    busy = false;
  }
}
