# DETE Production Gaps (explicit — prototype is NOT production)

1. No multi-process locking (single-writer assumption; interleavings detected, not prevented).
2. No signatures/authenticity (hash chain = tamper-evidence only; forgery of a fresh ledger is possible by construction of a new chain — external anchoring required for authenticity).
3. No durable-store certification (fsync semantics assumed per POSIX; not validated on target filesystems).
4. No exactly-once across external systems (downstream idempotency contract required; UNKNOWN reconciliation is manual/authorized).
5. No retention/compaction, encryption at rest, or access control.
6. Full regression suite NOT_VERIFIED in this worktree (host disk pressure); targeted batteries green (38/38 prior phase + DETE 4/4).
