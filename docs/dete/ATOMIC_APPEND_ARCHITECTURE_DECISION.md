# DETE Atomic Append — Architecture Decision (Phase 2.4, design-only)

## Critical questions (answered from code + measured behavior)
1. **Can takeover occur after assertOwned but before append? YES.** `appendRecord` (dete.mjs:81-100) validates, then serializes, then writes — three separate steps with no OS-held exclusion across them. A stealer completing takeover in that window admits one stale append (detectable via epoch regression; Phase 2.3 §1).
2. **Can an old owner write after losing ownership? YES** — exactly that window, plus any append by a lock-ignoring writer. Prevented only for a displaced owner whose *next* append re-validates.
3. **What mechanism prevents that write?** Nothing in the current design; fencing makes it *detectable and bounded*, not prevented.
4. **Crash while holding sync?** Current file-lock design: lock file persists; recovery is stale-takeover (heartbeat expiry) — measured CB3. Risk: two live writers if the holder is merely slow (CG-VXI-style pause), bounded by fencing detection.
5. **Recover without two valid writers?** Only if takeover+validation+append share one OS-held critical section (below).
6. **OS vs application guarantees:** OS provides atomic create/rename/link/fsync and process-kill cleanup of *open file descriptions* (flock). Application provides epoch/token policy. Current design uses none of the OS exclusion primitives across the append.
7. **Only detectable after the fact:** stale-owner appends in the check→write window; lock-ignoring writers; epoch regression is verifier-visible, never self-healing.

## Option comparison

| Criterion | 1. OS lock held across validate+append (`flock`/`lockf` on ledger fd) | 2. Single-writer daemon (serialized request queue) | 3. Transactional/conditional store (CAS backend) |
|---|---|---|---|
| Stale-owner write prevented? | **YES** — kernel serializes; displaced fd's append either blocks or fails after lock loss is re-checked under lock; takeover cannot complete mid-append without the lock | **YES** — only daemon appends; epoch issues move to IPC auth | **YES if backend conditional writes are atomic** (e.g. compare-and-swap on tail hash) |
| Validate+append one protected op? | **YES** — same critical section, kernel-enforced | YES — single-threaded queue | YES — conditional commit |
| Simultaneous stale takeover | Kernel grants one holder; others queue/refuse; no claim-file race | Daemon restart = new epoch; old daemon must be dead/partitioned (split-brain if merely paused) | Backend decides; fencing token checked by store |
| Crash during append | Partial write possible → torn tail record; recovery truncates at last valid hash (detectable) | Daemon crash identical; clients get timeouts → UNKNOWN | Backend transaction aborts (backend-dependent) |
| SIGKILL/host restart | Kernel releases flock on fd close/death; host restart clears locks; ledger replay via hash chain | Daemon restart recovers from ledger; lock irrelevant | Backend durability per its model |
| Non-cooperative writers | **Still excluded if they don't take flock? No** — flock is advisory; ignorant writers bypass. Prevention holds only for lock-respecting writers | **YES by construction** if ledger file is daemon-private (permissions) — strongest boundary | Backend enforces for all writers reaching it |
| Scalability | One host, one ledger, serialized appends (fsync-bound ~ms each) | IPC overhead; daemon is a SPOF to operate | Best scaling, highest infra cost |
| Operational complexity | Low (no new processes) | Medium (supervision, IPC protocol, auth) | High (new dependency/store — **not authorized/available here**) |
| Independent verification | Python verifier unchanged (epoch checks already catch races) | Same + daemon provenance in records | Same + backend receipts |
| Portability | flock semantics POSIX-strong; Windows LockFileEx differs (no Windows verification in this env) | Most portable logically; IPC varies | Backend+fs dependent |

## Recommendation: Option 1 (OS lock held across the append), with daemon (2) as the documented upgrade path
- Wrap the *entire* validate→serialize→append→fsync sequence in an OS-level exclusive lock on the ledger file descriptor (`flock` via a small native-free approach: Node has no stdlib flock — implement via `openSync` + `flock` through a tiny FFI-free trick is **not** available; honest options: (a) vendor a minimal flock helper process/binary built from C in-tree (no npm deps), or (b) use `lockf` semantics via Python-sidecar lock holder — operationally uglier). **This build constraint is the key trade-off to flag to the founder:** pure-Node stdlib cannot take an flock; the current file-lock approximates it and leaves the measured window.
- Interim hardening without new primitives (still not atomic, strictly better): re-validate ownership **after** write+fsync and treat mismatch as a poisoned append (quarantine + reopen-verify before returning success) — converts silent stale writes into loud failures.
- Option 3 rejected for this phase: requires a storage dependency (disk floor + approval), disproportionate to the prototype goal.
- Option 2 deferred: strongest boundary (also stops non-cooperative writers via file permissions) but adds a supervised daemon — recommended only if multi-process writers become a real deployment shape.

## State-transition & crash-recovery (target design)
```
FREE ──flock──▶ HELD(epoch n) ──validate+append+fsync──▶ HELD(n) ──release──▶ FREE
holder dies ──kernel releases──▶ FREE ──next acquirer epoch n+1──▶ HELD(n+1)
stale in-flight append (pre-fix) ──▶ poisoned tail ──▶ quarantine: truncate to last hash-valid seq, classify UNKNOWN, reconcile by evidence only
```
Crash before append: nothing durable. During append: torn tail → recovery truncates at last valid hash, op = UNKNOWN. After fsync: durable; return-after-fsync crash = outcome present, caller may have missed the ack → reconciliation by opKey, never blind retry.

## Proposed adversarial tests (for the implementation approval)
Re-run A1–A4 + MP1–MP5 + CB1–CB5 against the flock design; add: steal-during-append race (pause between validate and write via injected delay), holder SIGKILL mid-append (torn tail), two-daemon split-brain simulation (Option 2 only), epoch-regression forgery vs Python verifier, restart-storm (50× kill/reacquire, epoch monotonicity asserted).

## Migration
Ledger format unchanged (`epoch`/`holderToken` already in the hash body); only the synchronization boundary moves. Existing ledgers remain verifiable by both verifiers.

## Labels
Current protocol (Phase 2.2/2.3): **PARTIALLY_VERIFIED**, stale-owner prevention **NOT_VERIFIED** (detection VERIFIED). Option 1 as designed: **NOT_BUILT** pending founder approval + flock mechanism decision. Distributed locking / external exactly-once: **NOT_BUILT, not claimed**.
