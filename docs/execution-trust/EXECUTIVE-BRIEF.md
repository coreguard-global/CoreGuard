# Execution Trust — Executive Brief

**What it is.** CoreGuard Execution Trust is an independent layer between an authorization decision and an execution outcome. It verifies that the decision and its context are valid before execution, records signed proof of what happened, keeps unknown outcomes explicitly UNKNOWN, and lets an outside party re-verify the evidence offline without trusting CoreGuard servers.

**Message.** Verify Before Execution. Prove After Execution. Hold When Unknown.

## What exists in this repository

- An offline reference package (`@coreguard/execution-trust`) with signed proof-carrying records: authorization, execution request, observation, UNKNOWN state and resolution.
- An atomic evidence log using a persistent same-inode POSIX `flock` (with atomic directory fallback), validate-plus-append under one cross-process lock, atomic file replacement, and crash recovery.
- An UNKNOWN resolution engine that never turns missing evidence or timeout into success; it requires an explicit quorum of distinct sources and flags disagreement as CONTRADICTED.
- A cryptographic authenticity layer with Ed25519 signatures and a key registry supporting rotation and revocation.
- Independent verification in three forms: package verifier, offline CLI and a standalone single-file verifier with no imports from CoreGuard packages.
- Trust continuity through hash-chained entries and signed checkpoints that detect gaps, forks, rollback and truncation.
- A distributed replay boundary across independent shard files that fails closed on divergence, duplicate or conflicting claims.
- A local HTTP API, dashboard, offline demonstration, deterministic execution-risk benchmark, commercial pilot runner and technical proof package builder.
- Foundry fuzz and invariant tests for `EvidenceRegistryV4` covering guards, exact fees and replay resistance; the contract remains source only and is not deployed.

## Products and commercial path

| Product | Customer problem | Current artifact |
|---|---|---|
| CoreGuard Verify | Check authorization and context before execution | SDK/engine and local API reference |
| CoreGuard Evidence | Produce auditable execution evidence | Signed records, atomic log and bundle export |
| CoreGuard Recovery | Handle UNKNOWN, interruption and repetition | Resolution engine, crash recovery and replay fence |
| CoreGuard Independent Verifier | Re-verify without trusting the vendor | Standalone offline verifier and CLI |
| Paid pilot | Prove value on one real flow | Bounded pilot package and offline acceptance runner |

The first commercial route is a fixed-fee, bounded pilot on one payment or AI-agent execution flow. The pilot measures unknown cases, replay attempts blocked, stale authorization blocked, tamper detection, bundle verifiability and reconciliation steps, then delivers a report the customer can check offline.

## Honest boundaries

- Status: **IMPLEMENTED as offline reference and tests / NOT_DEPLOYED / NOT_BROADCAST**.
- No network calls or transactions are performed by this package.
- No customer pilot has been executed yet; no revenue has been booked and no pricing is final.
- No independent third-party security audit has been performed.
- `VERIFIED` means the evidence chain and bindings are valid. It is not a safety, settlement or legal claim.
- The distributed replay implementation is a local shard-file consistency reference, not a deployed consensus network.

## Why it matters

Payment and agent operators face three recurring failures: a valid authorization arriving after it is stale, an execution whose outcome is unknown after a timeout or crash, and evidence that cannot be independently checked after an incident. Execution Trust addresses these with fail-closed semantics, explicit UNKNOWN handling and offline verification, so a technical reviewer or investor can inspect code, tests and reproducible results instead of relying on assertions.
