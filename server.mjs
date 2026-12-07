// Local or self-hosted: one long-running process. On Vercel, api/index.mjs serves the same app instead.
import { createServer } from "node:http";
import { handle, sweep, CAFE, chip } from "./app.mjs";
import { anchorAddress, ANCHOR_ON } from "./anchor.mjs";

const port = Number(process.env.PORT || 4173);
const host = process.env.HOST || "127.0.0.1";

setInterval(() => sweep().catch(() => {}), 5 * 60e3).unref();
sweep().catch(() => {});

createServer(handle).listen(port, host, async () => {
  console.log(`TapeQR Stamps for ${CAFE} on http://${host}:${port} (goal ${process.env.GOAL || 5}, chip ${chip.gates} gates)`);
  console.log(`Anchor wallet ${await anchorAddress()}${ANCHOR_ON ? "" : " (anchoring off)"}`);
});
