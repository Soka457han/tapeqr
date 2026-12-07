# TapeQR Stamps

A cafe stamp card whose reward rule is a TapeOut chip.

A guest scans the card on the table and gets a stamp card on their phone, with no app, no account and no mention of blockchains. At the till, staff scan the guest's card (or find it by first name and the last 4 phone digits) and tap Give stamp. The stamp is saved at once; the X Layer check runs right after, so the till never waits on the chain. Five stamps get a free mint tea.

The "5 stamps = a free tea" rule is a logic circuit, and every stamp goes into a public log. The cafe can't quietly move the goal, and a guest who thinks they were short-changed can check.

Built for X Layer TapeOut Accelerate by a solo builder. MIT licensed.

## Run it

```bash
npm install
npm test        # chip tests offline, then an end-to-end run against live X Layer
npm start       # prints the owner and staff PINs on first run
```

| Page | For |
| --- | --- |
| `/` | the guest's stamp card |
| `/desk` | staff (stamp, give reward) and the owner (report), behind a PIN |
| `/table` | the printable table card with the QR |
| `/proof` | anyone: replay the log, check signatures, find your own stamps |

Settings are environment variables: `CAFE_NAME`, `REWARD`, `GOAL` (2 to 15), `PUBLIC_URL`, `DATA_DIR`, `PORT`, `HOST`. Staff are managed with `node staff.mjs add "Ana" staff 482193`, `node staff.mjs list` and `node staff.mjs remove "Ana"`.

## How it uses TapeOut

### The stamp chip

`stampcard.mjs` builds a TAP-02 netlist of NAND and LATCH gates for each cafe, with the goal wired into the gates. Four LATCH cells hold the count. The chip takes 2 inputs (stamp, redeem) and gives 6 outputs (next count, reward unlocked, accepted), and one staff action is one beat. A 5-stamp chip is 56 gates (52 NAND, 4 LATCH) and 380 bytes, and it can go to `tapeout(netlist, 2, 6)` on the X Layer factory unchanged.

### The evaluator

`netlist.mjs` is a port of TapeOut's TAP-02 reference evaluator. `test-chip.mjs` runs it against the official TAP-02 vectors (NAND, constants, popcount #3151, the toggle latch and the ill-formed cases), then checks every chip from goal 2 to 15 at every count with every action.

### The live cross-check

`circuit.mjs` repeats each decision on X Layer with the public 16-bit adder: processor `0xca6fa40e0b548aba9132f3f5050ee4c4c5eb7340`, circuit 13, chain 196. A stamp is checked as `count + 1`, and "reward unlocked" is the carry out of `count + (65536 − goal)`. Two RPC nodes must return the same bytes. These checks run in the background after each stamp. When X Layer can't be reached they wait and retry on their own.

### The log

`store.mjs` writes one line per action. Each line holds the chip's state in and out, the hash of the line before, and the cafe's Ed25519 signature. Card counts are rebuilt from the log at startup, so the log is the record. The public log shows a card reference keyed with a server secret, so card codes can't be brute-forced from it.

### Anchoring

`anchor.mjs` gives the server its own small X Layer wallet. Once a day, or every 100 entries, it sends 0 OKB to itself with the log's latest hash as the data, and logs the transaction. After that the cafe can't rewrite anything up to that point without the anchored hash going missing, and the verifier also flags a wallet that has sent more transactions than the log shows. The wallet needs a little OKB for gas; its address is printed at startup and shown on the owner's desk. Set `ANCHOR=off` to turn it off.

Anyone can check the log at `/proof` in a browser, or from any machine. Both use the same `verifier.mjs`: links, signatures, a replay of every action through the chip, each card's count adding up from one entry to the next, and every anchor looked up on X Layer:

```bash
node verify.mjs https://the-cafe-url
```

## What's on chain and what isn't

The chip is not taped out yet. Taping out is done once, by the builder, from `/tapeout`: connect an X Layer wallet, and the page reads the fee (`TAPEOUT_FEE()`, 0.0013 OKB on processor 39 today) and your gate token balances (52 of token #0 and 4 of token #1 for a goal-5 chip; that token #1 is the LATCH token is our reading, and the dry run shows the real need), runs a dry run, and only then lets your wallet ask you to confirm. The page never signs anything itself.

After tape-out, set `CHIP_PROCESSOR` and `CHIP_ID` and restart. The server first checks that the circuit on X Layer is this netlist byte for byte and refuses to start if it isn't. From then on every stamp is re-run with a read-only `step()` call on the real chip, and `/proof` reads the netlist from X Layer instead of trusting the cafe's copy. Guests and staff still never need a wallet.

Stamp counts live on the cafe's server. The daily anchor means no stamp can be edited or removed afterwards without it showing.

It doesn't take payments. The cafe keeps its own till.

## Business

The customers are small cafes that use paper stamp cards today. They pay a flat $9 a month after a free first month, with no per-stamp fees. In return they get stamps guests can't lose (the code brings a card back on any phone, and a household can share one), a record of which staff member gave each stamp, and a report of who keeps coming back and who hasn't been in for 30 days.

## Security

Each staff member has their own PIN, hashed with scrypt, and no two people can share one. Sessions use HttpOnly, SameSite=Strict cookies, end after 30 idle minutes, and end at once when someone is removed. Five wrong PINs from one address lock it out for 10 minutes, and 30 wrong PINs from anywhere pause all sign-ins for 10 minutes. A card can get one stamp every 2 minutes, and the check and the write happen with nothing in between, so two tills can't both give a reward. New cards and code lookups are rate limited per address. Pages run under a strict CSP with no inline scripts, and data is never inserted as HTML. Card codes are 8 characters from an alphabet without look-alike characters, about 40 bits.
