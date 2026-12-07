// Manage desk PINs. node staff.mjs list | add <name> <owner|staff> <6-digit pin> | remove <name>
// Works on whichever storage the environment points at: data/kv.json locally, or Upstash when
// KV_REST_API_URL and KV_REST_API_TOKEN are set (vercel env pull, then node --env-file=.env.local staff.mjs).
import { randomBytes, scryptSync } from "node:crypto";
import { kv } from "./kv.mjs";

const people = JSON.parse((await kv.get("staff")) || "[]");
const [cmd, name, role, pin] = process.argv.slice(2);
const save = (list) => kv.set("staff", JSON.stringify(list));

if (cmd === "add") {
  if (!name || !["owner", "staff"].includes(role) || !/^\d{6}$/.test(pin || "")) throw new Error("usage: add <name> <owner|staff> <6-digit pin>");
  const salt = randomBytes(16).toString("hex");
  const rest = people.filter((p) => p.name !== name);
  // PINs must be unique: sign-in finds the person by PIN alone, so a shared PIN would credit the wrong person.
  if (rest.some((p) => scryptSync(pin, p.salt, 32).toString("hex") === p.pinHash)) throw new Error("someone else already has that PIN; pick another");
  rest.push({ name, role, salt, pinHash: scryptSync(pin, salt, 32).toString("hex") });
  await save(rest);
  console.log("saved", name, role, "- takes effect at once");
} else if (cmd === "remove") {
  const rest = people.filter((p) => p.name !== name);
  if (!rest.some((p) => p.role === "owner")) throw new Error("keep at least one owner");
  await save(rest);
  console.log("removed", name, "- their desk sessions end at once");
} else {
  for (const p of people) console.log(p.role.padEnd(6), p.name);
}
