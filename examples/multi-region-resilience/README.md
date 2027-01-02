# CoreGuard Multi-Region Resilience Simulation v0.1

**Status:** LOCAL / OFFLINE / SYNTHETIC SIMULATION — BUILT and TEST_EXECUTED.
**Production status:** HOLD. This package is **not** a real multi-region deployment, **not** production high availability, **not** a consensus protocol implementation and **not** a disaster-recovery guarantee.

This package tests one engineering question in a form a reviewer can rerun:

> When one simulated region fails, a network partition splits the regions, or a region must be restored from backup, can the system show that committed state is never silently duplicated, lost or rolled back?

It answers that question with local code, local files and simulated failures on one host. It does not claim production readiness, an availability SLA, recovery-time or recovery-point targets, a real consensus deployment or an independent security audit.

## What is simulated

| Part | File | Behaviour | Honest boundary |
|---|---|---|---|
| Region cluster | `sim.mjs` | Three simulated regions (`region-a`, `region-b`, `region-c`), quorum of two, per-region state persisted to local JSON files | In-process simulation on one host; not multi-host replication |
| Leader election | `sim.mjs` | Epoch-based leader election requires quorum acknowledgement; each new election uses a higher epoch | Reference rule only; not Raft or another consensus protocol |
| Quorum commit | `sim.mjs` | A write commits only with two accepting regions; stale epochs, duplicates and conflicting logs are rejected; committed entries are backfilled to accepting followers | No network transport, no disk fsync policy, no throughput or latency claims |
| Split-brain handling | `sim.mjs` | Partitioned minority cannot elect or commit; a stale leader is fenced by higher epochs and steps down; conflicting quorum logs are rejected | Simulated partitions only; no real network fault injection |
| Backup and restore | `sim.mjs` | Backup requires an agreeing quorum and carries a SHA-256 digest; restore rejects tampered, conflicting and rollback backups; forced restore converges through catch-up | Local file backups only; no off-site storage, retention or encryption policy |
| Scenario harness | `run.mjs` | Runs fixed failover, split-brain and restore scenarios over persistent local state and writes a result JSON with atomic backups | Synthetic scenarios only; expected outcomes are CoreGuard reference inputs |
| Independent verifier | `verify.mjs` | Reads only the result JSON and uses `node:crypto`; imports no CoreGuard module; recomputes backup digests and checks invariants and boundary flags | Local reference check only; not an external audit |
| Tests | `test/integrations/multi-region-resilience.test.mjs` | Regression suite for election, commit, failover, partitions, divergence, backup, restore, corrupt state and the harness/verifier commands | Local test run only |

## Scenarios

| Group | IDs | What is checked |
|---|---|---|
| Failover | A1–A5 | Initial quorum commit; leader loss elects a higher epoch on the surviving quorum; the returning stale leader is fenced; a replayed request is refused; the returning region catches up to an identical log digest |
| Split-brain | B1–B6 | Minority partition cannot elect; the partitioned old leader cannot commit without quorum; a stale write after heal is fenced and the leader steps down; logs converge with contiguous sequence numbers and no conflicting entries; a divergent replica is detected and refused on catch-up; a conflicting quorum log refuses a new write |
| Restore | C1–C7 | Quorum backup digest verifies; a wiped region restores from backup; a tampered backup is refused; a stale backup cannot roll back a newer region; a forced restore converges again through catch-up; a full-cluster restore advances the epoch, refuses replay and continues the log; a backup from disagreeing regions is refused |

## Commands

Run the scenario harness and the independent verifier (output path is yours):

```text
node examples/multi-region-resilience/run.mjs --out /tmp/mr-result.json
node examples/multi-region-resilience/verify.mjs /tmp/mr-result.json
node --test test/integrations/multi-region-resilience.test.mjs
```

## Explicit limits (non-production boundaries)

- All regions, partitions, failures and backups are simulated in-process on one host with local files. This is not multi-host replication, not real network failure, and not a real cloud or data-centre topology.
- The epoch fencing, quorum commit and catch-up rules are a small reference model, not a consensus protocol implementation. They do not cover message loss, reordering, disk corruption in transit, clock skew, leader leases or membership changes.
- No network calls, no production deployment, no customer data and no live payments are used.
- No recovery-time or recovery-point targets are measured. No availability SLA, monitoring, alerting or on-call process is provided.
- Backup files are local JSON. There is no off-site storage, encryption-at-rest policy, retention schedule or restore drill schedule.
- No independent security audit has been performed. Production remains **HOLD**.
- Passing tests show only that these simulated failure scenarios behave as specified in this reference model. They do not prove production resilience.

## Related documents

- [Enterprise Readiness Initiative](../../docs/execution-trust/ENTERPRISE-READINESS-INITIATIVE.md) — gap table and track map.
- [High-Availability Storage Scoping](../../docs/execution-trust/HA-STORAGE-SCOPING.md) — acceptance questions this simulation partially exercises.
- [Key Management & Resilience Reference v0.1](../key-management-resilience/README.md) — local KMS provider, signing and two-region fail-closed gateway reference.
