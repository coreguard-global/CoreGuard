/**
 * Cross-version test runner (Node >= 18).
 *
 * `node --test` only expanded glob patterns itself from Node 21+; on Node 18/20
 * quoted globs in package.json fail. This collects test files explicitly so the
 * suite runs identically on every supported Node version and OS.
 */

import { readdirSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { spawnSync } from "child_process";

const suites = ["test/canonicalization", "test/tamper", "test/anchor", "test/p1", "test/p2", "test/evm", "test/provenance", "test/delivery", "test/pricing", "test/ci", "test/firewall", "test/firewall/attack-lab", "test/firewall/ws1", "test/sdk", "test/independent-verifier", "test/recovery", "test/execution-trust", "test/verifier-c", "test/eol", "test/encoding", "test/conformance/live", "test/integrations", "test/zk", "test/detectors"];
const files = [];

for (const dir of suites) {
  for (const entry of readdirSync(dir)) {
    if (entry.endsWith(".test.js") || entry.endsWith(".test.mjs")) files.push(join(dir, entry));
  }
}

if (files.length === 0) {
  console.error("No test files found");
  process.exit(1);
}

// Deterministic order so a shard is a stable subset across machines and runs.
files.sort();

const args = process.argv.slice(2);
const shardArg = args.includes("--shard") ? args[args.indexOf("--shard") + 1] : null;
const jsonArg = args.includes("--json") ? args[args.indexOf("--json") + 1] : null;
let selected = files.slice();
if (shardArg) {
  const m = /^(\d+)\/(\d+)$/.exec(shardArg);
  if (!m) {
    console.error(`RUN-TESTS: --shard expects k/n, got "${shardArg}"`);
    process.exit(2);
  }
  const k = Number(m[1]);
  const n = Number(m[2]);
  if (k < 1 || k > n) {
    console.error(`RUN-TESTS: shard ${k}/${n} is out of range`);
    process.exit(2);
  }
  selected = files.filter((_, i) => i % n === k - 1);
  console.log(`RUN-TESTS: shard ${k}/${n} — ${selected.length}/${files.length} files`);
}
if (selected.length === 0) {
  console.error("No test files found in this shard");
  process.exit(1);
}

const result = spawnSync(process.execPath, ["--test", ...concurrencyArgs(), ...selected], {
  encoding: "utf8",
  maxBuffer: 128 * 1024 * 1024,
});

if (result.stdout) process.stdout.write(result.stdout);
if (result.stderr) process.stderr.write(result.stderr);

// Machine-binding the reported suite count: after a green run, the pass total
// must equal docs/state-snapshot.json.testsTotal. The snapshot is regenerated
// with `node scripts/current-state.mjs --write --tests <n>` after every full
// green run, so any test growth/shrink breaks `npm test` until the docs that
// cite the number are refreshed — the count can never silently outlive the doc.
// Summary lines are read in BOTH runner formats so enforcement is version-safe:
// `# pass N` (TAP — the piped default through Node 22) and `ℹ pass N`
// (spec — the piped default from Node 24). One format only would silently
// no-op the pin on the other engine leg.
let exitCode = result.status ?? 1;
const pass = Number((result.stdout.match(/^(?:ℹ|#) pass (\d+)$/m) || [])[1] ?? NaN);
const total = Number((result.stdout.match(/^(?:ℹ|#) tests (\d+)$/m) || [])[1] ?? NaN);
// Named environment skips (verifier-c on a <3.14 host, IPv6-less e2e) are
// still part of the suite's denominator: the snapshot pins the tests that
// RUN, so the binding is pass + skipped, not pass alone.
const skipped = Number((result.stdout.match(/^(?:ℹ|#) skipped (\d+)$/m) || [])[1] ?? 0);
const durationMs = Number((result.stdout.match(/^(?:ℹ|#) duration_ms ([\d.]+)$/m) || [])[1] ?? NaN);
const fail = Number((result.stdout.match(/^(?:ℹ|#) fail (\d+)$/m) || [])[1] ?? NaN);
if (exitCode === 0) {
  if (Number.isFinite(total) && Number.isFinite(pass) && pass + skipped !== total) {
    console.error(`\nRUN-TESTS: AGGREGATE MISMATCH  runner reported tests ${total} but pass+skipped ${pass + skipped}.`);
    exitCode = 1;
  }
  // A shard is a subset: the snapshot total is enforced by the combine job
  // (sum of pass+skipped across shards), never by one shard alone.
  if (!shardArg) {
    const snapshotPath = join(process.cwd(), "docs", "state-snapshot.json");
    try {
      const expected = JSON.parse(readFileSync(snapshotPath, "utf8")).testsTotal;
      if (Number.isFinite(pass) && Number.isFinite(expected) && pass + skipped !== expected) {
        console.error(`\nRUN-TESTS: DRIFT  suite passed ${pass} + skipped ${skipped} = ${pass + skipped} tests but docs/state-snapshot.json pins testsTotal=${expected}.`);
        console.error(`RUN-TESTS:        run: node scripts/current-state.mjs --write --tests ${pass + skipped}`);
        console.error(`RUN-TESTS:        then refresh every doc that cites the count, then re-run npm test.`);
        exitCode = 1;
      }
    } catch {
      // no committed snapshot yet — nothing to enforce (first snapshot run).
    }
  }
}

if (jsonArg) {
  writeFileSync(jsonArg, JSON.stringify({
    shard: shardArg,
    files: selected.length,
    tests: Number.isFinite(total) ? total : null,
    pass: Number.isFinite(pass) ? pass : null,
    fail: Number.isFinite(fail) ? fail : null,
    skipped: Number.isFinite(skipped) ? skipped : null,
    durationMs: Number.isFinite(durationMs) ? durationMs : null,
    exitCode: result.status ?? 1,
  }, null, 2) + "\n", "utf8");
}

// [C14] NEVER process.exit() after large piped stdout writes: stdout to a pipe
// is asynchronous on Linux, and an immediate exit silently discards whatever
// is still buffered — the runner's own end summary AND its failing-tests
// section, i.e. exactly what failure triage needs. Both 2026-11-12 main reds
// (43307458781 node 24, 43309858370 node 22) lost that tail and ended mid-line
// ("✔ ws1-prob"), reading as a crash with no cause. Set the exit code and let
// the event loop drain instead.
process.exitCode = exitCode;

// [C20] CI parity for load-sensitive assertions: node --test sizes file
// concurrency from availableParallelism()-1, so a many-core dev box runs the
// heavy suites side by side while the 2-core CI runs them essentially
// sequentially. The local contention storms then fail the adversarial
// runner's `over budget: 0` perf thresholds (control cycle 575ms vs ~150ms
// quiet) that CI never sees — a local-red/CI-green split in the OPPOSITE
// direction of [C17]. Pin to 1 (CI-equivalent); NODE_TEST_CONCURRENCY=N opts
// back into parallelism for quick sweeps at the caller's own risk.
function concurrencyArgs() {
  const [major, minor] = process.versions.node.split(".").map(Number);
  const supportsFlag = major > 18 || (major === 18 && minor >= 17);
  if (!supportsFlag) return []; // pre-18.17: no --test-concurrency, keep old behavior
  return [`--test-concurrency=${process.env.NODE_TEST_CONCURRENCY || "1"}`];
}