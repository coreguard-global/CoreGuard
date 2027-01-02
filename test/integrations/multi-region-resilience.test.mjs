// Regression suite for the CG-MR/1 multi-region resilience simulation.
// Local synthetic reference only: three simulated regions on one host, local
// files, in-process partitions. Not a consensus protocol, not production HA.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  MR_BACKUP_SCHEMA,
  MR_SCHEMA,
  QUORUM,
  RegionCluster,
  SimError,
  code as C,
  digestObject,
  freshState,
  verifyBackup,
} from "../../examples/multi-region-resilience/sim.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const RUN = path.join(ROOT, "examples/multi-region-resilience/run.mjs");
const VERIFY = path.join(ROOT, "examples/multi-region-resilience/verify.mjs");
const REGIONS = ["region-a", "region-b", "region-c"];

function tmpDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cg-mr-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeCluster(t, dir = null) {
  return new RegionCluster({ regions: REGIONS, dir: dir ?? tmpDir(t) });
}

const payload = (id, amountMinor = 100) => ({ action: "release-invoice", invoiceId: id, amountMinor, currency: "USD" });

function lengthOf(cluster, id) {
  return cluster.get(id)?.committed.length;
}

function total(cluster) {
  return cluster.ids.reduce((sum, id) => sum + (cluster.get(id)?.committed.length ?? 0), 0);
}

function contiguous(cluster) {
  return cluster.ids.every((id) => (cluster.get(id)?.committed ?? []).every((e, i) => e.seq === i + 1));
}

function writeRegionFile(dir, id, state) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify(state, null, 2) + "\n", "utf8");
}

test("election and commit require a quorum of three simulated regions", (t) => {
  const cluster = makeCluster(t);
  assert.equal(QUORUM, 2);
  assert.equal(cluster.propose({ via: "region-a", requestId: "req-1", payload: payload("INV-1") }).code, C.NOT_LEADER);
  assert.equal(cluster.propose({ via: "region-a", requestId: "", payload: payload("INV-1") }).code, C.REQUEST_INVALID);
  assert.equal(cluster.propose({ via: "region-a", requestId: "req-x", payload: null }).code, C.REQUEST_INVALID);
  assert.equal(cluster.propose({ via: "region-z", requestId: "req-x", payload: payload("INV-1") }).code, C.REGION_NOT_FOUND);

  cluster.setDown("region-b");
  cluster.setDown("region-c");
  const noQuorum = cluster.electLeader("region-a");
  assert.equal(noQuorum.decision, "HOLD");
  assert.equal(noQuorum.code, C.NO_QUORUM);
  assert.equal(noQuorum.acks, 1);
  assert.equal(cluster.get("region-a").role, "FOLLOWER");

  cluster.setDown("region-b", false);
  const elected = cluster.electLeader("region-a");
  assert.equal(elected.decision, "COMMITTED");
  assert.equal(elected.code, C.LEADER_ELECTED);
  assert.equal(elected.epoch, 1);
  assert.equal(elected.acks, 2);

  const committed = cluster.propose({ via: "region-a", requestId: "req-1", payload: payload("INV-1") });
  assert.equal(committed.decision, "COMMITTED");
  assert.equal(committed.code, C.COMMITTED_QUORUM);
  assert.equal(committed.acks, 2);
  assert.equal(committed.entry.seq, 1);
  assert.equal(lengthOf(cluster, "region-a"), 1);
  assert.equal(lengthOf(cluster, "region-b"), 1);
  assert.equal(lengthOf(cluster, "region-c"), 0);

  cluster.setDown("region-c", false);
  const caught = cluster.catchUp("region-c");
  assert.equal(caught.decision, "COMMITTED");
  assert.equal(caught.code, C.REGION_CAUGHT_UP);
  assert.equal(caught.applied, 1);
  assert.equal(cluster.consistent(), true);
  assert.equal(contiguous(cluster), true);
  assert.equal(cluster.catchUp("region-a").code, C.CAUGHT_UP);
});

