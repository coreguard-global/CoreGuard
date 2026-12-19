# DETE — Durable Execution Trust Engine (prototype architecture)

## State machine
`CREATED → AUTHORIZED → RESERVED → EXECUTING → EXECUTED|FAILED|UNKNOWN → RECONCILE_REQUIRED → RECONCILED`
Terminal: EXECUTED, FAILED, RECONCILED. UNKNOWN can only go to RECONCILE_REQUIRED (never EXECUTED without evidence); RECONCILED requires explicit evidence + authorizer. RESERVED without outcome is treated as uncertain-effect on recovery (classified UNKNOWN) — never auto-retried.

## Durable reservation protocol
1. Compute fingerprint (canonical request digest) + authorization binding.
2. Append `reserve` record; `fsync(file)` + `fsync(dir)`; **read-back verify** the tail hash before returning ok.
3. Only then may the effect run.
4. Append `outcome` record (executed/failed/unknown) with fsync.

## Storage durability assumptions (explicit)
- Assumes POSIX append + fsync durability on the host filesystem; where fsync is a no-op the guarantee degrades to tamper-evidence (hash chain) only.
- Single-writer assumption: two handles interleaving appends breaks the chain visibly (tested; detected, not hidden). Multi-process safety needs file locking — NOT implemented.
- Hash chain: `sha256(DOMAIN\nseq\ntype\nprevHash\ncanonical(body))` — detects tampering/truncation/reorder; truncated tail = parseErrors>0 → chainOk=false.

## Exactly-once, honestly
- **At-most-once effect attempt** per opKey within one ledger: proven by reservation-before-effect + duplicate refusal across restarts (crash matrix).
- **Exactly-once across external systems: NOT claimed and not provable here.** Crash after effect → UNKNOWN; downstream must deduplicate by opKey (effectively-once only with downstream idempotency contract).
