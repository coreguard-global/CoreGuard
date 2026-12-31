// Cross-process worker for local resilience tests. It opens the encrypted
// local keystore, verifies an authorization receipt, records a replay claim
// and signs an execution receipt in a separate OS process. Synthetic/local
// reference only.
import fs from "node:fs";

import { createJsonlAuditSink } from "./audit-log.mjs";
import { LocalKeyProvider } from "./local-provider.mjs";
import { createRegionNode } from "./resilience.mjs";

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i];
    if (!key.startsWith("--") || i + 1 >= argv.length) throw new Error("invalid arguments");
    out[key.slice(2)] = argv[i + 1];
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const outPath = args.out;
  if (!outPath) throw new Error("--out required");
  let result;
  let provider = null;
  try {
    const masterKey = Buffer.from(fs.readFileSync(args["master-key-file"], "utf8").trim(), "base64");
    const shards = String(args.shards || "").split(",").filter(Boolean);
    if (shards.length === 0) throw new Error("--shards required");
    const audit = args.audit ? createJsonlAuditSink(args.audit) : null;
    provider = new LocalKeyProvider({ providerId: args["provider-id"] || "local-reference-kms", storePath: args.store, masterKey, audit });
    const region = createRegionNode({
      name: args.region || "region-worker",
      provider,
      replayShards: shards,
      replayAnchor: args.anchor || null,
      audit,
    });
    const authorizationReceipt = JSON.parse(fs.readFileSync(args.authorization, "utf8"));
    const request = JSON.parse(fs.readFileSync(args.request, "utf8"));
    result = await region.submit({ authorizationReceipt, request, now: Number(args.now || 1) });
  } catch (error) {
    result = { decision: "HOLD", code: error?.code ?? "WORKER_FAILED", stage: "worker", executionAllowed: false, error: error?.message ?? String(error) };
  } finally {
    if (provider) provider.dispose();
  }
  fs.writeFileSync(outPath, JSON.stringify(result, null, 2) + "\n", "utf8");
  process.exitCode = result.decision === "ALLOW" ? 0 : 3;
}

main();