test("failover elects a higher epoch, fences the stale leader and refuses replay", (t) => {
  const cluster = makeCluster(t);
  cluster.electLeader("region-a");
  const first = cluster.propose({ via: "region-a", requestId: "req-1", payload: payload("INV-1") });
  assert.equal(first.decision, "COMMITTED");

  cluster.setDown("region-a");
  const elected = cluster.electLeader("region-b");
  assert.equal(elected.code, C.LEADER_ELECTED);
  assert.equal(elected.epoch, 2);
  assert.equal(elected.acks, 2);
  const second = cluster.propose({ via: "region-b", requestId: "req-2", payload: payload("INV-2") });
  assert.equal(second.decision, "COMMITTED");
  assert.equal(second.acks, 2);

  cluster.setDown("region-a", false);
  const before = total(cluster);
  const stale = cluster.propose({ via: "region-a", requestId: "req-3", payload: payload("INV-3") });
  assert.equal(stale.decision, "HOLD");
  assert.equal(stale.code, C.LEADER_FENCED);
  assert.equal(total(cluster), before);
  assert.equal(cluster.get("region-a").role, "FOLLOWER");
  assert.equal(lengthOf(cluster, "region-a"), 1);

  const replay = cluster.propose({ via: "region-b", requestId: "req-2", payload: payload("INV-2") });
  assert.equal(replay.decision, "HOLD");
  assert.equal(replay.code, C.DUPLICATE_REQUEST);
  assert.equal(total(cluster), before);
  assert.equal(lengthOf(cluster, "region-a"), 1);
});

test("returning region catches up to the quorum log digest", (t) => {
  const cluster = makeCluster(t);
  cluster.electLeader("region-a");
  cluster.propose({ via: "region-a", requestId: "req-1", payload: payload("INV-1") });
  cluster.setDown("region-a");
  cluster.electLeader("region-b");
  cluster.propose({ via: "region-b", requestId: "req-2", payload: payload("INV-2") });
  cluster.setDown("region-a", false);
  cluster.propose({ via: "region-a", requestId: "req-3", payload: payload("INV-3") });
  const caught = cluster.catchUp("region-a");
  assert.equal(caught.code, C.REGION_CAUGHT_UP);
  assert.equal(caught.applied, 1);
  assert.equal(caught.entries, 2);
  assert.equal(cluster.consistent(), true);
  assert.equal(cluster.digests()["region-a"], cluster.digests()["region-b"]);
  assert.equal(cluster.digests()["region-b"], cluster.digests()["region-c"]);
});

