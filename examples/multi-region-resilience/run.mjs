#!/usr/bin/env node
// Synthetic/offline multi-region resilience harness (CG-MR/1).
//
// Runs fixed failover, split-brain and restore scenarios over three simulated
// regions on local files. Writes a result JSON. Local simulation only; not a
// production multi-region deployment or HA guarantee.
//
// Usage: node examples/multi-region-resilience/run.mjs --out /tmp/mr-result.json

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  MR_SCHEMA,
  QUORUM,
  RegionCluster,
  code as C,
  digestObject,
  freshState,
  verifyBackup,
} from "./sim.mjs";

const REGIONS = ["region-a", "region-b", "region-c"];

function parseArgs(argv) {
  const args = { out: path.join(os.tmpdir(), "cg-multi-region-result.json") };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--out" && argv[i + 1]) args.out = path.resolve(argv[++i]);
  }
  return args;
}

const payload = (id, amountMinor = 100) => ({ action: "release-invoice", invoiceId: id, amountMinor, currency: "USD" });

function makeCluster(base, name) {
  return new RegionCluster({ regions: REGIONS, dir: path.join(base, name) });
}

function committedOn(cluster, requestId) {
  return cluster.ids.filter((id) => cluster.get(id)?.committed.some((e) => e.requestId === requestId)).length;
}

function totalCommitted(cluster) {
  return cluster.ids.reduce((sum, id) => sum + (cluster.get(id)?.committed.length ?? 0), 0);
}

function contiguous(cluster) {
  return cluster.ids.every((id) => {
    const committed = cluster.get(id)?.committed ?? [];
    return committed.every((entry, index) => entry.seq === index + 1);
  });
}

function conflictingEntries(cluster) {
  const seen = new Map();
  let conflicts = 0;
  for (const id of cluster.ids) {
    for (const entry of cluster.get(id)?.committed ?? []) {
      const key = entry.seq;
      const prior = seen.get(key);
      if (prior && prior !== entry.requestId) conflicts += 1;
      else if (!prior) seen.set(key, entry.requestId);
    }
  }
  return conflicts;
}

function maxCommittedEpoch(cluster) {
  let max = 0;
  for (const id of cluster.ids) {
    for (const entry of cluster.get(id)?.committed ?? []) max = Math.max(max, entry.epoch);
  }
  return max;
}

