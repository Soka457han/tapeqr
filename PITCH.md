# Pitch

Under three minutes, in my own voice.

1. Hook. Blonskr asked who built TapeQR and whether it was done. It's done, and it changed: the first version added up a bill on chain, which nobody needed. This one keeps a cafe's promise.
2. Problem. Paper stamp cards get lost, and app loyalty programs need a download nobody wants. Either way the guest has to trust that "5 stamps = free tea" won't quietly become 6.
3. Show it. Scan the table card and the stamp card opens with no app and no sign-up. At the till, staff scan the guest's card and tap Give stamp, and the stamp appears on the guest's phone. On the fifth, the screen says the tea is ready.
4. The chip. The rule is a 56-gate TapeOut netlist with four LATCH cells holding the count, and it's ready to tape out. Every stamp is replayed through it and run again on X Layer. Once a day the server writes the log's fingerprint to X Layer, so not even the cafe can rewrite history. Open /proof and the browser checks the whole log against the chain itself.
5. Close. A cafe pays $9 a month. Its guests never lose a stamp, the owner sees who comes back, and every stamp says who gave it.

## What a judge can check

- `npm test` passes the official TAP-02 vectors and tests every chip from goal 2 to 15.
- `/proof` replays every logged stamp through the chip, checks every signature and every card's running count, and looks up each anchor on X Layer.
- `node verify.mjs <url>` does the same from any machine.
- X Layer chain 196, adder processor `0xca6fa40e0b548aba9132f3f5050ee4c4c5eb7340`, circuit 13.