test("partitioned minority cannot elect or commit and healed stale writes are fenced", (t) => {
  const cluster = makeCluster(t);
  cluster.electLeader("region-a");
  cluster.propose({ via: "region-a", requestId: "req-1", payload: payload("INV-1") });
  cluster.setPartition([["region-a", "region-b"], ["region-c"]]);
  const minority = cluster.electLeader("region-c");
  assert.equal(minority.decision, "HOLD");
  assert.equal(minority.code, C.NO_QUORUM);
  assert.equal(minority.acks, 1);
  const majority = cluster.electLeader("region-a");
  assert.equal(majority.code, C.LEADER_ELECTED);
  assert.equal(majority.epoch, 2);
  assert.equal(majority.acks, 2);
  const majorityCommit = cluster.propose({ via: "region-a", requestId: "req-2", payload: payload("INV-2") });
  assert.equal(majorityCommit.code, C.COMMITTED_QUORUM);
  assert.equal(majorityCommit.acks, 2);
  assert.equal(lengthOf(cluster, "region-c"), 1);

  cluster.setPartition([["region-a"], ["region-b", "region-c"]]);
  const newLeader = cluster.electLeader("region-b");
  assert.equal(newLeader.epoch, 3);
  assert.equal(newLeader.acks, 2);
  const newCommit = cluster.propose({ via: "region-b", requestId: "req-3", payload: payload("INV-3") });
  assert.equal(newCommit.code, C.COMMITTED_QUORUM);
  assert.equal(newCommit.acks, 2);
  assert.equal(lengthOf(cluster, "region-b"), 3);
  assert.equal(lengthOf(cluster, "region-c"), 3);

  const before = total(cluster);
  const oldLeader = cluster.propose({ via: "region-a", requestId: "req-4", payload: payload("INV-4") });
  assert.equal(oldLeader.decision, "HOLD");
  assert.equal(oldLeader.code, C.NO_QUORUM);
  assert.equal(total(cluster), before);
  assert.equal(lengthOf(cluster, "region-a"), 2);

  cluster.setPartition(null);
  const beforeHeal = total(cluster);
  const fenced = cluster.propose({ via: "region-a", requestId: "req-5", payload: payload("INV-5") });
  assert.equal(fenced.decision, "HOLD");
  assert.equal(fenced.code, C.LEADER_FENCED);
  assert.equal(total(cluster), beforeHeal);
  assert.equal(cluster.get("region-a").role, "FOLLOWER");

  const caught = cluster.catchUp("region-a");
  assert.equal(caught.code, C.REGION_CAUGHT_UP);
  assert.equal(caught.applied, 1);
  assert.equal(cluster.consistent(), true);
  assert.equal(contiguous(cluster), true);
  const maxEpoch = Math.max(...cluster.ids.flatMap((id) => cluster.get(id).committed.map((e) => e.epoch)));
  assert.equal(maxEpoch, 3);
});

test("divergent logs are detected on catch-up and refused on propose", (t) => {
  const dir = tmpDir(t);
  const cluster = makeCluster(t, dir);
  cluster.electLeader("region-a");
  cluster.propose({ via: "region-a", requestId: "req-1", payload: payload("INV-1") });
  const forged = [{ seq: 1, requestId: "req-FORGED", payloadDigest: digestObject(payload("INV-FORGED")), epoch: 1 }];
  writeRegionFile(dir, "region-b", { ...freshState("region-b"), epoch: 1, votedEpoch: 1, committed: forged });
  writeRegionFile(dir, "region-c", { ...freshState("region-c"), epoch: 1, votedEpoch: 1, committed: forged });

  const reloaded = new RegionCluster({ regions: REGIONS, dir });
  const caught = reloaded.catchUp("region-a");
  assert.equal(caught.decision, "HOLD");
  assert.equal(caught.code, C.LOG_DIVERGENCE);
  assert.equal(caught.peer, "region-b");
  assert.equal(caught.atSeq, 1);

  const before = total(reloaded);
  const conflicted = reloaded.propose({ via: "region-a", requestId: "req-2", payload: payload("INV-2") });
  assert.equal(conflicted.decision, "HOLD");
  assert.equal(conflicted.code, C.SPLIT_BRAIN_CONFLICT);
  assert.equal(conflicted.acks, 1);
  assert.equal(total(reloaded), before);
  assert.equal(lengthOf(reloaded, "region-a"), 1);
  assert.equal(reloaded.consistent(), false);
});

