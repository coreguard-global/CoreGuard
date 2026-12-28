import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { createControlPlane } from "../../packages/agent-commerce/control-plane.mjs";

function runWorker(modulePath, storePath, worker, n) {
  const code = `
import { createControlPlane } from ${JSON.stringify(modulePath)};
const storePath = ${JSON.stringify(storePath)};
const worker = ${JSON.stringify(worker)};
const n = ${n};
for (let i = 0; i < n; i++) {
  const cp = createControlPlane({ storePath, lockTimeoutMs: 10000, staleLockMs: 60000, create: false });
  cp.upsertAgent({ id: worker + '-' + i, name: 'Agent ' + worker + '-' + i, status: 'active' });
}
process.stdout.write('ok');
`;
  return new Promise((resolve) => {
    const p = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = "";
    p.stdout.on("data", (d) => out += String(d));
    p.stderr.on("data", (d) => err += String(d));
    p.on("close", (status) => resolve({ status, out, err }));
  });
}

test("P0 adversarial: concurrent multi-process control-plane mutations do not lose updates or corrupt store", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cgcp-mp-"));
  try {
    const storePath = join(dir, "cp.json");
    const cp = createControlPlane({ storePath, create: true, lockTimeoutMs: 5000, staleLockMs: 60000 });
    cp.upsertAgent({ id: "seed", name: "Seed", status: "active" }); // persist initial store
    const modulePath = new URL("../../packages/agent-commerce/control-plane.mjs", import.meta.url).href;

    const workers = 4;
    const n = 20;
    const results = await Promise.all(Array.from({ length: workers }, (_, w) => runWorker(modulePath, storePath, `w${w}`, n)));
    for (const [i, p] of results.entries()) {
      assert.equal(p.status, 0, `worker ${i} failed
stdout=${p.out}
stderr=${p.err}`);
      assert.match(p.out, /ok/);
    }

    const raw = JSON.parse(readFileSync(storePath, "utf8"));
    const ids = Object.keys(raw.agents || {}).filter((id) => id !== "seed");
    assert.equal(ids.length, workers * n, `expected ${workers*n} agents got ${ids.length}`);
    for (let w = 0; w < workers; w++) {
      for (let i = 0; i < n; i++) {
        assert.ok(raw.agents[`w${w}-${i}`], `missing agent w${w}-${i}`);
      }
    }
    assert.equal(raw.schema, "coreguard.control-plane/1");
    assert.ok(Array.isArray(raw.audit));
    assert.ok(raw.audit.length >= workers * n);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
