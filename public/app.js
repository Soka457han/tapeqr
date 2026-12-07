let MENU = [];

const qty = {};
const live = document.querySelector("#live");
const menu = document.querySelector("#menu");
const ask = document.querySelector("#ask");
const result = document.querySelector("#result");
const pay = document.querySelector("#pay");
const status = document.querySelector("#status");
const sheet = document.querySelector("#sheet");
const sheetTitle = document.querySelector("#sheet-title");
const sheetBody = document.querySelector("#sheet-body");

let ticket = 0;
const table = new URLSearchParams(location.search).get("table") || "7";
document.querySelector("#table-label").textContent = "Table " + table;
document.querySelector("#qr").src = "/qr.svg?table=" + encodeURIComponent(table);

function money(cents) {
  return "$" + (cents / 100).toFixed(2);
}

function render() {
  menu.innerHTML = "";
  for (const item of MENU) {
    const li = document.createElement("li");
    li.className = "item";
    li.innerHTML =
      "<div><strong>" + item.name + "</strong><span>" + money(item.cents) + "</span></div>" +
      "<div class=\"qty\"><button type=\"button\" data-dir=\"-1\" data-id=\"" + item.id + "\">−</button>" +
      "<span>" + qty[item.id] + "</span>" +
      "<button type=\"button\" data-dir=\"1\" data-id=\"" + item.id + "\">+</button></div>";
    menu.appendChild(li);
  }
}

function amounts() {
  const list = [];
  for (const item of MENU) {
    for (let i = 0; i < qty[item.id]; i += 1) list.push(item.cents);
  }
  return list;
}

function localSum(list) {
  return list.reduce((sum, n) => sum + n, 0);
}

function closeBill() {
  ticket += 1;
  result.hidden = true;
  pay.hidden = true;
  status.textContent = "";
  status.className = "status";
  if (!ask.disabled || live.classList.contains("ok")) ask.disabled = false;
}

menu.addEventListener("click", (event) => {
  const button = event.target.closest("button");
  if (!button) return;
  const id = button.dataset.id;
  const next = qty[id] + Number(button.dataset.dir);
  qty[id] = Math.max(0, Math.min(9, next));
  closeBill();
  render();
});

ask.addEventListener("click", async () => {
  const list = amounts();
  status.className = "status";
  if (!list.length) {
    status.textContent = "Add something to the bill first.";
    return;
  }
  const mine = ++ticket;
  ask.disabled = true;
  status.textContent = "Reading the price…";
  try {
    const res = await fetch("/api/orders", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        table,
        items: MENU.filter((item) => qty[item.id] > 0).map((item) => ({ id: item.id, qty: qty[item.id] })),
      }),
    });
    const payload = await res.json();
    if (mine !== ticket) return;
    if (!res.ok) throw new Error(payload.error || "The circuit did not answer");
    const body = payload.proof;
    if (body.processor !== "0xca6fa40e0b548aba9132f3f5050ee4c4c5eb7340" || body.circuitId !== 13) {
      throw new Error("This answer did not come from the adder. Pay stays closed.");
    }
    const expected = localSum(list);
    const added = body.steps.reduce((sum, step) => sum + step.b, 0);
    if (body.total !== expected || added !== expected) {
      throw new Error("The page and the circuit disagree. Pay stays closed.");
    }
    const last = body.steps[body.steps.length - 1];
    result.hidden = false;
    result.innerHTML =
      "<b>" + money(body.total) + "</b>" +
      "<details><summary>Show the proof</summary>" +
      "Circuit total " + body.total + " cents<br>" +
      "Last add in " + last.inputHex + "<br>" +
      "Last add out " + last.outputHex + "<br>" +
      "X Layer " + body.chainId + " · processor " + body.processorIndex + "<br>" +
      body.processor + " · circuit #" + body.circuitId + "<br>" +
      "Both nodes agreed. Public adder. A merchant’s own price circuit is the next tape-out." +
      "</details>";
    pay.hidden = false;
    status.textContent = "Ticket " + payload.order.id + " is on the operator desk.";
  } catch (error) {
    if (mine !== ticket) return;
    result.hidden = true;
    pay.hidden = true;
    status.className = "status bad";
    status.textContent = error.message;
  } finally {
    if (mine === ticket) ask.disabled = false;
  }
});

function openSheet(title, body) {
  sheetTitle.textContent = title;
  sheetBody.textContent = body;
  sheet.showModal();
}

document.querySelector("#paypal").addEventListener("click", () => {
  const total = result.querySelector("b").textContent;
  openSheet(
    "PayPal · prototype",
    "No charge. The bill is " + total + ". This button does not open a checkout and does not ask for a card.",
  );
});

document.querySelector("#bem").addEventListener("click", () => {
  const cents = result.textContent.match(/Circuit total (\d+)/);
  openSheet(
    "BEM · prototype",
    "No wallet and no seed phrase. The integer on the bill is " + (cents ? cents[1] : "") + " cents. A live merchant settles that integer in BEM.",
  );
});

MENU = await (await fetch("/api/menu")).json();
for (const item of MENU) qty[item.id] = item.id === "tea" ? 1 : 0;
const check = await fetch("/api/check");
const proof = await check.json();
if (check.ok && proof.ok) {
  live.className = "live ok";
  live.textContent = "Live on X Layer: 1,200 + 345 = " + proof.sum;
  ask.disabled = false;
} else {
  live.className = "live bad";
  live.textContent = "The adder did not answer. The bill stays closed.";
}

render();
