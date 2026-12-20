# DETE Implementation Review — atomicity, crash boundaries, filesystem assumptions (Phase 2.3)

## Atomicity finding (honest)
`assertOwned()` in `appendRecord` (dete.mjs:86) is **not atomic** with the append: ownership is re-read, then the record is serialized and written. Between the check and the write, a stealer can complete a takeover (its epoch becomes current); the displaced owner's in-flight append can still land bytes. What saves integrity is not atomicity but **structure**: the stale append carries the old epoch/token inside the hash-chained body, so (a) the chain still verifies only if seq/prevHash link correctly, and (b) the independent Python verifier flags epoch regression (`epoch < last_epoch`) and duplicate reservations by name. Measured A1: the displaced owner's *next* append is fenced (`LOCK_LOST_FENCED`); an append already past the check is detectable, not preventable. **Claim precisely: cooperative fencing at append boundary, detectable-not-preventable races in the check→write window.**

## Crash boundaries (measured, CB1–CB5)
- Before reserve: nothing durable; retry legal.
- After reserve / after effect / before outcome: RESERVED-only ⇒ recovery classifies **UNKNOWN** (uncertain-effect), retry refused, reconciliation needs evidence+authorizer.
- After outcome: terminal, confirmed.
- Truncated tail: `parseErrors≥1`, `chainOk=false`, named — openLedger never crashes (Phase-2.2 fix retained).
- Bit flip: chain mismatch named by verifier.
- Kill holder mid-hold (SIGKILL): stealer proceeds at epoch+1; records carry the new epoch; Python agrees.

## Non-cooperative writer (CB5, measured)
A process ignoring the lock appended a forged record: **chain verification detected it** (`chainOk=false`). Prevention: none (by design — the lock is advisory). Recovery: quarantine the ledger; do not auto-repair. **The cooperative lock must never be marketed as protection against arbitrary writers.**

## Filesystem assumptions (exact scope of every guarantee)
- Same-host local filesystem with atomic `wx` create, `rename`, `link`-style exclusivity, and POSIX `fsync` durability (file + directory).
- Wall-clock staleness (`Date.now()`); clock jumps distort stale decisions (fail direction depends on jump sign — documented, unmitigated).
- Process termination = SIGKILL semantics tested; host restart leaves stale lock files to the takeover path (tested via backdated heartbeat equivalent).
- NOTHING here generalizes to NFS/network filesystems, multi-host, or filesystems with weak fsync — all such claims are NOT_VERIFIED.

## Verdict
**PARTIALLY_VERIFIED** — within the declared scope (single host, cooperative writers, POSIX-ish local fs): fencing, single-winner takeover, crash recovery classification, and independent verification all reproduced with real processes (58/58 targeted green, twice-stable lock suites). Outside that scope (atomicity of check→write, non-cooperative writers, distributed/multi-host, full regression): NOT_VERIFIED / NOT_BUILT as itemized. Production readiness: NOT claimed.
