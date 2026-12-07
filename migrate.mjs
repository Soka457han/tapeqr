// One-time move from the old data/ files into kv storage (local kv.json, or Upstash when its env is set).
// Keys and staff always move, so the anchor wallet and signing key stay the same.
// Cards and the log move only with --with-log (a fresh production log can start empty).
// Never overwrites: every value is written with "nx", and the log only into an empty store.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { kv } from "./kv.mjs";

const dir = process.argv.find((a) => a.startsWith("--from="))?.slice(7) || join(import.meta.dirname, "data");
const read = (f) => (existsSync(join(dir, f)) ? readFileSync(join(dir, f), "utf8") : null);
const moved = [];
for (const [file, key] of [["signing-key.pem", "key:signing"], ["ref-key", "key:ref"], ["anchor-key", "key:anchor"]]) {
  const v = read(file);
  if (v && (await kv.set(key, v.trim() + (file.endsWith(".pem") ? "\n" : ""), { nx: true }))) moved.push(file);
}
const staffJson = read("staff.json");
if (staffJson && (await kv.set("staff", JSON.stringify(JSON.parse(staffJson)), { nx: true }))) moved.push("staff.json");

if (process.argv.includes("--with-log")) {
  if ((await kv.lrange("log")).length) throw new Error("storage already has a log; not mixing two logs");
  for (const [code, card] of Object.entries(JSON.parse(read("cards.json") || "{}"))) await kv.hset("cards", code, JSON.stringify(card));
  const lines = (read("log.jsonl") || "").split("\n").filter(Boolean);
  for (const line of lines) await kv.rpush("log", line);
  moved.push(`cards.json, ${lines.length} log lines`);
}
console.log(moved.length ? "moved: " + moved.join(", ") : "nothing to move (already there)");
