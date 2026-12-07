<p align="center"><img src="docs/readme/logo.png" alt="TapeQR logo" width="160"></p>

# TapeQR Stamps

A cafe stamp card where the reward rule is a TapeOut logic chip on X Layer. Guests scan a QR code on the table and get a card on their phone, and staff give stamps from a desk page. Every stamp is replayed through a 56-gate TAP-02 circuit, checked again on X Layer and written to a signed log that anyone can audit.

**X Layer TapeOut Accelerate** · solo builder · MIT licensed · guests and staff never need a wallet

| | |
|---|---|
| **Live app** | [tapeqr.vercel.app](https://tapeqr.vercel.app) (made for phones) |
| **Check the record** | [/proof](https://tapeqr.vercel.app/proof) replays the whole log in your browser and reads X Layer directly |
| **Staff desk** | [/desk](https://tapeqr.vercel.app/desk): sign in with a PIN, or press **Try the desk in a practice cafe** (no PIN) |
| **Table card** | [/table](https://tapeqr.vercel.app/table), the printable QR for each table |
| **Tape out the chip** | [/tapeout](https://tapeqr.vercel.app/tapeout), the builder's one-time page, signed in your own wallet |
| **Chain** | X Layer mainnet (chain 196), adder processor `0xca6fa40e0b548aba9132f3f5050ee4c4c5eb7340`, circuit 13 |
| **Code** | [Run it](#run-it) · [Deploy your own](#deploy-your-own-free) · [How it works](#how-it-works) |

## Try it in 60 seconds

You don't need a wallet, an app or an account.

1. Open [tapeqr.vercel.app](https://tapeqr.vercel.app) on your phone and tap **Start my card**. You get a card with a QR code and an 8-character code.
2. Open [/proof](https://tapeqr.vercel.app/proof) and press **Check the whole log**. Your browser checks every signature, replays every stamp through the chip and reads X Layer itself, without trusting the cafe's server for any of it.
3. Paste your card code into **My stamps** to see your own entries in the public log. The log shows a keyed reference, never your code.
4. Press **Ask X Layer** for a live call to the public adder circuit, the same one that re-checks each stamp.
5. Open [/desk](https://tapeqr.vercel.app/desk) and press **Try the desk in a practice cafe**. You're signed in as the owner of a separate practice cafe, with a sample guest card on the counter. Give it a stamp, look at the owner report and add or remove staff. Practice data has its own log and keys and never touches the real cafe.

## What it looks like

| Guest's phone | Staff desk and owner report | Public proof page |
|---|---|---|
| ![The guest's stamp card: three of five stamps, a QR code and the card code](docs/readme/card.png) | ![The desk signed in as owner: scan or type a card code, and the owner report below](docs/readme/desk.png) | ![The fair play page: the rule is a 56-gate chip, a signed log, and a daily lock on X Layer](docs/readme/proof.png) |

## The problem

Paper stamp cards get lost, faked and forgotten. Loyalty apps want a download and an account, and most guests won't bother for a coffee. In both cases the guest has to take the cafe's word for the rule. If "5 stamps = a free tea" becomes 6 one week, or a stamp goes missing, the guest has nothing to point at.

Owners can't see which staff member gave which stamp, who keeps coming back, or who stopped coming.

## Who it's for

Small cafes, tea shops and bakeries that use paper cards today. The guest scans a QR code. Staff need one PIN each and a phone or tablet at the till. The owner gets a weekly view of returning guests without running a CRM.

## How it works

```
 guest phone ──scan table QR──▶  /            card code + QR, no account
 staff desk  ──PIN, scan card──▶ /desk        Give stamp · Give the reward
                                   │
                                   ▼
                    stamp chip (TAP-02, 56 gates)      decides: accepted? next count? reward unlocked?
                                   │
                    signed, hash-linked log entry      Ed25519, written under a lock
                                   │
              ┌────────────────────┴─────────────────────┐
              ▼                                          ▼
   X Layer re-check (background)              daily anchor (server's own wallet)
   adder circuit 13 today, or the             0 OKB tx to itself, data = log head hash
   taped-out chip via step()
              │                                          │
              └──────────────▶  /proof  ◀────────────────┘
                     browser verifies everything itself
```

### The stamp chip

`stampcard.mjs` builds a TAP-02 netlist of NAND and LATCH gates for each cafe, with the goal wired into the gates. Four LATCH cells hold the count. The chip takes 2 inputs (stamp, redeem) and gives 6 outputs (next count, reward unlocked, accepted), and each staff action is one beat. A 5-stamp chip is 56 gates (52 NAND, 4 LATCH) and 380 bytes, and it can go to `tapeout(netlist, 2, 6)` on X Layer unchanged.

`netlist.mjs` is a port of TapeOut's TAP-02 reference evaluator. `test-chip.mjs` runs it against the official vectors (NAND, constants, popcount #3151, the toggle latch and the ill-formed cases), then tests every chip from goal 2 to 15 at every count with every action.

### The X Layer re-check

A stamp is saved at once, so the till never waits on the chain. Right after, the server asks X Layer the same question. Until the chip is taped out it uses the public 16-bit adder (circuit 13): a stamp is checked as `count + 1`, and "reward unlocked" is the carry out of `count + (65536 − goal)`. Two RPC nodes must return the same bytes, and the result goes into the log as its own signed entry. After tape-out, the server calls `step()` on the real chip instead.

### The log

Every action becomes one log line holding the chip's state in and out, the hash of the line before, and the cafe's Ed25519 signature. Card counts are always rebuilt from the log and never stored separately, so the log is the record. The public log shows a card reference keyed with a server secret, which stops anyone brute-forcing card codes from it.

### The anchor

The server has its own small X Layer wallet. Once a day, or every 100 entries, it sends 0 OKB to itself with the log's latest hash as the data, and logs that transaction. After that the cafe can't rewrite anything before that point without the anchored hash going missing. The verifier also flags a wallet that has sent more transactions than the log records.

### The verifier

`verifier.mjs` runs in the browser (`/proof`) and in Node (`node verify.mjs <url>`). It checks:

- every link and every signature
- a replay of each action through the chip
- that each card's count carries on from one entry to the next, so a forged, re-signed log still can't make a count jump
- every X Layer re-check
- every anchor transaction, looked up on chain (sender, data and block)

## What is real and what is not

| | Status |
|---|---|
| Stamp chip, TAP-02 netlist | Real: 56 gates, passes the official vectors. **Not taped out yet.** Tape-out is done once from `/tapeout` in the builder's own wallet: 52 NAND and 4 LATCH gate tokens, minted on the processor's gate token contract at 0.00066 OKB each plus 0.00066 OKB per mint (0.03828 OKB), then the 0.0013 OKB TapeOut fee. The page mints only what's missing and dry-runs every step first. |
| X Layer re-check of every stamp | Real and live on mainnet, through the public adder circuit until the chip is taped out. |
| Signed, hash-linked log | Real. |
| Daily anchor on X Layer | Code done and tested. **Waiting for gas:** the anchor wallet needs a little OKB before the first anchor goes out. |
| Payments | None. The cafe keeps its own till, and TapeQR only counts stamps. |
| Cafes using it | None yet. A pilot cafe is the next step. |

After tape-out, set `CHIP_PROCESSOR` and `CHIP_ID`. At startup the server checks that the circuit on X Layer matches this netlist byte for byte and refuses to start if it doesn't. From then on `/proof` reads the netlist from X Layer instead of from the cafe.

## For judges

1. Run `npm install && npm test`. It runs the official TAP-02 vectors and every chip from goal 2 to 15, then an end-to-end run against live X Layer. That run covers instant stamps, two tills redeeming at once (exactly one wins), background checks, the anchor wallet, the verifier catching an edited entry and a forged re-signed log, staff removal and rate limits.
2. On [/proof](https://tapeqr.vercel.app/proof), press **Check the whole log** for the same checks in your browser.
3. Run `node verify.mjs https://tapeqr.vercel.app` from any machine.
4. On [/tapeout](https://tapeqr.vercel.app/tapeout), connect a wallet to see the fee, your gate token balances and a dry run. Nothing is sent unless you confirm in the wallet.

## Safety

Each staff member has their own PIN, hashed with scrypt, and no two people can share one. Cookies are HttpOnly and SameSite=Strict. Sessions end after 30 idle minutes, and at once when someone is removed or demoted.

Five wrong PINs from one address lock it out for 10 minutes, and 30 wrong PINs from anywhere pause all sign-ins for 10 minutes. Card creation and code lookups are rate limited per address. Card codes are 8 characters from an alphabet without look-alike characters, about 40 bits.

The check and the log write happen under one storage lock, so two tills or two server instances can't both hand out the same reward. A card takes at most one stamp every 2 minutes.

The practice cafe runs the same code on its own storage keys, with its own signing key and wallet, so nothing done there can reach the real log, cards or staff.

Pages run under a strict CSP with no inline scripts or styles, and data is never inserted as HTML.

The signing key, ref key and anchor wallet key are created once on the server and are never printed or committed. The anchor wallet only ever sends 0 OKB to itself. Guests and staff never sign anything; the only wallet step is the builder's one-time tape-out, confirmed in their own wallet.

## Business model

A flat $9 a month per cafe after a free first month, with no per-stamp fees. The cafe gets:

- stamps guests can't lose: the code brings a card back on any phone, and staff can find it by first name and the last 4 phone digits
- a record of which staff member gave each stamp
- a report of who keeps coming back and who hasn't been in for 30 days

Because it's open source, a cafe with a technical friend can run it for free.

## Limits

- One cafe per deployment. Several branches need several deployments, or a small change to key the data by cafe.
- The whole log is read per request. That's fine for thousands of stamps; past about 50,000 it needs paging.
- On Vercel's free plan the background sweep runs once a day. Stamps are still checked straight after they're given; the sweep only catches checks that failed then.
- "Stamps today" on the owner report uses the server's time zone (UTC on Vercel).

## Run it

```bash
npm install
npm test        # chip tests offline, then end to end against live X Layer
npm start       # http://127.0.0.1:4173, prints the owner and staff PINs on first run
```

Locally everything is stored in `data/kv.json`. The owner can add, change and remove staff from the owner report on `/desk`, or from the command line with `node staff.mjs add "Ana" staff 482193`, `node staff.mjs list` and `node staff.mjs remove "Ana"`.

Settings are environment variables:

| Variable | Default | |
|---|---|---|
| `CAFE_NAME` | Desert Cafe | shown on cards and the proof page |
| `REWARD` | a free mint tea | |
| `GOAL` | 5 | stamps per reward, 2 to 15 (changes the chip) |
| `COOLDOWN_SEC` | 120 | minimum time between two stamps on one card |
| `PUBLIC_URL` | from the request | used in the table QR |
| `CHIP_PROCESSOR`, `CHIP_ID` | unset | the taped-out chip; turns on live `step()` checks |
| `ANCHOR`, `ANCHOR_HOURS`, `ANCHOR_EVERY` | on, 24, 100 | anchoring |
| `KV_REST_API_URL`, `KV_REST_API_TOKEN` | unset | Upstash Redis; used instead of the local file when set |
| `CRON_SECRET` | unset | protects `/api/cron` on Vercel |
| `SETUP_CODE` | unset | the code in the owner's setup link; lets them set up, or reset, their PIN in the browser. Without it that's switched off |

## Deploy your own (free)

1. Fork this repo and import it on [Vercel](https://vercel.com/new). No build settings are needed.
2. In the project, open **Storage** and add **Upstash Redis** on the free plan. It sets `KV_REST_API_URL` and `KV_REST_API_TOKEN`.
3. Add `CRON_SECRET` and `SETUP_CODE` (long random strings) and your `CAFE_NAME`, `REWARD` and `GOAL`, then redeploy.
4. Send the cafe owner their setup link, `https://<your-app>/desk#setup=<SETUP_CODE>`. It opens **Set up your cafe** with the code already filled in (the part after `#` never reaches a server). They type their name and a PIN they choose and they're signed in as owner, then add staff from the owner report. If they forget their PIN, the same link, or **Forgot the owner PIN?** with the code, sets a new one. You keep the link; the owner keeps only their PIN.
5. Print `/table` and put one on each table.

The server creates its keys on first use and keeps them in Redis. The owner report shows the anchor wallet's address; send it a little OKB on X Layer to turn on daily anchoring. To move from a local install, `node --env-file=.env.production.local migrate.mjs` copies your keys and staff across, and `--with-log` copies cards and the log too.

## Files

| File | What it does |
|---|---|
| `stampcard.mjs` | builds the TAP-02 stamp chip for a goal |
| `netlist.mjs` | TAP-02 reference evaluator (also runs in the browser) |
| `circuit.mjs` | X Layer reads: adder cross-check, `step()`, netlist |
| `store.mjs` | cards and the signed log |
| `kv.mjs` | storage: Upstash Redis, or a local JSON file |
| `anchor.mjs` | the server's anchor wallet |
| `verifier.mjs`, `verify.mjs` | the shared verifier, in the browser and on the command line |
| `app.mjs` | every route; Vercel runs it as the function |
| `server.mjs` | local server and the 5-minute sweep |
| `staff.mjs`, `migrate.mjs` | PIN management, and moving data into storage |
| `public/` | guest card, desk, proof, table card and tape-out pages |

## Built with

Node.js, [ethers](https://docs.ethers.org/v6/) for the anchor wallet, [qrcode](https://github.com/soldair/node-qrcode), Upstash Redis and Vercel, on TapeOut's TAP-02 format and X Layer mainnet. No front-end framework.

## License

MIT, see [LICENSE](LICENSE).
