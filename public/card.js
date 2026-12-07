const $ = (id) => document.getElementById(id);
const KEY = "tapeqr-card";
let code = localStorage.getItem(KEY);

async function api(path, opts) {
  const res = await fetch(path, opts);
  const body = await res.json();
  if (!res.ok) throw new Error(body.error || "something went wrong");
  return body;
}

function show(view, offline) {
  $("start").classList.add("hidden");
  $("card").classList.remove("hidden");
  $("cafe").textContent = view.cafe;
  const left = view.goal - view.count;
  $("left").textContent = view.unlocked ? "You earned it." : `${left} more for ${view.reward}`;
  $("ready").classList.toggle("hidden", !view.unlocked);
  $("ready").textContent = `🎉 ${view.reward[0].toUpperCase() + view.reward.slice(1)} is ready. Show this screen to staff.`;
  $("dots").replaceChildren(...Array.from({ length: view.goal }, (_, i) => {
    const d = document.createElement("span");
    d.className = "dot" + (i < view.count ? " on" : "");
    d.textContent = i < view.count ? "☕" : "";
    return d;
  }));
  $("code").textContent = view.code;
  $("qr").src = `/api/cards/${encodeURIComponent(view.code)}/qr.svg`;
  $("card-msg").textContent = offline ? "Offline: showing your last saved stamps." : "";
}

async function refresh() {
  try {
    const view = await api("/api/cards/" + encodeURIComponent(code));
    localStorage.setItem(KEY + "-view", JSON.stringify(view));
    show(view);
  } catch (error) {
    const cached = localStorage.getItem(KEY + "-view");
    if (cached && !/no card/.test(error.message)) show(JSON.parse(cached), true);
    else { localStorage.removeItem(KEY); code = null; boot(); }
  }
}

function boot() {
  if (code) return refresh();
  $("card").classList.add("hidden");
  $("start").classList.remove("hidden");
  api("/api/config").then((c) => {
    $("cafe").textContent = c.cafe;
    $("pitch").textContent = `Every ${c.goal} visits: ${c.reward}.`;
  }).catch(() => {});
}

$("new").onclick = async () => {
  $("new").disabled = true;
  try {
    const view = await api("/api/cards", { method: "POST" });
    code = view.code;
    localStorage.setItem(KEY, code);
    show(view);
  } catch (error) {
    $("start-msg").textContent = error.message;
  }
  $("new").disabled = false;
};

$("restore").onclick = async () => {
  try {
    const view = await api("/api/cards/" + encodeURIComponent($("restore-code").value.trim()));
    code = view.code;
    localStorage.setItem(KEY, code);
    show(view);
  } catch (error) {
    $("start-msg").textContent = error.message;
    $("start-msg").className = "msg bad";
  }
};

$("forget").onclick = () => {
  if (!confirm("Write down your code first: " + code)) return;
  localStorage.removeItem(KEY);
  localStorage.removeItem(KEY + "-view");
  code = null;
  boot();
};

boot();
// The stamp shows up while the guest is still at the till.
setInterval(() => { if (code && !document.hidden) refresh(); }, 5000);
