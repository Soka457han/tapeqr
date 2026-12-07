# Pitch

Own voice. Under three minutes. Story first.

1. Hook. "Blonskr asked who built TapeQR, and whether it was already done. This is the table."
2. Statistic. "1,200 plus 345 is 1,545. That sum is on screen before the order, read live from a TapeOut adder on X Layer. WeChat did not win because people understood the payment network. They won because the customer scanned once."
3. Problem. A guest will not install a wallet to pay for tea. A cafe will not teach them. The price still has to be a number anyone can re-run, or the merchant is just trusting a webpage.
4. So I built this. Scan table 7. Add mint tea, flatbread, and the night grill. Ask the circuit. Two X Layer nodes must agree. The page shows the hex that went in and the hex that came back. PayPal and BEM are labeled prototypes: no card, no seed phrase. The integer is what a real checkout would settle.
5. Close. One card stays on the table. The cash register is processor 39, circuit 13. The merchant pays for the seat, one percent of settled bills. The guest just scans.

## What a judge can check

- Chain 196, processor `0xca6fa40e0b548aba9132f3f5050ee4c4c5eb7340`, circuit 13.
- Known vector from the public adder: input `0xb0045901`, output `0x090600`, sum 1545.
- The bill button stays off until that vector passes, and stays off if the two RPCs disagree.
