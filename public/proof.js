import { verifyLog } from "/verifier.mjs";

const $ = (id) => document.getElementById(id);
const proof = await (await fetch("/api/proof")).json();

$("rule").textContent = `At ${proof.cafe}, every ${proof.goal} stamps = ${proof.reward}.`;
$("gates").textContent = proof.chip.gates;
$("goal").textContent = proof.goal;
$("facts").textContent = [
  `Stamp chip       TAP-02, ${proof.chip.gates} gates, nIn ${proof.chip.nIn}, nOut ${proof.chip.nOut}, nState ${proof.chip.nState}, taped out: ${proof.chip.tapedOut ? `yes, circuit ${proof.chip.circuitId} on ${proof.chip.processor}` : "not yet"}`,
  `Cross-check      X Layer (chain ${proof.adder.chainId}) processor ${proof.adder.processor}, circuit ${proof.adder.circuitId} (16-bit adder)`,
  `Factory          ${proof.adder.factory}`,
  `Log signing key  ed25519 ${proof.signingKey}`,
  `Anchor wallet    ${proof.anchor.address} (writes the log head to X Layer daily)`,
  `Log              ${proof.entries} entries, head ${proof.head ?? "(empty)"}`,
].join("\n");
$("netlist").textContent = "netlist " + proof.chip.netlist;

async function readLog() {
  const text = await (await fetch("/api/log")).text();
  return text.split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

$("verify").onclick = async () => {
  const out = $("verify-out");
  $("verify").classList.add("busy");
  out.textContent = "Checking, and reading X Layer…";
  try {
    const r = await verifyLog(await readLog(), proof);
    out.textContent = [
      `✓ ${r.entries} entries link up and none were changed.`,
      r.signatures ? `✓ ${r.signatures} signatures match the cafe's key.` : null,
      `✓ ${r.actions} stamps and rewards replayed through the chip with the same answers, and every card's count adds up.`,
      `✓ ${r.checked} of ${r.actions} were also re-run on X Layer${r.failedChecks ? `; ⚠ ${r.failedChecks} did not match` : ""}.`,
      r.anchors ? `✓ ${r.anchors} anchors found on X Layer: the log up to the latest one can't be rewritten.` : "· No anchors on X Layer yet.",
      ...r.notes,
    ].filter(Boolean).join("\n");
  } catch (error) {
    out.textContent = "✗ " + error.message;
  }
  $("verify").classList.remove("busy");
};

$("mine").onclick = async () => {
  let ref;
  try {
    ref = (await (await fetch("/api/cards/" + encodeURIComponent($("mycode").value.trim()))).json()).ref;
  } catch {}
  if (!ref) return ($("mine-out").textContent = "No card with that code.");
  const log = await readLog();
  const checked = new Set(log.filter((e) => e.kind === "recheck" && !e.chain?.failed).map((e) => e.ref));
  const mine = log.filter((e) => e.card === ref);
  $("mine-out").textContent = mine.length
    ? mine.map((e) => `#${e.seq} ${new Date(e.at).toLocaleString()}  ${e.action}  ${e.before} → ${e.after}  by ${e.staff}${checked.has(e.seq) ? "  ✓ X Layer" : ""}`).join("\n")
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
