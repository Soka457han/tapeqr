// Cursor spotlight on cards (ported from MUSD Compass CardGlow). Fine pointers only; CSS paints the glow.
if (matchMedia("(hover: hover) and (pointer: fine)").matches) {
  document.addEventListener("pointermove", (e) => {
    const card = e.target.closest?.(".tile, .panel");
    if (!card) return;
    const r = card.getBoundingClientRect();
    card.style.setProperty("--gx", e.clientX - r.left + "px");
    card.style.setProperty("--gy", e.clientY - r.top + "px");
  });
}

// Practice cafe banner on every page while the practice cookie is set.
(() => {
  const show = () => {
    if (!/(?:^|;\s*)demo=1(?:;|$)/.test(document.cookie) || document.querySelector(".practice")) return;
    const bar = document.createElement("div");
    bar.className = "practice";
    bar.setAttribute("role", "status");
    const text = document.createElement("span");
    text.textContent = "Practice cafe: stamps here are practice data and never touch the real log.";
    const leave = document.createElement("button");
    leave.textContent = "Leave practice";
    leave.onclick = async () => { await fetch("/api/demo/leave", { method: "POST" }); location.href = "/desk"; };
    bar.append(text, leave);
    document.querySelector(".top")?.after(bar);
  };
  show();
  window.addEventListener("tapeqr-demo", show);
})();
