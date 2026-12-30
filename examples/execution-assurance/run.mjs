// Run the CoreGuard Execution Assurance offline suite:
//   1. verify the committed synthetic fixture with its external anchor pins;
//   2. prove the fixture rebuild is byte-deterministic;
//   3. run the adversarial suite (28 mutation/replay/expiry/identity cases).
// Exit 0 only when every part passes. No network, no key, no account.
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { verifyAssurance, digest, writePack } from "./assurance.mjs";
import { buildFixtureBytes } from "./build.mjs";
import { runAdversarial } from "./adversarial.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const PACK = join(HERE, "pack");
const ANCHOR = join(HERE, "anchor", "trust-anchor.json");
const expectations = JSON.parse(readFileSync(join(HERE, "expectations.json"), "utf8"));
let failed = 0;

// 1. Committed fixture, pins read from the reviewer sheet (never from the pack).
const fixture = verifyAssurance(PACK, {
  anchorPath: ANCHOR,
  anchorPin: expectations.trust_anchor_pin,
  manifestPin: expectations.manifest_pin,
  now: expectations.evaluation_time,
});
const fixtureOk = fixture.exitCode === expectations.expected_exit_code && fixture.outcome === expectations.expected_outcome;
if (!fixtureOk) failed += 1;
console.log(`${fixtureOk ? "OK  " : "FAIL"} committed fixture: ${fixture.outcome} (exit ${fixture.exitCode}, ${fixture.checks.length} checks)`);

// 2. Deterministic rebuild from the fixed synthetic seeds and times.
const rebuilt = buildFixtureBytes();
const packNames = readdirSync(PACK).sort();
const rebuiltNames = Object.keys(rebuilt.packFiles).sort();
let rebuildMatches = JSON.stringify(packNames) === JSON.stringify(rebuiltNames);
let firstDiff = "";
for (const name of packNames) {
  if (!rebuilt.packFiles[name] || !readFileSync(join(PACK, name)).equals(Buffer.from(rebuilt.packFiles[name]))) {
    rebuildMatches = false;
    if (!firstDiff) firstDiff = name;
  }
}
if (!readFileSync(ANCHOR).equals(rebuilt.anchorBytes)) {
  rebuildMatches = false;
  if (!firstDiff) firstDiff = "trust-anchor.json";
}
if (!rebuildMatches) failed += 1;
console.log(`${rebuildMatches ? "OK  " : "FAIL"} deterministic rebuild matches committed bytes (${rebuiltNames.length} pack files + anchor)${firstDiff ? `: differs at ${firstDiff}` : ""}`);

const tmp = mkdtempSync(join(tmpdir(), "cg-assurance-run-"));
let rebuiltOk = false;
try {
  writePack(tmp, rebuilt.packFiles);
  const tmpAnchor = join(tmp, "..", `anchor-${process.pid}.json`);
  writeFileSync(tmpAnchor, rebuilt.anchorBytes);
  const check = verifyAssurance(tmp, {
    anchorPath: tmpAnchor,
    anchorPin: digest(rebuilt.anchorBytes),
    manifestPin: rebuilt.pins.manifestPin,
    now: expectations.evaluation_time,
  });
  rebuiltOk = check.exitCode === 0;
  rmSync(tmpAnchor, { force: true });
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
if (!rebuiltOk) failed += 1;
console.log(`${rebuiltOk ? "OK  " : "FAIL"} rebuilt bundle verifies with fresh pins (EXECUTION ASSURANCE VERIFIED)`);

// 3. Adversarial suite.
console.log("");
const adversarial = runAdversarial();
if (adversarial.passed !== adversarial.total) failed += 1;
console.log("");
console.log(`EXECUTION-ASSURANCE: ${failed === 0 ? "OK" : "FAIL"} (fixture verified, deterministic rebuild, ${adversarial.passed}/${adversarial.total} adversarial cases)`);
console.log("Boundary: synthetic fixtures and keys only. VERIFIED does not prove work was correct, policy was fair, identity beyond key possession, or that money moved.");
process.exit(failed === 0 ? 0 : 1);
