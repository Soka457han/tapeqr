// Builds the tapeout(netlist, nIn, nOut) call for the user's own wallet. Nothing is signed here.
const $ = (id) => document.getElementById(id);
const wallet = window.okxwallet || window.ethereum;
const CHAIN = "0xc4"; // X Layer, 196
const proof = await (await fetch("/api/proof")).json();
const chip = proof.chip;
let account = null;
let call = null; // { to, data, value }

const word = (n) => BigInt(n).toString(16).padStart(64, "0");
const addrWord = (a) => a.toLowerCase().replace(/^0x/, "").padStart(64, "0");
const net = chip.netlist.slice(2);
const DATA = "0x7bd3ac1d" + word(96) + word(chip.nIn) + word(chip.nOut) + word(net.length / 2) + net.padEnd(Math.ceil(net.length / 64) * 64, "0");
const okb = (wei) => (Number(BigInt(wei)) / 1e18).toFixed(6) + " OKB";
const rpc = (method, params) => wallet.request({ method, params });
const read = (to, data, extra = {}) => rpc("eth_call", [{ to, data, ...extra }, "latest"]);

// count NAND and LATCH records: one token of each kind is burned per record
const gates = { nand: 0, latch: 0 };
for (let p = 0; p < net.length; ) {
  const op = net.slice(p, p + 2);
  if (op === "00") { gates.nand++; p += 14; } else { gates.latch++; p += 8; }
}
$("chip").textContent = `Chip: TAP-02, goal ${proof.goal}, ${chip.gates} gates (${gates.nand} NAND + ${gates.latch} LATCH), nIn ${chip.nIn}, nOut ${chip.nOut}, ${net.length / 2} bytes` +
  (chip.tapedOut ? `\nAlready live: circuit ${chip.circuitId} on ${chip.processor}` : "");

function explain(error) {
  const data = error?.data?.data || error?.data || "";
  if (typeof data === "string" && data.startsWith("0x03dee4c5")) { // ERC1155InsufficientBalance(sender, balance, needed, tokenId)
    const w = (i) => BigInt("0x" + data.slice(10 + 64 * i, 74 + 64 * i));
    return `You need ${w(2)} of gate token #${w(3)} on this processor and have ${w(1)}.`;
  }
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
    const bal = async (id) => BigInt(await read(to, "0x00fdd58e" + addrWord(account) + word(id))); // balanceOf(account, id)
    const [nand, latch, okbBal] = [await bal(0), await bal(1), await rpc("eth_getBalance", [account, "latest"])];
    const lines = [
      `Fee: ${okb(fee)} (you have ${okb(okbBal)}, plus a little for gas)`,
      `Gate token #0: need ${gates.nand}, you have ${nand}`,
      `Gate token #1: need ${gates.latch}, you have ${latch}`,
    ];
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

$("send").onclick = async () => {
  $("send").disabled = true;
  try {
    const { expectedId, ...tx } = call;
    const hash = await rpc("eth_sendTransaction", [tx]);
    $("result").textContent = "Sent: " + hash + "\nWaiting for X Layer…";
    let receipt = null;
    while (!receipt) {
      await new Promise((ok) => setTimeout(ok, 2000));
      receipt = await rpc("eth_getTransactionReceipt", [hash]);
    }
    if (receipt.status !== "0x1") throw new Error("the transaction failed on chain: " + hash);
    $("result").textContent = `✓ Taped out as circuit #${expectedId} on ${tx.to}.\nTransaction ${hash}\n\nSet these on the server and restart it:\nCHIP_PROCESSOR=${tx.to}\nCHIP_ID=${expectedId}\nGOAL=${proof.goal}\n\nOn restart the server checks the chip on X Layer matches this netlist byte for byte.`;
  } catch (error) {
    $("result").textContent = "✗ " + explain(error);
    $("send").disabled = false;
  }
};