function forgeRegion(base, name, regionId, committed) {
  const dir = path.join(base, name);
  fs.mkdirSync(dir, { recursive: true });
  const state = {
    ...freshState(regionId),
    epoch: 1,
    votedEpoch: 1,
    role: "FOLLOWER",
    committed,
  };
  fs.writeFileSync(path.join(dir, `${regionId}.json`), JSON.stringify(state, null, 2) + "\n", "utf8");
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "cg-mr-"));
  const results = [];
  const invariantViolations = [];

  function record(id, group, title, expected, observed, extra = {}) {
    const match = Object.entries(expected).every(([key, value]) => observed[key] === value);
    const entry = { id, group, title, expected, observed, match, ...extra };
    results.push(entry);
    if (observed.decision === "HOLD" && extra.committedBefore !== undefined && extra.committedAfter !== undefined
      && extra.committedBefore !== extra.committedAfter) {
      invariantViolations.push(`${id}: HOLD changed committed state`);
    }
    return entry;
  }

  try {
    // ---- Group A: failover -------------------------------------------------
    const a = makeCluster(base, "A");
    const electA1 = a.electLeader("region-a");
    const pA1 = a.propose({ via: "region-a", requestId: "req-a-1", payload: payload("INV-A1") });
    record("A1", "A_FAILOVER", "initial leader commits with three-region quorum",
      { decision: "COMMITTED", code: C.COMMITTED_QUORUM, acks: 3, committedOn: 3, electionCode: C.LEADER_ELECTED },
      { decision: pA1.decision, code: pA1.code, acks: pA1.acks, committedOn: committedOn(a, "req-a-1"), electionCode: electA1.code });

    a.setDown("region-a");
    const electA2 = a.electLeader("region-b");
    const pA2 = a.propose({ via: "region-b", requestId: "req-a-2", payload: payload("INV-A2") });
    record("A2", "A_FAILOVER", "leader loss elects a higher epoch and commits on surviving quorum",
      { decision: "COMMITTED", code: C.COMMITTED_QUORUM, epoch: 2, acks: 2, committedOn: 2, oldLeaderReachable: false },
      { decision: pA2.decision, code: pA2.code, epoch: electA2.epoch, acks: pA2.acks, committedOn: committedOn(a, "req-a-2"), oldLeaderReachable: a.reachable("region-a", "region-b") });

    a.setDown("region-a", false);
    const beforeA3 = totalCommitted(a);
    const pA3 = a.propose({ via: "region-a", requestId: "req-a-3", payload: payload("INV-A3") });
    record("A3", "A_FAILOVER", "returning stale leader is fenced by higher-epoch quorum",
      { decision: "HOLD", code: C.LEADER_FENCED, committedUnchanged: true },
      { decision: pA3.decision, code: pA3.code, committedUnchanged: beforeA3 === totalCommitted(a) },
      { committedBefore: beforeA3, committedAfter: totalCommitted(a) });

    const beforeA4 = totalCommitted(a);
    const pA4 = a.propose({ via: "region-b", requestId: "req-a-2", payload: payload("INV-A2") });
    record("A4", "A_FAILOVER", "replayed request after failover is refused",
      { decision: "HOLD", code: C.DUPLICATE_REQUEST, committedUnchanged: true },
      { decision: pA4.decision, code: pA4.code, committedUnchanged: beforeA4 === totalCommitted(a) },
      { committedBefore: beforeA4, committedAfter: totalCommitted(a) });

    const cuA5 = a.catchUp("region-a");
    record("A5", "A_FAILOVER", "returning region catches up to an identical log digest",
      { decision: "COMMITTED", code: C.REGION_CAUGHT_UP, applied: 1, allDigestsEqual: true, contiguous: true },
      { decision: cuA5.decision, code: cuA5.code, applied: cuA5.applied, allDigestsEqual: a.consistent(), contiguous: contiguous(a) });

    // ---- Group B: split-brain ---------------------------------------------
    const b = makeCluster(base, "B");
    b.electLeader("region-a");
    b.propose({ via: "region-a", requestId: "req-b-1", payload: payload("INV-B1") });
    b.setPartition([["region-a", "region-b"], ["region-c"]]);
    const bMaj = b.electLeader("region-a");
    const bMin = b.electLeader("region-c");
    record("B1", "B_SPLIT_BRAIN", "majority partition elects; minority partition cannot elect",
      { majorityCode: C.LEADER_ELECTED, majorityEpoch: 2, majorityAcks: 2, minorityDecision: "HOLD", minorityCode: C.NO_QUORUM, minorityAcks: 1 },
      { majorityCode: bMaj.code, majorityEpoch: bMaj.epoch, majorityAcks: bMaj.acks, minorityDecision: bMin.decision, minorityCode: bMin.code, minorityAcks: bMin.acks });

    b.propose({ via: "region-a", requestId: "req-b-2", payload: payload("INV-B2") });
    b.setPartition([["region-a"], ["region-b", "region-c"]]);
    const bNew = b.electLeader("region-b");
    const bNewCommit = b.propose({ via: "region-b", requestId: "req-b-3", payload: payload("INV-B3") });
    const beforeB2 = totalCommitted(b);
    const bOld = b.propose({ via: "region-a", requestId: "req-b-4", payload: payload("INV-B4") });
    record("B2", "B_SPLIT_BRAIN", "partitioned old leader cannot commit without quorum",
      { decision: "HOLD", code: C.NO_QUORUM, committedUnchanged: true, newLeaderEpoch: 3, newLeaderCommit: C.COMMITTED_QUORUM },
      { decision: bOld.decision, code: bOld.code, committedUnchanged: beforeB2 === totalCommitted(b), newLeaderEpoch: bNew.epoch, newLeaderCommit: bNewCommit.code },
      { committedBefore: beforeB2, committedAfter: totalCommitted(b) });

    b.setPartition(null);
    const beforeB3 = totalCommitted(b);
    const bStale = b.propose({ via: "region-a", requestId: "req-b-5", payload: payload("INV-B5") });
    const aSteppedDown = b.get("region-a")?.role === "FOLLOWER";
    record("B3", "B_SPLIT_BRAIN", "stale leader write after heal is fenced and leader steps down",
      { decision: "HOLD", code: C.LEADER_FENCED, committedUnchanged: true, leaderSteppedDown: true },
      { decision: bStale.decision, code: bStale.code, committedUnchanged: beforeB3 === totalCommitted(b), leaderSteppedDown: aSteppedDown },
      { committedBefore: beforeB3, committedAfter: totalCommitted(b) });

    const cuB4 = b.catchUp("region-a");
    record("B4", "B_SPLIT_BRAIN", "healed partition converges to one log without conflicting sequence entries",
      { decision: "COMMITTED", code: C.REGION_CAUGHT_UP, applied: 1, allDigestsEqual: true, contiguous: true, conflictEntries: 0, maxCommittedEpoch: 3 },
      { decision: cuB4.decision, code: cuB4.code, applied: cuB4.applied, allDigestsEqual: b.consistent(), contiguous: contiguous(b), conflictEntries: conflictingEntries(b), maxCommittedEpoch: maxCommittedEpoch(b) });

    const bDiv = makeCluster(base, "B5");
    bDiv.electLeader("region-a");
    bDiv.propose({ via: "region-a", requestId: "req-b5-1", payload: payload("INV-B5-1") });
    const forgedEntry = {
      seq: 1,
      requestId: "req-b5-FORGED",
      payloadDigest: digestObject(payload("INV-B5-FORGED")),
      epoch: 1,
    };
    forgeRegion(base, "B5", "region-b", [{ ...forgedEntry }]);
    forgeRegion(base, "B5", "region-c", [{ ...forgedEntry }]);
    const bDivReloaded = new RegionCluster({ regions: REGIONS, dir: path.join(base, "B5") });
    const cuB5 = bDivReloaded.catchUp("region-a");
    record("B5", "B_SPLIT_BRAIN", "divergent replica log is detected and refused on catch-up",
      { decision: "HOLD", code: C.LOG_DIVERGENCE, peer: "region-b", atSeq: 1 },
      { decision: cuB5.decision, code: cuB5.code, peer: cuB5.peer, atSeq: cuB5.atSeq });

    const beforeB6 = totalCommitted(bDivReloaded);
    const pB6 = bDivReloaded.propose({ via: "region-a", requestId: "req-b5-2", payload: payload("INV-B5-2") });
    record("B6", "B_SPLIT_BRAIN", "conflicting quorum log refuses a new write",
      { decision: "HOLD", code: C.SPLIT_BRAIN_CONFLICT, committedUnchanged: true },
      { decision: pB6.decision, code: pB6.code, committedUnchanged: beforeB6 === totalCommitted(bDivReloaded) },
      { committedBefore: beforeB6, committedAfter: totalCommitted(bDivReloaded) });

    // ---- Group C: restore --------------------------------------------------
    const c = makeCluster(base, "C");
    c.electLeader("region-a");
    c.propose({ via: "region-a", requestId: "req-c-1", payload: payload("INV-C1") });
    c.propose({ via: "region-a", requestId: "req-c-2", payload: payload("INV-C2") });
    const b1 = c.backup();
    record("C1", "C_RESTORE", "quorum backup is created and its digest verifies",
      { decision: "COMMITTED", code: C.BACKUP_CREATED, entries: 2, backupVerified: true },
      { decision: b1.decision, code: b1.code, entries: b1.entries, backupVerified: b1.decision === "COMMITTED" && verifyBackup(b1.backup).ok },
      { artifacts: { backup: b1.backup ?? null } });

    c.wipeRegion("region-c");
    const rC2 = c.restore("region-c", b1.backup);
    record("C2", "C_RESTORE", "wiped region is restored from a verified backup",
      { decision: "RESTORED", code: C.RESTORED_FROM_BACKUP, entries: 2, digestMatchesBackup: true, role: "FOLLOWER" },
      { decision: rC2.decision, code: rC2.code, entries: rC2.entries, digestMatchesBackup: rC2.digest === b1.backup.digest, role: c.get("region-c")?.role });

    const tampered = JSON.parse(JSON.stringify(b1.backup));
    tampered.entries[0].requestId = "req-c-TAMPERED";
    const beforeC3 = digestObject(c.get("region-b").committed);
    const rC3 = c.restore("region-b", tampered);
    record("C3", "C_RESTORE", "tampered backup is refused and region state is unchanged",
      { decision: "HOLD", code: C.BACKUP_DIGEST_MISMATCH, regionUnchanged: true },
      { decision: rC3.decision, code: rC3.code, regionUnchanged: beforeC3 === digestObject(c.get("region-b").committed) });

    c.propose({ via: "region-a", requestId: "req-c-3", payload: payload("INV-C3") });
    const beforeC4 = digestObject(c.get("region-b").committed);
    const rC4 = c.restore("region-b", b1.backup);
    record("C4", "C_RESTORE", "stale backup cannot roll back a newer region state",
      { decision: "HOLD", code: C.RESTORE_WOULD_ROLLBACK, regionUnchanged: true },
      { decision: rC4.decision, code: rC4.code, regionUnchanged: beforeC4 === digestObject(c.get("region-b").committed) });

    const rC5 = c.restore("region-b", b1.backup, { allowRollback: true });
    const cuC5 = c.catchUp("region-b");
    record("C5", "C_RESTORE", "forced restore converges again through catch-up",
      { restoreDecision: "RESTORED", restoreCode: C.RESTORED_FROM_BACKUP, restoreEntries: 2, catchUpCode: C.REGION_CAUGHT_UP, applied: 1, allDigestsEqual: true },
      { restoreDecision: rC5.decision, restoreCode: rC5.code, restoreEntries: rC5.entries, catchUpCode: cuC5.code, applied: cuC5.applied, allDigestsEqual: c.consistent() });

    const c6 = makeCluster(base, "C6");
    const restores = REGIONS.map((id) => c6.restore(id, b1.backup));
    const electC6 = c6.electLeader("region-a");
    const replayC6 = c6.propose({ via: "region-a", requestId: "req-c-2", payload: payload("INV-C2") });
    const newC6 = c6.propose({ via: "region-a", requestId: "req-c-new", payload: payload("INV-C-NEW") });
    record("C6", "C_RESTORE", "full-cluster restore advances epoch, refuses replay and continues the log",
      { restoredAll: true, restoredDigestMatches: true, epoch: 2, replayDecision: "HOLD", replayCode: C.DUPLICATE_REQUEST, newDecision: "COMMITTED", newCode: C.COMMITTED_QUORUM, newAcks: 3, newEntries: 3 },
      { restoredAll: restores.every((r) => r.decision === "RESTORED"), restoredDigestMatches: restores.every((r) => r.digest === b1.backup.digest), epoch: electC6.epoch, replayDecision: replayC6.decision, replayCode: replayC6.code, newDecision: newC6.decision, newCode: newC6.code, newAcks: newC6.acks, newEntries: c6.get("region-a")?.committed.length },
      { artifacts: { backup: b1.backup } });

    const c7 = makeCluster(base, "C7");
    c7.electLeader("region-a");
    c7.propose({ via: "region-a", requestId: "req-c7-1", payload: payload("INV-C7") });
    forgeRegion(base, "C7", "region-c", [{ seq: 1, requestId: "req-c7-FORGED", payloadDigest: digestObject(payload("INV-C7-FORGED")), epoch: 1 }]);
    const c7Reloaded = new RegionCluster({ regions: REGIONS, dir: path.join(base, "C7") });
    const bC7 = c7Reloaded.backup();
    record("C7", "C_RESTORE", "backup from disagreeing regions is refused",
      { decision: "HOLD", code: C.BACKUP_INCONSISTENT },
      { decision: bC7.decision, code: bC7.code });
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }

  if (!results.every((r) => r.observed.decision !== "COMMITTED" || r.observed.acks === undefined || r.observed.acks >= QUORUM)) {
    invariantViolations.push("a committed result reported fewer than quorum acknowledgements");
  }
  const mismatched = results.filter((r) => !r.match);
  const byGroup = {};
  for (const r of results) byGroup[r.group] = (byGroup[r.group] || 0) + 1;

  const output = {
    schema: "coreguard.multi-region-resilience.result/1",
    scenarioVersion: "CG-MR/1/reference/1",
    synthetic: true,
    regions: [...REGIONS],
    quorum: QUORUM,
    boundaryDeclaration: {
      syntheticOnly: true,
      offline: true,
      sameHostFilesystem: true,
      simulatedPartitions: true,
      noProductionDeployment: true,
      noNetworkCalls: true,
      notRealMultiRegionHA: true,
      noConsensusProtocol: true,
      productionStatus: "HOLD",
      statement: "Local synthetic simulation only. Regions, partitions and backups are simulated with local objects and files on one host. This is not a production multi-region deployment, not a consensus protocol, and not an availability or disaster-recovery guarantee.",
    },
    summary: {
      scenarios: results.length,
      matched: results.length - mismatched.length,
      mismatched: mismatched.length,
      byGroup,
      invariantViolations,
    },
    results,
  };

  fs.mkdirSync(path.dirname(args.out), { recursive: true });
  fs.writeFileSync(args.out, JSON.stringify(output, null, 2) + "\n", "utf8");
  console.log(`CG-MR/1 synthetic run: ${output.summary.matched}/${output.summary.scenarios} observed outcomes matched, ${output.summary.mismatched} mismatched, ${output.summary.invariantViolations.length} invariant violations`);
  for (const [group, count] of Object.entries(byGroup)) console.log(`  ${group}: ${count}`);
  console.log(`  result written: ${args.out}`);
  if (mismatched.length > 0 || invariantViolations.length > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error("CG-MR/1 harness failed:", error && error.message ? error.message : String(error));
  process.exitCode = 2;
});
