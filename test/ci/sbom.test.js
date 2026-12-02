import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { buildSbom, validateSbom } from "../../scripts/sbom.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const lock = JSON.parse(readFileSync(join(REPO, "package-lock.json"), "utf8"));

test("SBOM: deterministic, complete, and current", () => {
  const sbom = buildSbom();
  assert.ok(sbom.components.length > 50, `only ${sbom.components.length} components`);
  assert.match(sbom.serialNumber, /^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  assert.deepEqual(buildSbom(), sbom);
  const sorted = sbom.components.map((c) => `${c.name}@${c.version}`);
  assert.deepEqual(sorted, [...sorted].sort());
  for (const name of ["@coreguard/sdk", "@coreguard/delivery", "@coreguard/agent-commerce"]) {
    assert.ok(sbom.components.some((c) => c.name === name), `missing workspace ${name}`);
  }
  assert.deepEqual(validateSbom(sbom, lock).errors, []);
  const out = execFileSync(process.execPath, ["scripts/sbom.mjs", "--check"], { cwd: REPO, encoding: "utf8" });
  assert.match(out, /SBOM: OK/);
});

test("SBOM: negative controls — a missing component or wrong format bites", () => {
  const sbom = buildSbom();
  const missing = { ...sbom, components: sbom.components.slice(1) };
  assert.ok(validateSbom(missing, lock).errors.some((e) => /missing component/.test(e)));
  assert.ok(validateSbom({ ...sbom, bomFormat: "SPDX" }, lock).errors.some((e) => /bomFormat/.test(e)));
  assert.ok(validateSbom({ ...sbom, serialNumber: "not-a-uuid" }, lock).errors.some((e) => /serialNumber/.test(e)));
});
