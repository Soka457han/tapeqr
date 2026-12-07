const $ = (id) => document.getElementById(id);
let current = null; // card code on the counter
let me = null;

async function api(path, body) {
  const res = await fetch(path, body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "something went wrong");
  return data;
}
const say = (id, text, kind = "") => { $(id).textContent = text; $(id).className = "msg " + kind; };
const cell = (text) => { const td = document.createElement("td"); td.textContent = text; return td; };
const row = (...cells) => { const tr = document.createElement("tr"); tr.append(...cells.map(cell)); return tr; };
const fill = (el, ...nodes) => { el.textContent = ""; el.append(...nodes); }; // older tablets lack replaceChildren
const time = (iso) => new Date(iso).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" });

function signedIn(who) {
  me = who;
  $("login").classList.toggle("hidden", !!who);
  $("till").classList.toggle("hidden", !who);
  $("owner").classList.toggle("hidden", who?.role !== "owner");
  $("who").textContent = who ? who.name + (who.role === "owner" ? " · owner" : "") : "";
  if (who?.role === "owner") { loadReport(); loadStaff(); }
}

function showCard(view) {
  current = view.code;
  $("found").classList.remove("hidden");
  $("found-empty").classList.add("hidden");
  $("found-code").textContent = view.code;
  $("found-count").textContent = view.unlocked ? `${view.count} of ${view.goal}: reward ready (${view.reward})` : `${view.count} of ${view.goal} stamps`;
  $("stamp").disabled = view.unlocked;
  $("redeem").disabled = !view.unlocked;
}

async function find(code) {
  try {
    showCard(await api("/api/cards/" + encodeURIComponent(code.replace(/^TQR:/, "").trim())));
    say("till-msg", "");
  } catch (error) {
    $("found").classList.add("hidden");
    say("till-msg", error.message, "bad");
  }
}

async function act(action) {
  $("stamp").disabled = $("redeem").disabled = true;
  $(action).classList.add("busy");
  try {
    const view = await api("/api/desk/" + action, { code: current });
    showCard(view);
    if (action === "stamp") $("stamp").disabled = true; // one stamp per visit; next guest re-enables it
    say("till-msg", (action === "stamp" ? "Stamped. " : "Reward given. ") + view.count + " of " + view.goal, "good");
    if (me.role === "owner") loadReport();
  } catch (error) {
    say("till-msg", error.message, "bad");
    find(current);
  }
  $(action).classList.remove("busy");
}

async function loadReport() {
  try {
    const r = await api("/api/desk/report");
    const stats = [["Cards", r.cards], ["Came back (2+ stamps)", r.returning], ["Active, last 30 days", r.activeLast30], ["Not back in 30 days", r.notBackIn30], ["Stamps today", r.stampsToday], ["Stamps, 7 days", r.stamps7d], ["Rewards, 7 days", r.rewards7d], ["Rewards, all time", r.rewardsAll]];
    fill($("stats"), ...stats.map(([label, n]) => {
      const d = document.createElement("div");
      d.className = "stat";
      const b = document.createElement("b");
      b.textContent = n;
      d.append(b, label);
      return d;
    }));
    fill($("by-staff"), ...Object.entries(r.byStaff7d).map(([name, n]) => row(name, n)));
    fill($("recent"), ...r.recent.map((e) => row(time(e.at), e.staff, e.action === "stamp" ? "stamp" : "reward", e.card, e.after)));
    $("checks").textContent = r.failedChecks
      ? `⚠ ${r.failedChecks} stamps did not match the public check. Contact support.`
      : r.pendingChecks ? `${r.pendingChecks} stamps are waiting for their public check (it retries by itself).` : "Every stamp has passed its public check.";
    $("recheck").classList.toggle("hidden", r.pendingChecks === 0);
    $("anchor").textContent = !r.anchor.on ? "Daily record lock is off." :
      `Record last locked: ${r.anchor.last ? time(r.anchor.last) : "not yet"}. ${r.anchor.waiting} new entries since. It locks itself daily; it needs a little OKB at ${r.anchor.address} to pay the fee.`;
  } catch (error) {
    say("owner-msg", error.message, "bad");
  }
}

