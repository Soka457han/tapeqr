const circuit = document.querySelector("#circuit");
const stats = document.querySelector("#stats");
const tickets = document.querySelector("#tickets");

function money(cents) {
  return "$" + (cents / 100).toFixed(2);
}

function fee(cents) {
  return Math.round(cents * 0.01);
}

async function load() {
  const check = await fetch("/api/check");
  const proof = await check.json();
  if (check.ok && proof.ok) {
    circuit.className = "circuit";
    circuit.textContent = "X Layer is answering. 1,200 + 345 = " + proof.sum + ". Processor 39, circuit 13.";
  } else {
    circuit.className = "circuit bad";
    circuit.textContent = "X Layer did not answer. Do not trust a new ticket.";
  }
  const orders = await (await fetch("/api/orders")).json();
  const open = orders.filter((row) => row.status === "open");
  const paid = orders.filter((row) => row.status === "paid");
  const openCents = open.reduce((sum, row) => sum + row.total, 0);
  const paidCents = paid.reduce((sum, row) => sum + row.total, 0);
  stats.innerHTML = [
    ["Open tickets", String(open.length)],
    ["Unpaid", money(openCents)],
    ["Marked paid", money(paidCents)],
    ["Seat fee, 1%, not collected", money(fee(paidCents))],
  ].map(([label, value]) => "<div class=\"stat\"><span>" + label + "</span><strong>" + value + "</strong></div>").join("");
  if (!orders.length) {
    tickets.innerHTML = "<p class=\"empty\">No tickets yet. A guest has to scan table 7 and ask the circuit.</p>";
    return;
  }
  const rows = orders.map((order) => {
    const items = order.lines.map((line) => line.qty + " " + line.name).join(", ");
    const action = order.status === "open"
      ? "<button type=\"button\" data-id=\"" + order.id + "\">Mark paid</button>"
      : "Paid";
    return "<tr><td>" + order.table + "</td><td>" + items + "</td><td>" + money(order.total) + "</td><td class=\"mono\">" + order.proof.outputHex + "</td><td>" + action + "</td></tr>";
  }).join("");
  tickets.innerHTML = "<table><thead><tr><th>Table</th><th>Items</th><th>Circuit total</th><th>Output</th><th></th></tr></thead><tbody>" + rows + "</tbody></table>";
}

tickets.addEventListener("click", async (event) => {
  const button = event.target.closest("button");
  if (!button) return;
  button.disabled = true;
  await fetch("/api/orders/" + button.dataset.id + "/paid", { method: "POST" });
  await load();
});

await load();
setInterval(load, 4000);
