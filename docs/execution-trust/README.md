# CoreGuard Execution Trust

**Independent Execution Trust Infrastructure** — a layer between an authorization decision and an execution outcome that verifies evidence, binds decisions to results, and keeps a log a third party can verify without trusting CoreGuard's servers.

> Verify Before Execution. Prove After Execution. Hold When Unknown.

Status of this package: **IMPLEMENTED as an offline reference package and test suite / NOT_DEPLOYED / NOT_BROADCAST**. It performs no network calls. An independent third-party security audit is **NOT_PERFORMED**.

## The five pillars

| Pillar | Question it answers | Reference implementation |
|---|---|---|
| 01 Decision Integrity | Is this execution authorized, and is the context still valid? | `createAuthorization`, `createExecutionRequest`, binding checks in `records.mjs` |
| 02 Execution Evidence | What proof shows what actually happened? | `createObservation`, signed proof-carrying records, `AtomicEvidenceLog` |
| 03 Recovery and Reconciliation | What happens when the outcome is unknown, interrupted or repeated? | `unknown.mjs`, `recoverAtomicLog`, `DistributedReplayFence` |
| 04 Independent Verification | Can another party re-verify without trusting CoreGuard? | `verifier.mjs`, `verify-cli.mjs`, `examples/execution-trust/verify-bundle.mjs` |
| 05 Commercial Assurance | How do these guarantees become a measurable pilot? | `scripts/execution-trust-pilot.mjs`, pilot package and evidence room docs |

## Products mapped to code

| Product | What it is here | Boundary |
|---|---|---|
| **CoreGuard Verify** | SDK and local API for authorization and pre-execution checks (`index.mjs`, `server.mjs`) | Local reference API; not a hosted service |
| **CoreGuard Evidence** | Signed proof-carrying records, atomic log, exportable bundle | Reference storage; no chain deployment |
| **CoreGuard Recovery** | UNKNOWN resolution engine, crash recovery, distributed replay fence | Offline reference semantics; not a consensus network |
| **CoreGuard Independent Verifier** | Standalone zero-dependency verifier and CLI | Offline verification only; `VERIFIED != SAFE` |

## Innovations implemented

- **A. Proof-Carrying Execution** — `AUTHORIZATION -> EXECUTION_REQUEST -> EXECUTION_OBSERVATION -> RESOLUTION`, all Ed25519-signed and digest-linked.
- **B. UNKNOWN Resolution Engine** — UNKNOWN stays `STILL_UNKNOWN` until distinct sources reach an explicit quorum; conflicting evidence is `CONTRADICTED`; timeouts never become success.
- **C. Independent Verifier** — a single-file verifier with no imports from `packages/` and no network access, plus the package verifier and CLI.
- **D. Trust Continuity** — hash-chained entries plus signed continuity checkpoints detect gaps, forks, rollback and truncation.
- **E. Execution Risk Benchmark** — deterministic offline scenarios for replay, stale authorization, unknown outcomes, conflicting evidence, crash recovery and tamper detection.

## Quick start (offline)

```text
$ node examples/execution-trust/demo.mjs
$ node examples/execution-trust/verify-bundle.mjs --bundle <bundle.json>
$ node scripts/execution-trust-pilot.mjs --case examples/execution-trust/pilot-case.json
$ node benchmarks/execution-risk/run.mjs --check
$ node scripts/execution-trust-proof.mjs --out var/execution-trust-proof
$ npm test
```

## Prepared pilot evidence package

The checked-in package at [pilot-evidence/README.md](pilot-evidence/README.md) is the complete offline output of the prepared accounts-payable payment-assurance reference case. It contains the signed bundle, the machine-readable and human-readable reports, three independent verification transcripts and a SHA-256 manifest. All 14 acceptance criteria pass on the bundled synthetic reference case; no customer data, customer pilot, payment, network call or audit is claimed.

For Foundry contract tests:

```text
$ forge test --match-path "test/contract/*"
```

## Honest boundaries

- `VERIFIED` means the evidence chain and its bindings are valid. It is **not** a safety claim and **not** a settlement claim.
- The HTTP server is a local reference shape bound to `127.0.0.1` by default. It is not a deployed public API.
- `DistributedReplayFence` demonstrates the consistency boundary across independent shard files. It is not a blockchain consensus deployment.
- The independent verifier checks the bundle and the supplied public key registry. Key custody, HSM integration and identity issuance are operational responsibilities outside this package.
- No independent security audit has been performed.

## Package map

- `packages/execution-trust/crypto.mjs` — canonical JSON, Ed25519, key rotation and revocation registry.
- `packages/execution-trust/records.mjs` — signed proof-carrying record constructors and binding validation.
- `packages/execution-trust/lock.mjs` — same-inode POSIX `flock` helper plus atomic directory fallback.
- `packages/execution-trust/atomic-log.mjs` — atomic validate+append, hash-chain verification, crash recovery.
- `packages/execution-trust/unknown.mjs` — UNKNOWN resolution and signed resolution records.
- `packages/execution-trust/verifier.mjs` — bundle, checkpoint and continuity verification.
- `packages/execution-trust/distributed-replay.mjs` — multi-shard replay fence with fail-closed divergence handling.
- `packages/execution-trust/engine.mjs` — engine joining records, log, resolution and export.
- `packages/execution-trust/server.mjs` — local API and dashboard.
- `implementations/python/execution_trust_flock.py` — persistent inode `flock` holder used by the atomic log.

## Related documents

- [ARCHITECTURE.md](ARCHITECTURE.md) — P0–P3 delivery map and component design.
- [TECHNICAL-PROOF-PACKAGE.md](TECHNICAL-PROOF-PACKAGE.md) — reproducible evidence and limits.
- [INDEPENDENT-VERIFICATION-KIT.md](INDEPENDENT-VERIFICATION-KIT.md) — how a third party verifies offline.
- [COMMERCIAL-PILOT-PACKAGE.md](COMMERCIAL-PILOT-PACKAGE.md) — bounded paid pilot shape and acceptance criteria.
- [pilot-evidence/README.md](pilot-evidence/README.md) — prepared pilot evidence package with bundle, reports and manifest.
- [INVESTOR-EVIDENCE-ROOM.md](INVESTOR-EVIDENCE-ROOM.md) — IP, architecture, progress, economics, roadmap and risks.
- [SECURITY-REVIEW.md](SECURITY-REVIEW.md) — internal threat model and open security work.
- [EXECUTIVE-BRIEF.md](EXECUTIVE-BRIEF.md) and [EXECUTIVE-BRIEF-ar.md](EXECUTIVE-BRIEF-ar.md) — one-page brief in English and Arabic.
