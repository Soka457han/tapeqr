export const MENU = [
  { id: "tea", name: "Mint tea", cents: 350 },
  { id: "bread", name: "Flatbread", cents: 800 },
  { id: "grill", name: "Night grill", cents: 2400 },
];

export function linesFromItems(items) {
  if (!Array.isArray(items) || items.length === 0 || items.length > 3) {
    throw new Error("send the items on the bill");
  }
  const lines = [];
  const amounts = [];
  for (const item of items) {
    const known = MENU.find((row) => row.id === item.id);
    const qty = item.qty;
    if (!known || !Number.isInteger(qty) || qty < 1 || qty > 9) {
      throw new Error("unknown item or quantity");
    }
    lines.push({ id: known.id, name: known.name, cents: known.cents, qty });
    for (let i = 0; i < qty; i += 1) amounts.push(known.cents);
  }
  return { lines, amounts };
}
