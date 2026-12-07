import { knownVector, sumOnChain } from "./circuit.mjs";

const vector = await knownVector();
if (!vector.ok) {
  console.error("known vector failed", vector);
  process.exit(1);
}
const bill = await sumOnChain([350, 800, 2400]);
if (bill.total !== 3550) {
  console.error("bill total failed", bill.total);
  process.exit(1);
}
console.log("ok", vector.sum, bill.total);
