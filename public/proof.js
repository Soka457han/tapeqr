import { load, beat, pack, unpack, fromHex, hex } from "/netlist.mjs";

const $ = (id) => document.getElementById(id);
const FIELDS = ["seq", "at", "kind", "card", "staff", "action", "before", "after", "unlocked", "chip", "chain", "ref", "prev"]; // same order as store.mjs
const sha256 = async (text) => hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))).slice(2);
const proof = await (await fetch("/api/proof")).json();

$("rule").textContent = `At ${proof.cafe}, every ${proof.goal} stamps = ${proof.reward}.`;
$("gates").textContent = proof.chip.gates;
$("goal").textContent = proof.goal;
$("facts").textContent = [
  `Stamp chip       TAP-02, ${proof.chip.gates} gates, nIn ${proof.chip.nIn}, nOut ${proof.chip.nOut}, nState ${proof.chip.nState}, taped out: ${proof.chip.tapedOut ? `yes, circuit ${proof.chip.circuitId} on ${proof.chip.processor}` : "not yet"}`,
  `Cross-check      X Layer (chain ${proof.adder.chainId}) processor ${proof.adder.processor}, circuit ${proof.adder.circuitId} (16-bit adder)`,
  `Factory          ${proof.adder.factory}`,
  `Log signing key  ed25519 ${proof.signingKey}`,
  `Log              ${proof.entries} entries, head ${proof.head ?? "(empty)"}`,
].join("\n");
$("netlist").textContent = "netlist " + proof.chip.netlist;

async function readLog() {
  const text = await (await fetch("/api/log")).text();
  return text.split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

$("verify").onclick = async () => {
  const out = $("verify-out");
  out.textContent = "Checking…";
  const chip = load(fromHex(proof.chip.netlist), proof.chip.nIn, proof.chip.nOut);
  let key = null;
  try {
    key = await crypto.subtle.importKey("raw", fromHex(proof.signingKey), { name: "Ed25519" }, false, ["verify"]);
  } catch {
    // older browsers lack Ed25519; the hash chain and chip replay still run
  }
  const log = await readLog();
  let prev = "0".repeat(64);
  let actions = 0, chainChecked = 0, sigs = 0;
  for (const e of log) {
    const problem = (msg) => { throw new Error(`entry ${e.seq}: ${msg}`); };
    try {
      if (e.prev !== prev) problem("does not link to the entry before it");
      if ((await sha256(JSON.stringify(FIELDS.map((k) => e[k] ?? null)))) !== e.hash) problem("was changed after it was written");
      if (key) {
        if (!(await crypto.subtle.verify("Ed25519", key, fromHex(e.sig), fromHex(e.hash)))) problem("signature does not match the cafe's key");
        sigs++;
      }
      if (e.kind === "action") {
        const r = beat(chip, unpack(fromHex(e.chip.stateIn), 4), unpack(fromHex(e.chip.inputs), 2));
        const count = (bits) => bits[0] | (bits[1] << 1) | (bits[2] << 2) | (bits[3] << 3);
        if (hex(pack(r.newState)) !== e.chip.stateOut || hex(pack(r.outputs)) !== e.chip.outputs) problem("chip replay gives a different answer");
        if (count(unpack(fromHex(e.chip.stateIn), 4)) !== e.before || count(r.outputs) !== e.after || r.outputs[5] !== 1) problem("count does not match the chip");
        actions++;
        if (!e.chain?.pending) chainChecked++;
      }
    } catch (error) {
      out.textContent = "✗ " + error.message;
      return;
    }
    prev = e.hash;
  }
  out.textContent = `✓ ${log.length} entries link up and none were changed.\n✓ ${actions} stamps and rewards replayed through the chip with the same answers.\n${key ? `✓ ${sigs} signatures match the cafe's key.` : "· This browser can't check Ed25519 signatures; the other checks ran."}\n· ${chainChecked} of ${actions} were also confirmed by the X Layer adder when they happened.`;
};

$("mine").onclick = async () => {
  const code = $("mycode").value.toUpperCase().replace(/[^0-9A-Z]/g, "");
  const ref = (await sha256("tapeqr-card:" + code)).slice(0, 16);
  const mine = (await readLog()).filter((e) => e.card === ref);
  $("mine-out").textContent = mine.length
    ? mine.map((e) => `#${e.seq} ${new Date(e.at).toLocaleString()}  ${e.action}  ${e.before} → ${e.after}  by ${e.staff}${e.chain?.pending ? "" : "  ✓ X Layer"}`).join("\n")
    : "No stamps found for that code.";
};

$("live").onclick = async () => {
  $("live-out").textContent = "Asking two X Layer nodes…";
  try {
    const r = await (await fetch("/api/check")).json();
    $("live-out").textContent = r.ok ? `✓ ${r.a} + ${r.b} = ${r.sum}. In ${r.inputHex}, out ${r.outputHex}. Nodes: ${r.rpcs.join(", ")}` : "✗ " + (r.error || "unexpected answer");
  } catch (error) {
    $("live-out").textContent = "✗ " + error.message;
  }
};
