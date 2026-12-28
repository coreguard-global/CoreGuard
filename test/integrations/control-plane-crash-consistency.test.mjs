import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createControlPlane } from "../../packages/agent-commerce/control-plane.mjs";

test("P0 crash-consistency: truncated JSON store is detected (fail-closed) and does not silently become empty state", () => {
  const dir = mkdtempSync(join(tmpdir(), "cgcp-crash-"));
  try {
    const storePath = join(dir, "cp.json");
    const cp = createControlPlane({ storePath, create: true, lockTimeoutMs: 200, staleLockMs: 60000 });
    cp.upsertAgent({ id: "a1", name: "A1", status: "active" });
    // Simulate crash-corrupted/truncated store file
    writeFileSync(storePath, "{broken", "utf8");
    assert.throws(() => {
      const cp2 = createControlPlane({ storePath, create: false, lockTimeoutMs: 200, staleLockMs: 60000 });
      cp2.listAgents();
    }, (e) => e && (e.code === "STORE_CORRUPT" || e.code === "STORE_INVALID" || e instanceof SyntaxError || /JSON|corrupt|invalid|parse/i.test(String(e.message))));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("P0 crash-consistency: temp file left behind does not corrupt committed store", () => {
  const dir = mkdtempSync(join(tmpdir(), "cgcp-tmp-"));
  try {
    const storePath = join(dir, "cp.json");
    const cp = createControlPlane({ storePath, create: true, lockTimeoutMs: 200, staleLockMs: 60000 });
    cp.upsertAgent({ id: "a1", name: "A1", status: "active" });
    // simulate orphan temp file from interrupted write
    writeFileSync(storePath + ".tmp-12345", "{\"partial\":true}", "utf8");
    const cp2 = createControlPlane({ storePath, create: false, lockTimeoutMs: 200, staleLockMs: 60000 });
    const agents = cp2.listAgents();
    const list = Array.isArray(agents) ? agents : (agents.items || []);
    assert.equal(list.length, 1);
    assert.equal(list[0].id, "a1");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
