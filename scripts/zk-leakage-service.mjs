#!/usr/bin/env node
import { startZkLeakageService } from "../packages/zk-privacy/service/server.mjs";

const args = process.argv.slice(2);
const get = (name, def) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : def;
};
const port = Number(get("--port", 8790));
const host = String(get("--host", "127.0.0.1"));
const store = String(get("--store", ":memory:"));
const sentinels = String(get("--sentinels", "")).split(",").map(s => s.trim()).filter(Boolean);

const app = await startZkLeakageService({ port, host, storePath: store, sentinels });
process.stdout.write(`ZK-LEAKAGE-SERVICE: listening on ${app.origin} (zkClaim NONE, proofBackend NOT_BUILT)\n`);
process.stdout.write(`store=${store} sentinels=${sentinels.length}\n`);