test("backup requires an agreeing quorum and verifies its digest", (t) => {
  const dir = tmpDir(t);
  const cluster = makeCluster(t, dir);
  cluster.electLeader("region-a");
  cluster.propose({ via: "region-a", requestId: "req-1", payload: payload("INV-1") });
  cluster.propose({ via: "region-a", requestId: "req-2", payload: payload("INV-2") });
  const made = cluster.backup();
  assert.equal(made.decision, "COMMITTED");
  assert.equal(made.code, C.BACKUP_CREATED);
  assert.equal(made.entries, 2);
  assert.equal(made.backup.schema, MR_BACKUP_SCHEMA);
  assert.equal(verifyBackup(made.backup).ok, true);
  assert.equal(made.backup.digest, digestObject(made.backup.entries));

  const tampered = JSON.parse(JSON.stringify(made.backup));
  tampered.entries[1].requestId = "req-TAMPERED";
  assert.equal(verifyBackup(tampered).code, C.BACKUP_DIGEST_MISMATCH);
  assert.equal(verifyBackup({ schema: MR_BACKUP_SCHEMA, epoch: 1, entries: "nope", digest: "x" }).code, C.BACKUP_INVALID);
  assert.equal(verifyBackup(null).code, C.BACKUP_INVALID);

  assert.equal(cluster.backup({ nodes: ["region-a"] }).code, C.NO_QUORUM);
  cluster.setDown("region-b");
  cluster.setDown("region-c");
  assert.equal(cluster.backup().code, C.NO_QUORUM);
  cluster.setDown("region-b", false);
  cluster.setDown("region-c", false);

  writeRegionFile(dir, "region-c", {
    ...freshState("region-c"),
    epoch: 1,
    votedEpoch: 1,
    committed: [{ seq: 1, requestId: "req-OTHER", payloadDigest: digestObject(payload("INV-OTHER")), epoch: 1 }],
  });
  const reloaded = new RegionCluster({ regions: REGIONS, dir });
  const inconsistent = reloaded.backup();
  assert.equal(inconsistent.decision, "HOLD");
  assert.equal(inconsistent.code, C.BACKUP_INCONSISTENT);
});

test("restore refuses tampered, conflicting and rollback backups and recovers a wiped region", (t) => {
  const cluster = makeCluster(t);
  cluster.electLeader("region-a");
  cluster.propose({ via: "region-a", requestId: "req-1", payload: payload("INV-1") });
  cluster.propose({ via: "region-a", requestId: "req-2", payload: payload("INV-2") });
  const made = cluster.backup();
  const backup = made.backup;

  cluster.wipeRegion("region-c");
  assert.equal(lengthOf(cluster, "region-c"), 0);
  const restored = cluster.restore("region-c", backup);
  assert.equal(restored.decision, "RESTORED");
  assert.equal(restored.code, C.RESTORED_FROM_BACKUP);
  assert.equal(restored.entries, 2);
  assert.equal(restored.digest, backup.digest);
  assert.equal(cluster.get("region-c").role, "FOLLOWER");
  assert.equal(cluster.consistent(), true);

  const tampered = JSON.parse(JSON.stringify(backup));
  tampered.entries[0].requestId = "req-TAMPERED";
  const beforeTampered = digestObject(cluster.get("region-b").committed);
  const refused = cluster.restore("region-b", tampered);
  assert.equal(refused.decision, "HOLD");
  assert.equal(refused.code, C.BACKUP_DIGEST_MISMATCH);
  assert.equal(digestObject(cluster.get("region-b").committed), beforeTampered);

  const conflictingEntries = [
    { seq: 1, requestId: "req-1", payloadDigest: digestObject(payload("INV-1")), epoch: 1 },
    { seq: 2, requestId: "req-OTHER", payloadDigest: digestObject(payload("INV-OTHER")), epoch: 1 },
  ];
  const conflictBackup = {
    schema: MR_BACKUP_SCHEMA,
    epoch: 1,
    entries: conflictingEntries,
    digest: digestObject(conflictingEntries),
    nodeCount: 3,
  };
  const conflict = cluster.restore("region-b", conflictBackup);
  assert.equal(conflict.decision, "HOLD");
  assert.equal(conflict.code, C.RESTORE_CONFLICT);

  cluster.propose({ via: "region-a", requestId: "req-3", payload: payload("INV-3") });
  assert.equal(lengthOf(cluster, "region-b"), 3);
  const beforeRollback = digestObject(cluster.get("region-b").committed);
  const rollback = cluster.restore("region-b", backup);
  assert.equal(rollback.decision, "HOLD");
  assert.equal(rollback.code, C.RESTORE_WOULD_ROLLBACK);
  assert.equal(digestObject(cluster.get("region-b").committed), beforeRollback);

  const forced = cluster.restore("region-b", backup, { allowRollback: true });
  assert.equal(forced.decision, "RESTORED");
  assert.equal(forced.entries, 2);
  const caught = cluster.catchUp("region-b");
  assert.equal(caught.code, C.REGION_CAUGHT_UP);
  assert.equal(caught.applied, 1);
  assert.equal(cluster.consistent(), true);

  assert.equal(cluster.restore("region-a", backup, { allowRollback: true }).decision, "RESTORED");
  assert.equal(cluster.catchUp("region-a").applied, 1);
});

