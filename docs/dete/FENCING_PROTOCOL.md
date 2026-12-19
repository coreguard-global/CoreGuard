# DETE Lock v3 — Fencing & Single-Winner Takeover (Phase 2.2 repair)

## Protocol
1. **Acquire (fresh):** exclusive `wx` create with `{token(128-bit random), epoch:0, pid, heartbeat}`.
2. **Contend:** re-read holder; if heartbeat fresh (≤ staleMs) wait until deadline → `LockContentionError`.
3. **Stale takeover (single-winner):** contenders race to create claim file `<lock>.claim-<displacedToken>` with `wx` — exactly one wins. Winner re-reads the lock (must still be the same stale token/heartbeat), unlinks it, `wx`-creates its own file at displaced-epoch+1, then re-reads and confirms its token is recorded. Losers loop as ordinary contenders.
4. **Heartbeat:** in-place overwrite via held fd (no rename window).
5. **Fencing at append:** every ledger mutation calls `lock.assertOwned()` *inside* `appendRecord`, immediately before the write; records carry `{epoch, holderToken}` inside the hash-chained body. A displaced owner's append throws `LockLostError` and writes nothing (L-1).
6. **Release:** delete only on token match (PID-reuse safe, L-5→fixed).

## Why v2 failed (measured, now history)
Rename-aside + recreate admitted two winners because the gap between rename and create let a second contender create first (A2: 2 winners; MP1: 2 winners). Claim-file serialization + post-create self-verification closes it: A1/A2/A3 green twice consecutively after the fix.

## Explicit limits (unchanged)
Host-local filesystem, cooperative writers only, wall-clock staleness. A lock-ignoring writer can still corrupt the ledger — detected (chain + Python verifier incl. epoch-monotonicity), not prevented. Distributed locking: NOT_BUILT. Exactly-once across external systems: NOT claimed (downstream idempotency required, measured Phase 2).
