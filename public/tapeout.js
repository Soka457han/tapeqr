// Builds the tapeout(netlist, nIn, nOut) call for the user's own wallet. Nothing is signed here.
const $ = (id) => document.getElementById(id);
const wallet = window.okxwallet || window.ethereum;
const CHAIN = "0xc4"; // X Layer, 196
const proof = await (await fetch("/api/proof")).json();
const chip = proof.chip;
let account = null;
let call = null; // { to, data, value }
let missing = null; // { token, list: [{ id, n, value }] } gate tokens to mint before the tape-out

const word = (n) => BigInt(n).toString(16).padStart(64, "0");
const addrWord = (a) => a.toLowerCase().replace(/^0x/, "").padStart(64, "0");
const net = chip.netlist.slice(2);
const DATA = "0x7bd3ac1d" + word(96) + word(chip.nIn) + word(chip.nOut) + word(net.length / 2) + net.padEnd(Math.ceil(net.length / 64) * 64, "0");
const okb = (wei) => (Number(BigInt(wei)) / 1e18).toFixed(6) + " OKB";
const rpc = (method, params) => wallet.request({ method, params }); // the wallet: connect and send only
// Reads go straight to X Layer's public nodes (first one, then the other): wallets often hide the real error
// behind "Internal JSON-RPC error", and a read never needs the wallet.
async function chain(method, params) {
  let last;
  for (const url of proof.anchor.rpcs) {
    try {
      const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
      const body = await res.json();
      if (body.error) throw Object.assign(new Error(body.error.message), { data: body.error.data, reverted: body.error.code === 3 });
      return body.result;
    } catch (error) {
      if (error.reverted) throw error; // the contract said no: the other node will say the same
      last = error;
    }
  }
  throw last;
}
const read = (to, data, extra = {}) => chain("eth_call", [{ to, data, ...extra }, "latest"]);

// count NAND and LATCH records: one token of each kind is burned per record
const gates = { nand: 0, latch: 0 };
for (let p = 0; p < net.length; ) {
  const op = net.slice(p, p + 2);
  if (op === "00") { gates.nand++; p += 14; } else { gates.latch++; p += 8; }
}
$("chip").textContent = `Chip: TAP-02, goal ${proof.goal}, ${chip.gates} gates (${gates.nand} NAND + ${gates.latch} LATCH), nIn ${chip.nIn}, nOut ${chip.nOut}, ${net.length / 2} bytes` +
  (chip.tapedOut ? `\nAlready live: circuit ${chip.circuitId} on ${chip.processor}` : "");

function explain(error) {
  const data = error?.data?.data || error?.data?.originalError?.data || error?.data || "";
  if (typeof data === "string" && data.startsWith("0x03dee4c5")) { // ERC1155InsufficientBalance(sender, balance, needed, tokenId)
    const w = (i) => BigInt("0x" + data.slice(10 + 64 * i, 74 + 64 * i));
    return `You need ${w(2)} of gate token #${w(3)} (${w(3) === 0n ? "NAND" : "LATCH"}) and have ${w(1)}.`;
  }
  if (typeof data === "string" && data.startsWith("0xe237d922")) return "Your gate tokens need approval for this processor first."; // ERC1155MissingApprovalForAll
  if (error?.code === 4001) return "You cancelled it in your wallet.";
  if (/OutOfFunds|insufficient funds|insufficient$/i.test(error?.message || "")) return "Not enough OKB in this wallet for this, plus gas.";
  return error?.message || String(error);
}

$("connect").onclick = async () => {
  if (!wallet) return ($("needs").textContent = "No wallet found in this browser. Install OKX Wallet (or MetaMask) and reload.");
  try {
    [account] = await rpc("eth_requestAccounts");
    try {
      await rpc("wallet_switchEthereumChain", [{ chainId: CHAIN }]);
    } catch (error) {
      if (error.code !== 4902) throw error;
      await rpc("wallet_addEthereumChain", [{ chainId: CHAIN, chainName: "X Layer", nativeCurrency: { name: "OKB", symbol: "OKB", decimals: 18 }, rpcUrls: ["https://rpc.xlayer.tech"], blockExplorerUrls: ["https://www.oklink.com/xlayer"] }]);
    }
    $("connect").textContent = "Connected: " + account.slice(0, 6) + "…" + account.slice(-4);
    $("check").disabled = false;
  } catch (error) {
    $("needs").textContent = explain(error);
  }
};

