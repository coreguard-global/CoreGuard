import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import {
  acquireFileLock,
  AtomicEvidenceLog,
  verifyEvidenceChain,
} from "../../packages/execution-trust/index.mjs";

function withDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), "cg-et-lock-"));
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => rmSync(dir, { recursive: true, force: true }));
}

function runWorker(logPath, workerId, perWorker, mode = "unique") {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [
      "test/execution-trust/append-worker.mjs",
      logPath,
      String(workerId),
      String(perWorker),
      mode,
    ], { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk.toString("utf8"); });
    child.stderr.on("data", (chunk) => { stderr += chunk.toString("utf8"); });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code !== 0) return reject(new Error(`worker ${workerId} exited ${code}: ${stderr}`));
      try {
        resolve(JSON.parse(stdout.trim()));
      } catch (error) {
        reject(new Error(`worker ${workerId} output invalid: ${stdout} (${error.message})`));
      }
    });
  });
}

test("same-inode flock: waiting process locks the same inode and never steals the lock", async () => {
  if (process.platform === "win32") return;
  await withDir(async (dir) => {
    const lockPath = join(dir, "atomic.lock");
    const first = await acquireFileLock(lockPath, { timeoutMs: 5000 });
    assert.equal(first.kind, "flock");
    const inode = statSync(lockPath).ino;

    let secondAcquired = false;
    const pending = acquireFileLock(lockPath, { timeoutMs: 5000 }).then((lock) => {
      secondAcquired = true;
      return lock;
    });
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.equal(secondAcquired, false, "second lock acquired while first still held");
    assert.equal(statSync(lockPath).ino, inode, "lock inode changed while contended");

    await first.release();
    const second = await pending;
    assert.equal(secondAcquired, true);
    assert.equal(second.kind, "flock");
    assert.equal(statSync(lockPath).ino, inode, "lock inode changed after handoff");
    await second.release();
    assert.equal(statSync(lockPath).ino, inode);
  });
});

test("same-inode flock: synchronous waiter blocks on the same inode and never steals the lock", async () => {
  if (process.platform === "win32") return;
  await withDir(async (dir) => {
    const lockPath = join(dir, "atomic-sync.lock");
    const lockModuleUrl = new URL("../../packages/execution-trust/lock.mjs", import.meta.url).href;
    const first = await acquireFileLock(lockPath, { timeoutMs: 5000 });
    const inode = statSync(lockPath).ino;
    const child = spawn(process.execPath, [
      "--input-type=module",
      "-e",
      `import { withFileLockSync } from ${JSON.stringify(lockModuleUrl)}; withFileLockSync(${JSON.stringify(lockPath)}, () => process.stdout.write("ACQUIRED\\n"), { timeoutMs: 5000 });`,
    ], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => { out += chunk.toString("utf8"); });
    child.stderr.on("data", (chunk) => { err += chunk.toString("utf8"); });
    const exited = new Promise((resolve, reject) => {
      child.on("error", reject);
      child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(err || `sync lock child exited ${code}`))));
    });
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(out.includes("ACQUIRED"), false, "sync waiter acquired while async owner held the lock");
    assert.equal(statSync(lockPath).ino, inode, "lock inode changed while contended");
    await first.release();
    await exited;
    assert.equal(out.includes("ACQUIRED"), true);
    assert.equal(statSync(lockPath).ino, inode, "lock inode changed after handoff");
  });
});

test("multi-process writers append without lost updates or sequence gaps", async () => {
  await withDir(async (dir) => {
    const logPath = join(dir, "shared-log.json");
    const workers = 6;
    const perWorker = 12;
    const results = await Promise.all(
      Array.from({ length: workers }, (_, i) => runWorker(logPath, `w${i}`, perWorker, "unique"))
    );
    for (const result of results) {
      assert.equal(result.statuses.length, perWorker);
      assert.ok(result.statuses.every((status) => status === "APPENDED"), `worker ${result.workerId}: ${result.statuses}`);
    }
    const log = new AtomicEvidenceLog(logPath);
    const state = await log.read();
    assert.equal(state.count, workers * perWorker);
    assert.equal(verifyEvidenceChain(state.records, { requireSignatures: false }).ok, true);
    for (let i = 0; i < state.records.length; i++) {
      assert.equal(state.records[i].seq, i);
    }
    const keys = new Set(state.records.map((entry) => entry.record.idempotencyKey));
    assert.equal(keys.size, workers * perWorker);
  });
});

test("multi-process same-key race writes exactly one record and all other attempts are ignored", async () => {
  await withDir(async (dir) => {
    const logPath = join(dir, "same-key-log.json");
    const workers = 5;
    const perWorker = 3;
    const results = await Promise.all(
      Array.from({ length: workers }, (_, i) => runWorker(logPath, `d${i}`, perWorker, "duplicate"))
    );
    const allStatuses = results.flatMap((result) => result.statuses);
    assert.equal(allStatuses.filter((status) => status === "APPENDED").length, 1);
    assert.equal(allStatuses.filter((status) => status === "DUPLICATE_IGNORED").length, workers * perWorker - 1);
    const log = new AtomicEvidenceLog(logPath);
    assert.equal((await log.read()).count, 1);
  });
});