test("corrupt persisted region fails closed and restore recovers it", (t) => {
  const dir = tmpDir(t);
  const cluster = makeCluster(t, dir);
  cluster.electLeader("region-a");
  cluster.propose({ via: "region-a", requestId: "req-1", payload: payload("INV-1") });
  const backup = cluster.backup().backup;
  fs.writeFileSync(path.join(dir, "region-c.json"), "{not json", "utf8");
  const reloaded = new RegionCluster({ regions: REGIONS, dir });
  assert.equal(reloaded.get("region-c"), null);
  assert.equal(reloaded.electLeader("region-c").code, C.REGION_CORRUPT);
  assert.equal(reloaded.propose({ via: "region-c", requestId: "req-x", payload: payload("INV-X") }).code, C.REGION_CORRUPT);
  assert.equal(reloaded.catchUp("region-c").code, C.REGION_CORRUPT);
  const elected = reloaded.electLeader("region-a");
  assert.equal(elected.code, C.LEADER_ELECTED);
  assert.equal(elected.acks, 2);
  const restored = reloaded.restore("region-c", backup);
  assert.equal(restored.decision, "RESTORED");
  assert.equal(reloaded.get("region-c")?.role, "FOLLOWER");
  assert.equal(reloaded.consistent(), true);

  const gapDir = tmpDir(t);
  writeRegionFile(gapDir, "region-b", {
    ...freshState("region-b"),
    committed: [
      { seq: 1, requestId: "req-1", payloadDigest: digestObject(payload("INV-1")), epoch: 1 },
      { seq: 3, requestId: "req-3", payloadDigest: digestObject(payload("INV-3")), epoch: 1 },
    ],
  });
  const gapCluster = new RegionCluster({ regions: REGIONS, dir: gapDir });
  assert.equal(gapCluster.get("region-b"), null);
});

test("full-cluster restore advances epoch, refuses replay and continues the log", (t) => {
  const source = makeCluster(t);
  source.electLeader("region-a");
  source.propose({ via: "region-a", requestId: "req-1", payload: payload("INV-1") });
  source.propose({ via: "region-a", requestId: "req-2", payload: payload("INV-2") });
  const backup = source.backup().backup;

  const restored = new RegionCluster({ regions: REGIONS, dir: tmpDir(t) });
  for (const id of REGIONS) {
    const result = restored.restore(id, backup);
    assert.equal(result.decision, "RESTORED");
    assert.equal(result.digest, backup.digest);
  }
  assert.equal(restored.consistent(), true);
  const elected = restored.electLeader("region-a");
  assert.equal(elected.code, C.LEADER_ELECTED);
  assert.equal(elected.epoch, 2);

  const beforeReplay = total(restored);
  const replay = restored.propose({ via: "region-a", requestId: "req-2", payload: payload("INV-2") });
  assert.equal(replay.decision, "HOLD");
  assert.equal(replay.code, C.DUPLICATE_REQUEST);
  assert.equal(total(restored), beforeReplay);

  const next = restored.propose({ via: "region-a", requestId: "req-new", payload: payload("INV-NEW") });
  assert.equal(next.decision, "COMMITTED");
  assert.equal(next.acks, 3);
  assert.equal(lengthOf(restored, "region-a"), 3);
  assert.equal(restored.consistent(), true);
  assert.equal(contiguous(restored), true);
});

