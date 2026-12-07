# TapeQR Stamps

A cafe stamp card whose reward rule is a TapeOut chip.

A guest scans the card on the table and gets a stamp card on their phone, with no app, no account and no mention of blockchains. At the till, staff scan the guest's card and tap Give stamp. Five stamps get a free mint tea.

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

`stampcard.mjs` builds a TAP-02 netlist of NAND and LATCH gates for each cafe, with the goal wired into the gates. Four LATCH cells hold the count. The chip takes 2 inputs (stamp, redeem) and gives 6 outputs (next count, reward unlocked, accepted), and one staff action is one beat. A 5-stamp chip is 87 gates and 597 bytes, and it can go to `tapeout(netlist, 2, 6)` on the X Layer factory unchanged.

### The evaluator

`netlist.mjs` is a port of TapeOut's TAP-02 reference evaluator. `test-chip.mjs` runs it against the official TAP-02 vectors (NAND, constants, popcount #3151, the toggle latch and the ill-formed cases), then checks every chip from goal 2 to 15 at every count with every action.

### The live cross-check

`circuit.mjs` repeats each decision on X Layer with the public 16-bit adder: processor `0xca6fa40e0b548aba9132f3f5050ee4c4c5eb7340`, circuit 13, chain 196. A stamp is checked as `count + 1`, and "reward unlocked" is the carry out of `count + (65536 − goal)`. Two RPC nodes must return the same bytes. When X Layer can't be reached, the stamp still counts and is marked for a later check, which the owner runs from the desk.

### The log

`store.mjs` writes one line per action. Each line holds the chip's state in and out, the adder calls, the hash of the line before, and the cafe's Ed25519 signature. The public log shows a hashed card reference, never the card code. Anyone can check it at `/proof` in a browser, or from any machine:

```bash
node verify.mjs https://the-cafe-url
```

## What's on chain and what isn't

The chip is not taped out yet. Taping out is done once, by the builder, from `/tapeout`: connect an X Layer wallet, and the page reads the fee (`TAPEOUT_FEE()`, 0.0013 OKB on processor 39 today) and your gate token balances (83 of token #0 and 4 of token #1 for a goal-5 chip), runs a dry run, and only then lets your wallet ask you to confirm. The page never signs anything itself.

After tape-out, set `CHIP_PROCESSOR` and `CHIP_ID` and restart. The server first checks that the circuit on X Layer is this netlist byte for byte and refuses to start if it isn't. From then on every stamp is a read-only `step()` call on the real chip, and `/proof` shows the circuit's address. Guests and staff still never need a wallet.

Stamp counts live on the cafe's server. The log means no stamp can be edited or removed later without it showing.

It doesn't take payments. The cafe keeps its own till.

## Business

The customers are small cafes that use paper stamp cards today. They pay a flat $9 a month after a free first month, with no per-stamp fees. In return they get stamps guests can't lose (the code brings a card back on any phone, and a household can share one), a record of which staff member gave each stamp, and a report of who keeps coming back and who hasn't been in for 30 days.

## Security

Each staff member has their own PIN, hashed with scrypt. Sessions use HttpOnly, SameSite=Strict cookies, and five wrong PINs lock sign-in for 10 minutes. A card can get one stamp every 2 minutes. Pages run under a strict CSP with no inline scripts, and data is never inserted as HTML. Card codes are 8 characters from an alphabet without look-alike characters, about 40 bits.