$("signin").onclick = async () => {
  try {
    if (/(?:^|;\s*)demo=1(?:;|$)/.test(document.cookie)) await api("/api/demo/leave", {}); // a real PIN signs in to the real cafe
    document.querySelector(".practice")?.remove();
    signedIn(await api("/api/login", { pin: $("pin").value }));
    $("pin").value = "";
  } catch (error) {
    if (/isn't set up/.test(error.message)) return showSetup(false); // first visit: set up, don't sign in
    say("login-msg", error.message, "bad");
  }
};
$("pin").onkeydown = (e) => { if (e.key === "Enter") $("signin").click(); };
$("signout").onclick = async () => { await api("/api/logout", {}); signedIn(null); };
$("look").onclick = () => find($("code").value);
$("code").onkeydown = (e) => { if (e.key === "Enter") find($("code").value); };
$("stamp").onclick = () => act("stamp");
$("redeem").onclick = () => act("redeem");
$("recheck").onclick = async () => {
  const r = await api("/api/desk/recheck", {});
  say("owner-msg", `Checked ${r.rechecked} waiting stamps.`, "good");
  loadReport();
};

// Camera scan where the browser has a QR reader (Android Chrome, recent Safari); typing works everywhere.
$("scan").onclick = async () => {
  if (!("BarcodeDetector" in window)) return say("till-msg", "This browser can't scan. Type the code under the guest's QR.", "bad");
  const video = $("cam");
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
    video.srcObject = stream;
    video.classList.remove("hidden");
    await video.play();
    const detector = new BarcodeDetector({ formats: ["qr_code"] });
    const stop = () => { stream.getTracks().forEach((t) => t.stop()); video.classList.add("hidden"); };
    const started = Date.now();
    const tick = async () => {
      const hit = (await detector.detect(video).catch(() => [])).find((c) => c.rawValue.startsWith("TQR:"));
      if (hit) { stop(); return find(hit.rawValue); }
      if (Date.now() - started > 20000) { stop(); return say("till-msg", "No card seen. Try again or type the code.", "bad"); }
      requestAnimationFrame(tick);
    };
    tick();
  } catch {
    say("till-msg", "Camera not available. Type the code instead.", "bad");
  }
};

$("anchor-now").onclick = async () => {
  try {
    const r = await api("/api/desk/anchor", {});
    say("owner-msg", r.seq !== undefined ? "Locked. The record is now on X Layer." : r.waiting || r.nothing || r.error, r.seq !== undefined ? "good" : "bad");
  } catch (error) {
    say("owner-msg", error.message, "bad");
  }
  loadReport();
};
$("f-look").onclick = async () => {
  try {
    const found = await api(`/api/desk/find?name=${encodeURIComponent($("f-name").value)}&phone4=${encodeURIComponent($("f-phone").value)}`);
    if (!found.length) return say("till-msg", "No card with that name and phone digits.", "bad");
    showCard(found[0]);
    say("till-msg", found.length > 1 ? `${found.length} cards match; showing the first (${found[0].name}).` : "Found " + found[0].name + "'s card.", "good");
  } catch (error) {
    say("till-msg", error.message, "bad");
  }
};

