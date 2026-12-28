import { AtomicEvidenceLog } from "../../packages/execution-trust/atomic-log.mjs";

const [logPath, workerId, perWorkerRaw, mode = "unique"] = process.argv.slice(2);
const perWorker = Number(perWorkerRaw);
const log = new AtomicEvidenceLog(logPath);
const statuses = [];

async function main() {
  if (mode === "duplicate") {
    const record = { idempotencyKey: "shared-key-001", value: "same-payload" };
    for (let i = 0; i < perWorker; i++) {
      const result = await log.append(record);
      statuses.push(result.status);
    }
  } else {
    for (let i = 0; i < perWorker; i++) {
      const record = { idempotencyKey: `worker-${workerId}-record-${i}`, workerId, index: i };
      const result = await log.append(record);
      statuses.push(result.status);
    }
  }
  process.stdout.write(`${JSON.stringify({ workerId, statuses })}\n`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack || error.message : String(error));
  process.exitCode = 1;
});
