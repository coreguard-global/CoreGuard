# High-Availability Storage Scoping (Draft)

Status: SCOPING ONLY. Not implemented. Production stays HOLD.

## Goal

Define what a multi-node, highly available evidence store must provide. The current local store is single-node SQLite WAL.

## Current boundary

- The evidence log uses SQLite WAL on one node.
- Single-node WAL gives local durability and crash recovery.
- It does not give multi-node availability, failover, or split-brain protection.

## Scope questions

1. Replication model: synchronous, asynchronous, or quorum-based?
2. Consistency: what must be linearizable (hold state, decision version)?
3. Failover: automatic or manual? Who triggers it? What is the target time?
4. Split-brain: how are conflicting writes detected and rejected?
5. Durability: recovery point and recovery time targets.
6. Backup and restore: frequency, retention, and verification.
7. Older-node catch-up: how a returning node re-syncs without accepting stale state.
8. Observability: how an outside reviewer checks health and consistency.

## Minimum acceptance tests

- Failover between two independent nodes with no lost committed decision.
- Stale replica cannot accept a release or overwrite a newer state.
- Split-brain write is rejected with a named error.
- Restore from backup matches a recorded digest.
- Provider failure fails closed and does not produce an ALLOW.

## Reference simulation slice (local only)

[Multi-Region Resilience Simulation v0.1](../../examples/multi-region-resilience/README.md) adds a local synthetic model for most of the minimum acceptance tests above: three simulated regions, quorum commit, epoch-based failover with stale-leader fencing, partition and split-brain rejection, divergent-log detection, backup digest verification, restore and catch-up.

Status: the local simulation is VERIFIED by tests and an independent verifier. Real independent regions, a consensus or replication system, network fault injection, backup encryption, off-site storage and measured recovery targets remain NOT_BUILT / NOT_PROVEN.

## Honest boundary

Reference tests on one host are not multi-node HA. Availability and failover need real independent nodes.
