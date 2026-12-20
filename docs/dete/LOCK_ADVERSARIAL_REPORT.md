# DETE Lock — Adversarial Review (Phase 2.1, real OS processes)

## Defects found (all reproduced with process-level evidence)

### L-1 (CRITICAL): Stale owner writes succeed after losing the lock — no fencing
`dete.mjs` mutations (`reserve`, `recordOutcome`) never verify lock ownership. In A1, the original owner paused past staleMs, a second process stole the lock, and on resume the **stale owner's outcome write landed (`ok:true`)**, interleaving with the thief's appends and breaking the hash chain (`chainOk:false`, scan total 0 because reopening hits the broken chain). There is **no fencing token** in ledger records or lock files. **Status: CONFIRMED DEFECT — unfenced stale-owner writes.**

### L-2 (HIGH): Simultaneous stale-steal is not single-winner
A2: three processes raced a planted stale lock; **two** reported `reserveOk:true` (rename-steal does not serialize winners; both recreated the lock after one renamed it away). Exactly-one-winner violated.

### L-3 (HIGH): Heartbeat does not protect a live holder
A3 (and direct observation): a contender acquired the lock within 600 ms while the holder heartbeated every 100 ms. Root cause identified by measurement: heartbeat originally rewrote via temp+rename, opening a vanishing-file window (1490/1494 polls saw the file missing). The in-place-fd fix did not cure A3 in-process; combined effect with L-2's steal race means **heartbeat freshness alone does not protect ownership today**. Additional factor found during review: several "missing file" observations traced to the holder releasing early due to a worker argument bug (fixed in the harness, not the product) — but the A3 steal persisted in the corrected harness through the L-2 race window, so L-3 stands as a lock-design defect, not only a harness artifact.

### L-4 (MEDIUM): Ownership is PID-only
Release checks `cur.pid === process.pid` (dete-lock.mjs:31) — no epoch/token. PID reuse by an unrelated process would pass the check if a stale file lingered; clock changes (Date.now() wall clock) distort staleness in both directions; host restart leaves stale files to the steal path.

### What held
- Ownership-checked release does not delete a foreign owner's file (A4 pass).
- Simultaneous *fresh* lock contention refuses cleanly (MP1/MP4 from Phase 2).
- Independent Python verifier detects the resulting chain corruption by name.

## Required fixes before any multi-process claim stronger than "cooperative"
1. **Fencing token:** monotonic epoch in lock file; every ledger append must present current epoch; ledger verifies epoch monotonicity (Python verifier checks it too). Stale-owner appends refuse.
2. **Atomic steal:** single-winner via `link()`/rename-exchange semantics proven under a 3-process race (repeated), or directory-based lock.
3. **Heartbeat without visibility windows:** in-place fd writes (done) **plus** contender re-reads pid+heartbeat twice across a poll interval before stealing (double-check), eliminating partial-read steals.
4. **Ownership identity beyond PID:** random holder token (128-bit) in lock file + ledger records carry it; release deletes only on token match (PID-reuse safe).

## Gate status
Lock correctness (multi-process): **NOT_VERIFIED — defects L-1..L-4 open**. Single-writer cooperative use on one host: VERIFIED (Phase 2). Distributed: NOT_BUILT.

## Phase 2.2 resolution (measured)
- L-1 **FIXED**: fencing via epoch+token re-validated inside every append; stale owner's resumed write throws `LOCK_LOST_FENCED`, chain stays valid (A1 ×2 runs).
- L-2 **FIXED**: claim-file single-winner takeover; A2 now yields exactly one winner (×2 runs).
- L-3 **FIXED**: live heartbeating holder no longer stolen (A3 REFUSED ×2 runs); double-check + in-place heartbeat.
- L-4 **FIXED**: token-based ownership (release + assertOwned compare tokens; PID informational only).
- Residual limits unchanged: host-local, cooperative-only, wall-clock staleness, no distributed lock.
