import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const file = join(import.meta.dirname, "data", "orders.json");

async function load() {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch {
    return [];
  }
}

async function save(orders) {
  await mkdir(join(import.meta.dirname, "data"), { recursive: true });
  await writeFile(file, JSON.stringify(orders, null, 2));
}

export async function listOrders() {
  const orders = await load();
  return orders.slice().reverse();
}

export async function addOrder(order) {
  const orders = await load();
  orders.push(order);
  await save(orders);
  return order;
}

export async function markPaid(id) {
  const orders = await load();
  const order = orders.find((row) => row.id === id);
  if (!order) throw new Error("no such ticket");
  if (order.status === "paid") return order;
  order.status = "paid";
  order.paidAt = new Date().toISOString();
  await save(orders);
  return order;
}
