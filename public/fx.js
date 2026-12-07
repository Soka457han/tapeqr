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
