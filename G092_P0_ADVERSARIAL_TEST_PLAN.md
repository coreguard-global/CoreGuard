# G092 - P0 Adversarial Test Plan

## Goal
Prove or falsify local trust-core safety properties with adversarial, reproducible tests before claiming hardening.

## P0 targets

### A. Atomic validate + append (CG-EVIDENCE/1 atomic acceptance)
- Concurrent same-event acceptance (same provider_event_id) from multiple processes/workers: expect exactly one ACCEPTED_AND_CONFIRMED, others ALREADY_APPLIED/DUPLICATE_REJECTED; one replay row.
- Same identity, different digest: expect DUPLICATE_CONFLICT, no lifecycle confirmation.
- Crash/fault injection at hooks (`beforeBegin`, `afterReplayInsertBeforeLifecycle`, `afterLifecycleUpdateBeforeCommit`, `beforeCommit`): no partial committed state.
- Malformed/invalid verified evidence: reject before persistence (`INVALID_EVIDENCE`), no partial state.
- Evidence: extend/use `test-g070*`, `test-g073*` patterns against `acceptVerifiedEvidenceAndConfirmLifecycle`.

### B. Same-inode flock / lock correctness (CGCP/1 JSON store)
- Stale lock break only when age exceeded and pid dead; do not break live pid (CP-05).
- Owner token mismatch must not unlock another owner's lock (CP-04).
- Inode/mtime mismatch must prevent stale-break unlink.
- Adversarial: lock replacement race (process A stale-check/read, process B replaces lock, A must not unlink B).
- Cross-process contention: concurrent mutations no lost updates/corruption.

### C. Multi-process exclusion
- N worker processes mutating same store concurrently (create/update/commit paths).
- Assertions: no lost records, no JSON corruption, audit chain remains verifiable.
- Include kill/restart between mutate and save? (requires controlled harness) - BLOCKED/next step.

### D. Crash consistency / partial-write recovery
- Kill process during JSON temp-write/rename window (fault injection harness).
- Truncated JSON / partial temp file left behind: next open/mutate behavior must be deterministic and fail-safe.
- Power-loss simulation proxy: fsync disabled vs enabled comparison (evidence-only).

### E. Unknown/disputed identity
- Duplicate/conflicting evidence ids, replayed provider_event_id with different digest.
- Stale evidence, missing clock, revoked/expired key.

## Executed in this session
- `test/integrations/control-plane-multiprocess-adversarial.test.mjs` (new): 4 concurrent processes x 20 `upsertAgent` mutations against same CGCP/1 store. **PASS**.
  - Proves (narrow): no lost updates / no JSON corruption / audit count >= writes for this scenario.
  - Does not prove: crash during critical section, lock replacement race, distributed exclusion.

## Not executed / next
- Crash-injection for control-plane JSON store (needs harness).
- Lock replacement TOCTOU adversarial test (needs deterministic two-process timing or injected hooks).
- Full atomic-acceptance hook fault-injection suite run record (tests exist as g070/g073; run record to attach).
