fetch("/api/config").then((r) => r.json()).then((c) => {
  document.getElementById("cafe").textContent = c.cafe;
  document.getElementById("offer").textContent = `Every ${c.goal} visits: ${c.reward}.`;
});
