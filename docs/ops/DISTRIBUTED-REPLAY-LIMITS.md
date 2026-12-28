# Distributed Replay — Verified Simulation & Limits

## Verified (local)
- Shared durable SQLite replay ledger prevents double-confirm across separate processes.
- Evidence: `test/integrations/distributed-replay-simulation.test.mjs` (2 processes) and `test/integrations/distributed-replay-stress.test.mjs` (N=6 processes).
- Result: exactly 1 `ACCEPTED_AND_CONFIRMED`, rest `ALREADY_APPLIED`; single replay row.

## How to run
```text
node --test test/integrations/distributed-replay-simulation.test.mjs
node --test test/integrations/distributed-replay-stress.test.mjs
```

## NOT BUILT (honest)
- No multi-region consensus / quorum.
- No distributed lock service / leader election.
- No HA failover, replication, or split-brain handling.
- No production networked deployment proof.
- SQLite local file is a simulation substrate, not a production distributed consensus system.

## What would be required for production claim
- Defined deployment topology + consensus/replication design.
- Fault-injection across nodes/partitions.
- Operational runbook + monitored SLOs.
- Independent review of the distributed design.
