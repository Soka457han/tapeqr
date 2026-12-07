// Check a cafe's stamp log from anywhere: node verify.mjs https://cafe.example
// Same checks as the /proof page (verifier.mjs), with the chip and anchors read from X Layer.
import { verifyLog } from "./verifier.mjs";
export { verifyLog };

if (process.argv[1]?.endsWith("verify.mjs")) {
  const target = process.argv[2];
  if (!target) throw new Error("usage: node verify.mjs <cafe url>");
  const proof = await (await fetch(target + "/api/proof")).json();
  const text = await (await fetch(target + "/api/log")).text();
  const r = await verifyLog(text.split("\n").filter(Boolean).map((l) => JSON.parse(l)), proof);
  console.log(`ok: ${r.entries} entries linked, signed and unchanged; ${r.actions} actions replay through the ${proof.chip.gates}-gate chip and every card adds up; ${r.checked} checked on X Layer (${r.failedChecks} failed); ${r.anchors} anchors found on X Layer`);
  for (const n of r.notes) console.log(n);
}
