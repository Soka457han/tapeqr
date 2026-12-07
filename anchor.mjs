// Writes the log's latest hash to X Layer with the server's own small wallet, so the cafe can't
// rewrite history later: an anchored head that no longer appears in the log shows the rewrite.
// The wallet only ever sends 0 OKB to itself; fund it with a little OKB for gas.
import { JsonRpcProvider, Wallet } from "ethers";
import { CHAIN_ID, RPCS } from "./circuit.mjs";
import * as store from "./store.mjs";
import { kv, spaceName } from "./kv.mjs";

// The wallet key is made once and kept in storage, like the signing key; it is never printed.
const walletsBySpace = new Map(); // the practice cafe gets its own (unfunded) wallet
function getWallets() {
  const name = spaceName();
  if (!walletsBySpace.has(name)) walletsBySpace.set(name, loadWallets().catch((error) => { walletsBySpace.delete(name); throw error; }));
  return walletsBySpace.get(name);
}
async function loadWallets() {
  await kv.set("key:anchor", Wallet.createRandom().privateKey, { nx: true });
  const key = await kv.get("key:anchor");
  return RPCS.map((url) => new Wallet(key, new JsonRpcProvider(url, CHAIN_ID, { staticNetwork: true })));
}
// Same wallet through each RPC node in turn: one node dropping a connection shouldn't stop anchoring.
async function either(fn) {
  let last;
  for (const w of await getWallets()) {
    try { return await fn(w); } catch (error) { last = error; }
  }
  throw last;
}
export const anchorAddress = async () => (await getWallets())[0].address;

const EVERY = Number(process.env.ANCHOR_EVERY || 100); // entries
const HOURS = Number(process.env.ANCHOR_HOURS || 24);
export const ANCHOR_ON = process.env.ANCHOR !== "off";

// Entries written since the last anchor (anchor entries themselves don't count).
export function unanchored(log) {
  const last = log.findLast((e) => e.kind === "anchor");
  return log.slice(last ? last.ref + 1 : 0).filter((e) => e.kind !== "anchor");
}

let warned = false;
export async function anchorIfDue(force = false) {
  if (!ANCHOR_ON) return null;
  const todo = unanchored(await store.readLog());
  if (!todo.length) return null;
  if (!force && todo.length < EVERY && Date.now() - Date.parse(todo[0].at) < HOURS * 3600e3) return null;
  // one anchor at a time across every instance; the lease outlives the 3-minute receipt wait
  if (!(await kv.set("lock:anchor", "1", { nx: true, px: 240000 }))) return null;
  try {
    const address = await anchorAddress();
    if ((await either((w) => w.provider.getBalance(w.address))) === 0n) {
      if (!warned) console.log(`Anchoring is waiting for gas: send a little OKB on X Layer to ${address}`);
      warned = true;
      return { waiting: "the anchor wallet has no OKB for gas yet" };
    }
    const head = todo.at(-1);
    // a send that fails on node 1 is retried on node 2 with the same nonce, so it can't go out twice
    const tx = await either((w) => w.sendTransaction({ to: w.address, value: 0n, data: "0x" + head.hash }));
    const receipt = await tx.wait(1, 180000);
    if (receipt.status !== 1) throw new Error("anchor transaction failed: " + tx.hash);
    return store.appendLog({ kind: "anchor", ref: head.seq, chain: { chainId: CHAIN_ID, tx: tx.hash, block: receipt.blockNumber, from: address, head: head.hash } });
  } catch (error) {
    console.log("Anchor failed, will retry:", error.shortMessage || error.message);
    return { error: error.shortMessage || error.message };
  } finally {
    await kv.del("lock:anchor");
  }
}
