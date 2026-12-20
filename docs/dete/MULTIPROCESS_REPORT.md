# Multi-Process Test Report (Phase 2 — real OS processes)

Harness: `scripts/dete-worker.mjs` (one process per run) + `dete-lock.mjs` (O_EXCL lock file with heartbeat + stale steal via atomic rename).

| Case | Result (measured) |
|---|---|
| MP1 two processes, same key, simultaneous | **exactly one `reserveOk:true`**; loser gets `DUPLICATE`; chain valid; 1 reserve record; scanner: confirmed_executed |
| MP2 six processes, distinct keys | 6/6 land; chain valid; 6 executed |
| MP3 same key, different fingerprints | winner lands; loser `CONFLICT_FINGERPRINT` |
| MP4 lock contention | contender throws `LockContentionError` within timeout; released lock re-acquirable; stale (backdated heartbeat) stolen race-safely |
| MP5 die-after-reserve (exit 42 holding lock) | after stale steal + reopen: op classified **unknown**; re-reserve refused (no dup effect) |

**Classification (honest):** the lock provides *cooperative single-writer prevention on one filesystem* — interleavings are now **prevented among lock-respecting writers**, not merely detected (contrast Phase 1). It is **not** a distributed lock: no network consensus, no protection against lock-ignoring writers, host-local only. Multi-process safety for cooperative writers on one host: **VERIFIED (prototype scope)**. Distributed multi-host: **NOT_BUILT**.