// First run (no staff yet) shows owner setup instead of the PIN box; "Forgot the owner PIN?" shows it as recovery.
function showSetup(recovery) {
  $("login").classList.add("hidden");
  $("setup").classList.remove("hidden");
  $("su-back").classList.toggle("hidden", !recovery);
  if (recovery) {
    $("setup-eyebrow").textContent = "Owner PIN reset";
    fill($("setup-title"), "Set a new owner ", Object.assign(document.createElement("span"), { className: "hl", textContent: "PIN" }));
    $("setup-lead").textContent = "Forgot your PIN? Use your setup link or code to choose a new one. Type your name as it is on the staff list to replace the old PIN.";
  }
}
$("forgot").onclick = () => showSetup(true);
$("su-demo").onclick = () => { $("setup").classList.add("hidden"); $("demo").click(); };
// A setup link carries the code after "#", which the browser never sends to a server; fill it in, then drop it from the address bar.
const linkCode = /(?:^|&)setup=([^&]+)/.exec(location.hash.slice(1))?.[1];
if (linkCode) {
  $("su-code").value = decodeURIComponent(linkCode);
  history.replaceState(null, "", location.pathname);
  $("su-code-note").textContent = "Filled in from your setup link.";
}
$("su-back").onclick = () => { $("setup").classList.add("hidden"); $("login").classList.remove("hidden"); };
$("su-go").onclick = async () => {
  if ($("su-pin").value !== $("su-pin2").value) return say("setup-msg", "The two PINs don't match.", "bad");
  try {
    const who = await api("/api/setup", { code: $("su-code").value.trim(), name: $("su-name").value, pin: $("su-pin").value });
    for (const id of ["su-code", "su-pin", "su-pin2"]) $(id).value = "";
    $("setup").classList.add("hidden");
    signedIn(who);
    say("staff-msg", "You're the owner. Add your staff below, each with their own PIN.", "good");
  } catch (error) {
    say("setup-msg", error.message, "bad");
  }
};

api("/api/me").then(async (who) => {
  signedIn(who);
  if (!who) {
    const s = await api("/api/setup").catch(() => null);
    if (s?.needed && s.available) showSetup(false);
    else if (linkCode && s?.available) showSetup(true);
    if (!s?.available) $("forgot").classList.add("hidden");
  }
}).catch(() => signedIn(null));

// Practice cafe: signs in as its owner without a PIN and puts a sample guest card on the counter.
$("demo").onclick = async () => {
  $("demo").classList.add("busy");
  try {
    const r = await api("/api/demo", {});
    signedIn(r);
    $("code").value = r.sample;
    await find(r.sample);
    say("till-msg", "Practice cafe: tap Give stamp to try it. Wait 2 minutes between stamps on one card, or start your own card on the home page.", "good");
    window.dispatchEvent(new Event("tapeqr-demo"));
  } catch (error) {
    say("login-msg", error.message, "bad");
  }
  $("demo").classList.remove("busy");
};

// Owner: staff list
function showStaff(list) {
  fill($("staff-list"), ...list.map((p) => {
    const tr = row(p.name, p.role === "owner" ? "Owner" : "Staff");
    const td = document.createElement("td");
    if (p.name !== me?.name) {
      const b = document.createElement("button");
      b.className = "link";
      b.textContent = "Remove";
      b.onclick = async () => {
        if (b.dataset.sure !== "1") { b.dataset.sure = "1"; b.textContent = "Tap again to remove " + p.name; return; }
        try {
          showStaff(await api("/api/desk/staff/remove", { name: p.name }));
          say("staff-msg", p.name + " removed and signed out.", "good");
        } catch (error) {
          say("staff-msg", error.message, "bad");
        }
      };
      td.append(b);
    } else td.textContent = "you";
    tr.append(td);
    return tr;
  }));
}
async function loadStaff() {
  try { showStaff(await api("/api/desk/staff")); } catch (error) { say("staff-msg", error.message, "bad"); }
}
$("s-add").onclick = async () => {
  const name = $("s-name").value.trim();
  try {
    showStaff(await api("/api/desk/staff", { name, role: $("s-role").value, pin: $("s-pin").value }));
    $("s-name").value = $("s-pin").value = "";
    say("staff-msg", "Saved. " + name + " can sign in with that PIN now.", "good");
  } catch (error) {
    say("staff-msg", error.message, "bad");
  }
};
