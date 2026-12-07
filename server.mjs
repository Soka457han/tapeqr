import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import QRCode from "qrcode";
import { knownVector, sumOnChain } from "./circuit.mjs";
import { MENU, linesFromItems } from "./menu.mjs";
import { addOrder, listOrders, markPaid } from "./orders.mjs";

const port = Number(process.env.PORT || 4173);
const root = join(import.meta.dirname, "public");
const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
};

function send(res, status, body, type = "application/json; charset=utf-8") {
  res.writeHead(status, { "content-type": type, "cache-control": "no-store" });
  res.end(body);
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/api/check") {
      send(res, 200, JSON.stringify(await knownVector()));
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/menu") {
      send(res, 200, JSON.stringify(MENU));
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/orders") {
      send(res, 200, JSON.stringify(await listOrders()));
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/orders") {
      const body = await readBody(req);
      const table = String(body.table || "").slice(0, 12);
      if (!table) throw new Error("table is required");
      const { lines, amounts } = linesFromItems(body.items);
      const proof = await sumOnChain(amounts);
      const order = await addOrder({
        id: Date.now().toString(36),
        table,
        lines,
        total: proof.total,
        proof: {
          inputHex: proof.steps.at(-1).inputHex,
          outputHex: proof.steps.at(-1).outputHex,
          processor: proof.processor,
          circuitId: proof.circuitId,
        },
        status: "open",
        createdAt: new Date().toISOString(),
      });
      send(res, 200, JSON.stringify({ order, proof }));
      return;
    }
    const paid = url.pathname.match(/^\/api\/orders\/([a-z0-9]+)\/paid$/);
    if (req.method === "POST" && paid) {
      send(res, 200, JSON.stringify(await markPaid(paid[1])));
      return;
    }
    if (url.pathname === "/admin") {
      const data = await readFile(join(root, "admin.html"));
      send(res, 200, data, types[".html"]);
      return;
    }
    if (req.method === "GET" && url.pathname === "/qr.svg") {
      const table = url.searchParams.get("table") || "7";
      const host = req.headers.host || "127.0.0.1:" + port;
      const target = "http://" + host + "/?table=" + encodeURIComponent(table);
      const svg = await QRCode.toString(target, { type: "svg", margin: 1, color: { dark: "#1a120b", light: "#f3e6d0" } });
      send(res, 200, svg, "image/svg+xml");
      return;
    }
    const rel = decodeURIComponent(url.pathname === "/" ? "index.html" : url.pathname.replace(/^\/+/, ""));
    if (rel.includes("..") || rel.includes("\\")) {
      send(res, 404, "not found", "text/plain");
      return;
    }
    const file = join(root, rel);
    const data = await readFile(file);
    send(res, 200, data, types[extname(file)] || "application/octet-stream");
  } catch (error) {
    send(res, 400, JSON.stringify({ error: error.message || "request failed" }));
  }
});

server.listen(port, "127.0.0.1", () => {
  console.log("TapeQR http://127.0.0.1:" + port);
});
