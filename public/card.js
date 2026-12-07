const $ = (id) => document.getElementById(id);
const KEY = /(?:^|;\s*)demo=1(?:;|$)/.test(document.cookie) ? "tapeqr-practice-card" : "tapeqr-card"; // a practice card never replaces your real one
let code = localStorage.getItem(KEY);
let shown = null; // last view on screen, to spot a new stamp

async function api(path, opts) {
  const res = await fetch(path, opts);
  const body = await res.json();
  if (!res.ok) throw Object.assign(new Error(body.error || "something went wrong"), { status: res.status });
  return body;
}
const fill = (el, nodes) => { el.textContent = ""; el.append(...nodes); }; // replaceChildren is missing on older Android browsers

function show(view, offline) {
  if (!offline) localStorage.setItem(KEY + "-view", JSON.stringify(view));
  const fresh = shown && view.code === shown.code && view.count > shown.count;
  shown = view;
  $("start").classList.add("hidden");
  $("card").classList.remove("hidden");
  $("forget-sure").classList.add("hidden");
  $("cafe").textContent = view.cafe;
  $("card-cafe").textContent = view.cafe;
  const left = view.goal - view.count;
  $("left").textContent = view.unlocked ? "You earned it." : `${left} more for ${view.reward}`;
  $("ready").classList.toggle("hidden", !view.unlocked);
  $("ready").textContent = `🎉 ${view.reward[0].toUpperCase() + view.reward.slice(1)} is ready. Show this screen to staff.`;
  fill($("dots"), Array.from({ length: view.goal }, (_, i) => {
    const d = document.createElement("span");
    d.className = "dot" + (i < view.count ? " on" : "") + (fresh && i === view.count - 1 ? " new" : "");
    d.textContent = i < view.count ? "☕" : "";
    return d;
  }));
  $("bar").style.width = Math.min(100, (view.count / view.goal) * 100) + "%";
  $("code").textContent = view.code;
  $("forget-code").textContent = view.code;
  if (!offline) $("qr").src = `/api/cards/${encodeURIComponent(view.code)}/qr.svg`;
  // Offer to save the card once it holds something worth keeping.
  $("save").classList.toggle("hidden", view.count + (view.history?.length || 0) === 0 || !!view.saved);
  $("card-msg").textContent = offline ? "Offline: showing your last saved stamps. Staff can type the code above." : fresh ? "+1 stamp!" : "";
  $("card-msg").className = "msg" + (fresh ? " good" : "");
}

async function refresh() {
  try {
    show(await api("/api/cards/" + encodeURIComponent(code)));
  } catch (error) {
    // Only a "no such card" answer drops the code; bad wifi keeps it.
    if (error.status === 404) { localStorage.removeItem(KEY); code = null; return boot(); }
    const cached = localStorage.getItem(KEY + "-view");
    if (cached) show(JSON.parse(cached), true);
    else $("card-msg").textContent = "Can't reach the cafe right now. Your card code is safe on this phone.";
  }
}

function boot() {
  if (code) {
    $("start").classList.add("hidden");
    $("card").classList.remove("hidden");
    return refresh();
  }
  $("card").classList.add("hidden");
  $("start").classList.remove("hidden");
  api("/api/config").then((c) => {
    $("cafe").textContent = c.cafe;
    $("pitch").textContent = `Every ${c.goal} visits: ${c.reward}.`;
  }).catch(() => {});
}

function keep(view) {
  code = view.code;
  localStorage.setItem(KEY, code);
  show(view);
}

$("new").onclick = async () => {
  $("new").disabled = true;
  try {
    keep(await api("/api/cards", { method: "POST" }));
  } catch (error) {
    $("start-msg").textContent = error.message;
  }
  $("new").disabled = false;
};

$("restore").onclick = async () => {
  try {
    keep(await api("/api/cards/" + encodeURIComponent($("restore-code").value.trim())));
  } catch (error) {
    $("start-msg").textContent = error.message;
    $("start-msg").className = "msg bad";
  }
};

$("copy").onclick = async () => {
  try {
    await navigator.clipboard.writeText(code);
    $("card-msg").textContent = "Copied. Paste it in your notes.";
  } catch {
    $("card-msg").textContent = "Copy didn't work here. Write it down: " + code;
  }
};

$("p-save").onclick = async () => {
  try {
    const view = await api(`/api/cards/${encodeURIComponent(code)}/profile`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: $("p-name").value, phone4: $("p-phone").value }),
    });
    show(view);
    $("card-msg").textContent = "Saved. Staff can find your card by name and phone digits.";
    $("card-msg").className = "msg good";
  } catch (error) {
    $("card-msg").textContent = error.message;
    $("card-msg").className = "msg bad";
  }
};

$("forget").onclick = () => $("forget-sure").classList.remove("hidden");
$("forget-no").onclick = () => $("forget-sure").classList.add("hidden");
$("forget-yes").onclick = () => {
  localStorage.removeItem(KEY);
  localStorage.removeItem(KEY + "-view");
  code = null;
  shown = null;
  boot();
};

boot();
// The stamp shows up while the guest is still at the till.
setInterval(() => { if (code && !document.hidden) refresh(); }, 5000);
