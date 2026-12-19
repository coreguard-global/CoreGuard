# Replay Protection & Concurrency Report

- **Duplicate key, same fingerprint:** refused (`DUPLICATE`) before and after restart — measured.
- **Duplicate key, different fingerprint:** refused (`CONFLICT_FINGERPRINT`) — measured.
- **Concurrent reservation (two handles, one file):** both may append; detection relies on chain verification at reopen (`chainOk=false` observed in test) — **single-writer assumption is explicit**; multi-process locking is NOT implemented and remains a production gap.
- **Replay after recovery:** reserved/unknown ops refuse re-reservation; reconciled ops are terminal.
- **Scope sentence (binding):** replay protection holds across restarts of one ledger file by one writer. It does not hold across hosts, files, or writers.
