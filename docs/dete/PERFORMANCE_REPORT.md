# Performance & Resource Report (this host only — no production claims)

Environment: Linux aarch64 container, Node v22.23.2, disk 100% used (91M free) — I/O timings carry that caveat.

| Operation | Measurement |
|---|---|
| reserve (append+fsync+readback) | ~6.1 ms/op median over 50 ops |
| recordOutcome (append+fsync) | ~5.3 ms/op over 50 ops |
| Reopen + full chain scan (100 records) | ~3 ms |
| Lock contention poll | 25 ms intervals; stale-steal immediate on expiry |
| Ledger growth | ~350 bytes/record (100 records = 35 KB) |
| Restart cycles in tests | dozens of openLedger() reopens, all chain-valid |

No load, concurrency-throughput, or large-ledger claims are made. fsync cost dominates and is filesystem-dependent by definition.
