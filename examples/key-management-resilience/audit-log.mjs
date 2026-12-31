// Append-only JSONL audit sink for the local reference. The caller owns the
// path and its access controls. This is local evidence, not a tamper-evident
// production audit service.
import fs from "node:fs";
import path from "node:path";

export function createJsonlAuditSink(filePath) {
  if (typeof filePath !== "string" || filePath.length === 0) throw new TypeError("audit filePath required");
  return (event) => {
    const dir = path.dirname(filePath);
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(filePath, JSON.stringify(event) + "\n", { encoding: "utf8", mode: 0o600 });
  };
}

export function readAuditLog(filePath) {
  if (!fs.existsSync(filePath)) return [];
  return fs.readFileSync(filePath, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
}
