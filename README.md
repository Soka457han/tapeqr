# TapeQR

A table QR for a cafe. The guest scans, picks the food, and the total comes back from a TapeOut circuit on X Layer. No wallet on the phone.

Built for X Layer TapeOut Accelerate. Solo entry. New project for this event.

## Run

```bash
npm install
npm test
npm start
```

Open http://127.0.0.1:4173

`npm test` asks X Layer for the public adder’s known vector, 1200 + 345 = 1545, then adds a three-item bill.

## What the guest does

1. The page checks the adder before the order button turns on.
2. Add mint tea ($3.50), flatbread ($8.00), or the night grill ($24.00).
3. Ask the circuit. The server calls `eval` on processor 39, circuit 13, through two X Layer RPCs. They must return the same bytes.
4. PayPal and BEM open a prototype sheet. They do not charge a card and do not ask for a seed phrase.

Scan `/qr.svg?table=7` or open `/?table=7`.

## TapeOut

| | |
|---|---|
| Chain | X Layer, chain id 196 |
| Factory | `0x1f09DAeFA827f02CBb40967cc91b259763760761` |
| Processor | 39, `0xca6fa40e0b548aba9132f3f5050ee4c4c5eb7340` |
| Circuit | 13, the public 16-bit adder, 32 input bits, 17 output bits, 447 gates |
| Call | `eval(uint256 id, bytes inputs)`, selector `0x934d06ea` |
| RPCs | `https://rpc.xlayer.tech` and `https://xlayerrpc.okx.com` |

This demo uses that existing adder. It does not tape out a new circuit and it does not move money. A merchant’s own price circuit is the next tape-out. The interface may stay off-chain; the rules require the total itself to come from X Layer, and it does.

## Who pays

The guest pays the cafe for the meal. The cafe pays TapeQR one percent of settled bills for the printed QR. They keep using it because the card on the table never changes, and anyone can re-run the same bytes.

## Event

Submit the access link, this repository, and a demo video under three minutes. Deadline on the event page: 7 Dec 2026, 23:59 UTC, marked provisional. Form and rules: https://web3.okx.com/xlayer/build-x-series