test("persisted region state reloads and invalid cluster operations fail explicitly", (t) => {
  const dir = tmpDir(t);
  const cluster = makeCluster(t, dir);
  cluster.electLeader("region-a");
  cluster.propose({ via: "region-a", requestId: "req-1", payload: payload("INV-1") });
  const reloaded = new RegionCluster({ regions: REGIONS, dir });
  assert.equal(reloaded.get("region-a").role, "LEADER");
  assert.equal(reloaded.get("region-a").epoch, 1);
  assert.equal(reloaded.consistent(), true);
  const next = reloaded.propose({ via: "region-a", requestId: "req-2", payload: payload("INV-2") });
  assert.equal(next.decision, "COMMITTED");
  assert.equal(lengthOf(reloaded, "region-c"), 2);

  assert.throws(() => new RegionCluster({ regions: ["region-a", "region-b"] }), (e) => e instanceof SimError && e.code === C.REGION_NOT_FOUND);
  assert.throws(() => new RegionCluster({ regions: ["a", "a", "b"] }), (e) => e instanceof SimError && e.code === C.REGION_NOT_FOUND);
  assert.throws(() => cluster.setDown("region-z"), (e) => e instanceof SimError && e.code === C.REGION_NOT_FOUND);
  assert.throws(() => cluster.setPartition([["region-a"], ["region-b"]]), (e) => e instanceof SimError && e.code === C.REGION_NOT_FOUND);
  assert.throws(() => cluster.wipeRegion("region-z"), (e) => e instanceof SimError && e.code === C.REGION_NOT_FOUND);
  assert.equal(cluster.rename, undefined);
});

test("harness writes matching results and the independent verifier accepts only honest output", (t) => {
  const dir = tmpDir(t);
  const out = path.join(dir, "result.json");
  const run = spawnSync(process.execPath, [RUN, "--out", out], { cwd: ROOT, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr || run.stdout);
  assert.match(run.stdout, /observed outcomes matched/);
  const result = JSON.parse(fs.readFileSync(out, "utf8"));
  assert.equal(result.schema, "coreguard.multi-region-resilience.result/1");
  assert.equal(result.synthetic, true);
  assert.equal(result.boundaryDeclaration.productionStatus, "HOLD");
  assert.equal(result.summary.mismatched, 0);
  assert.deepEqual(result.summary.invariantViolations, []);
  assert.equal(result.summary.scenarios, result.results.length);
  assert.ok(result.results.length >= 18);
  assert.ok(result.results.every((r) => r.match === true));
  assert.equal(result.results.some((r) => r.artifacts?.backup), true);

  const verify = spawnSync(process.execPath, [VERIFY, out], { cwd: ROOT, encoding: "utf8" });
  assert.equal(verify.status, 0, verify.stderr || verify.stdout);
  assert.match(verify.stdout, /INDEPENDENT VERIFICATION: PASS/);

  const tampered = JSON.parse(JSON.stringify(result));
  tampered.results[0].match = false;
  const tamperedPath = path.join(dir, "tampered.json");
  fs.writeFileSync(tamperedPath, JSON.stringify(tampered, null, 2), "utf8");
  const badVerify = spawnSync(process.execPath, [VERIFY, tamperedPath], { cwd: ROOT, encoding: "utf8" });
  assert.equal(badVerify.status, 1);
  assert.match(badVerify.stdout, /INDEPENDENT VERIFICATION: FAIL/);

  const overclaim = JSON.parse(JSON.stringify(result));
  overclaim.boundaryDeclaration.productionStatus = "LIVE";
  const overclaimPath = path.join(dir, "overclaim.json");
  fs.writeFileSync(overclaimPath, JSON.stringify(overclaim, null, 2), "utf8");
  const overclaimVerify = spawnSync(process.execPath, [VERIFY, overclaimPath], { cwd: ROOT, encoding: "utf8" });
  assert.equal(overclaimVerify.status, 1);

  const usage = spawnSync(process.execPath, [VERIFY], { cwd: ROOT, encoding: "utf8" });
  assert.equal(usage.status, 2);
});