$("check").onclick = async () => {
  const to = $("processor").value.trim();
  $("send").disabled = true;
  $("needs").textContent = "Reading X Layer…";
  try {
    const fee = await read(to, "0xadfb2b69"); // TAPEOUT_FEE()
    // the gate tokens are an ERC1155 the processor names (0x36e07b61); NAND() is id 0 and LATCH() id 1 on it
    const token = "0x" + (await read(to, "0x36e07b61")).slice(26);
    const bal = async (id) => BigInt(await read(token, "0x00fdd58e" + addrWord(account) + word(id))); // balanceOf(account, id)
    const [nand, latch, okbBal] = [await bal(0), await bal(1), await chain("eth_getBalance", [account, "latest"])];
    const lines = [
      `Fee: ${okb(fee)} (you have ${okb(okbBal)}, plus a little for gas)`,
      `NAND gate tokens (#0): need ${gates.nand}, you have ${nand}`,
      `LATCH gate tokens (#1): need ${gates.latch}, you have ${latch}`,
      `Gate token contract: ${token}`,
    ];
    // gate tokens are minted on the token contract: mint(id, amount) costs price x amount + a fee per mint
    const price = BigInt(await read(token, "0x6817c76c")), mintFee = BigInt(await read(token, "0xb0e21e8a"));
    const list = [[0, gates.nand - Number(nand)], [1, gates.latch - Number(latch)]].filter(([, n]) => n > 0)
      .map(([id, n]) => ({ id, n, value: price * BigInt(n) + mintFee }));
    missing = list.length ? { token, list } : null;
    $("mint").classList.toggle("hidden", !missing);
    $("mint-note").classList.toggle("hidden", !missing);
    if (missing) {
      const total = list.reduce((t, m) => t + m.value, 0n);
      $("mint").textContent = `Get the missing gate tokens (${okb(total)})`;
      lines.push(`Missing: ${list.map((m) => `${m.n} ${m.id ? "LATCH" : "NAND"}`).join(" and ")}, about ${okb(total)} to mint, plus gas.`);
    }
    call = { from: account, to, data: DATA, value: "0x" + BigInt(fee).toString(16) };
    try {
      const id = BigInt(await read(to, DATA, { from: account, value: call.value }));
      lines.push(`✓ Dry run passed. This will create circuit #${id}.`);
      call.expectedId = id; // if someone tapes out first the id shifts; the server's startup check catches a wrong CHIP_ID
      $("send").disabled = false;
    } catch (error) {
      lines.push("✗ Dry run failed: " + explain(error));
    }
    $("needs").textContent = lines.join("\n");
  } catch (error) {
    $("needs").textContent = explain(error);
  }
};

async function waitFor(hash) {
  for (;;) {
    await new Promise((ok) => setTimeout(ok, 2000));
    const receipt = await chain("eth_getTransactionReceipt", [hash]).catch(() => null);
    if (receipt) return receipt;
  }
}
const NL = String.fromCharCode(10);
$("mint").onclick = async () => {
  $("mint").disabled = true;
  const out = [];
  try {
    for (const m of missing.list) {
      const tx = { from: account, to: missing.token, data: "0x1b2ef1ca" + word(m.id) + word(m.n), value: "0x" + m.value.toString(16) };
      await read(tx.to, tx.data, { from: account, value: tx.value }); // dry run first: a mint that would fail is never sent
      out.push(`Minting ${m.n} ${m.id ? "LATCH" : "NAND"}: confirm in your wallet…`);
      $("needs").textContent = out.join(NL);
      const hash = await rpc("eth_sendTransaction", [tx]);
      const receipt = await waitFor(hash);
      if (receipt.status !== "0x1") throw new Error("the mint failed on chain: " + hash);
      out[out.length - 1] = `✓ Minted ${m.n} ${m.id ? "LATCH" : "NAND"} (${hash.slice(0, 10)}…)`;
      $("needs").textContent = out.join(NL);
    }
    $("check").click(); // read the new balances and run the tape-out dry run again
  } catch (error) {
    out.push("✗ " + explain(error));
    $("needs").textContent = out.join(NL);
  }
  $("mint").disabled = false;
};

$("send").onclick = async () => {
  $("send").disabled = true;
  try {
    const { expectedId, ...tx } = call;
    const hash = await rpc("eth_sendTransaction", [tx]);
    $("result").textContent = "Sent: " + hash + "\nWaiting for X Layer…";
    const receipt = await waitFor(hash);
    if (receipt.status !== "0x1") throw new Error("the transaction failed on chain: " + hash);
    $("result").textContent = `✓ Taped out as circuit #${expectedId} on ${tx.to}.\nTransaction ${hash}\n\nSet these on the server and restart it:\nCHIP_PROCESSOR=${tx.to}\nCHIP_ID=${expectedId}\nGOAL=${proof.goal}\n\nOn restart the server checks the chip on X Layer matches this netlist byte for byte.`;
  } catch (error) {
    $("result").textContent = "✗ " + explain(error);
    $("send").disabled = false;
  }
};
