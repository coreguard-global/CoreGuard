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
| 04 Independent Verification | Can another party re-verify without trusting CoreGuard? | `verifier.mjs`, `verify-cli.mjs`, `timestamps.mjs`, `examples/execution-trust/verify-bundle.mjs` |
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
- **D. Trust Continuity** — hash-chained entries plus signed continuity checkpoints detect gaps, forks, rollback and truncation. Distributed trusted timestamps (`timestamps.mjs`) add threshold witness receipts over the checkpoint digest.
- **E. Execution Risk Benchmark** — deterministic offline scenarios for replay, stale authorization, unknown outcomes, conflicting evidence, crash recovery and tamper detection.

## Quick start (offline)

```text
$ node examples/execution-trust/demo.mjs
$ node examples/execution-trust/verify-bundle.mjs --bundle <bundle.json> [--require-timestamp]
$ node scripts/execution-trust-pilot.mjs --case examples/execution-trust/pilot-case.json
$ node benchmarks/execution-risk/run.mjs --check
$ node scripts/execution-trust-proof.mjs --out var/execution-trust-proof
$ npm test
```

## Comparative pilot (CORE-SHIELD-002)

The offline synthetic comparative pilot at [CORE-SHIELD-002-Pilot/README.md](../../CORE-SHIELD-002-Pilot/README.md) compares a transparent synthetic BeyondGlobal-style baseline (merchant assertion + approval checklist) against the CoreGuard-augmented arm on 76 frozen scenarios across CS-008, CS-001, CS-002, CS-003/004, CS-005 and retained controls CS-006/007/009. The reference expected verdicts are CoreGuard-authored synthetic inputs; a real joint pilot requires BeyondGlobal/0XCON to author and freeze its own expected table. No package was sent or published externally, and production remains HOLD.

Re-run and verify offline:

```text
$ node examples/execution-trust-comparative-pilot/run-pilot.mjs
$ node examples/execution-trust-comparative-pilot/verify-package.mjs CORE-SHIELD-002-Pilot
$ node --test test/integrations/execution-trust-comparative-pilot.test.mjs
```

Replacing the synthetic expected verdicts with a client-owned frozen table (BeyondGlobal/0XCON): see [BEYONDGLOBAL-0XCON-REPLACEMENT-PROCEDURE.md](BEYONDGLOBAL-0XCON-REPLACEMENT-PROCEDURE.md).

## Prepared pilot evidence package

The checked-in package at [pilot-evidence/README.md](pilot-evidence/README.md) is the complete offline output of the prepared accounts-payable payment-assurance reference case. It contains the signed bundle, the machine-readable and human-readable reports, three independent verification transcripts and a SHA-256 manifest. All 14 acceptance criteria pass on the bundled synthetic reference case; no customer data, customer pilot, payment, network call or audit is claimed.

For Foundry contract tests:

```text
$ forge test --match-path "test/contract/*"
```

## AIGov review record and Key Management & Resilience Reference v0.1

- [AIGov Reference Integration — Independent Review Record](AIGOV-REFERENCE-INTEGRATION.md) records the maintainer-reviewed synthetic reference merged in `AIGovDev/aigov-integrations#18`: the request, the independent rerun, the malformed-signature `TypeError` defect and its fix, the package link and the exact claim limits (synthetic/local; not runtime integration, endorsement or production).
- [Key Management & Resilience Reference v0.1](../../examples/key-management-resilience/README.md) is the next local stage: provider interface, local encrypted-keystore provider, envelope encryption, signing service, rotation/revocation, replay across restart and processes, state/clock failure injection, independent readback and a two-region simulation with a fail-closed gateway. It is **not** a production HSM/KMS or production multi-region HA.
- [Multi-Region Resilience Simulation v0.1](../../examples/multi-region-resilience/README.md) is the track 2 local stage: three simulated regions on one host with quorum commit, epoch-based failover, stale-leader fencing, partition and split-brain rejection, backup digest verification, restore and catch-up, plus tests and an independent verifier. It is **not** a consensus protocol, real multi-region deployment or production HA.

## Honest boundaries

- `VERIFIED` means the evidence chain and its bindings are valid. It is **not** a safety claim and **not** a settlement claim.
- The HTTP server is a local reference shape bound to `127.0.0.1` by default. It is not a deployed public API.
- `DistributedReplayFence` demonstrates the consistency boundary across independent shard files. It is not a blockchain consensus deployment.
- The independent verifier checks the bundle and the supplied public key registry. Key custody, HSM integration and identity issuance are operational responsibilities outside this package.
- Distributed timestamps are an offline threshold-witness reference. No public witness network or transparency log is operated; a verifier should pin the witness registry externally.
- No independent security audit has been performed.

## Package map

- `packages/execution-trust/crypto.mjs` — canonical JSON, Ed25519, key rotation and revocation registry.
- `packages/execution-trust/records.mjs` — signed proof-carrying record constructors and binding validation.
- `packages/execution-trust/lock.mjs` — same-inode POSIX `flock` helper plus atomic directory fallback.
- `packages/execution-trust/atomic-log.mjs` — atomic validate+append, hash-chain verification, crash recovery.
- `packages/execution-trust/unknown.mjs` — UNKNOWN resolution and signed resolution records.
- `packages/execution-trust/verifier.mjs` — bundle, checkpoint and continuity verification.
- `packages/execution-trust/distributed-replay.mjs` — multi-shard replay fence with fail-closed divergence handling.
- `packages/execution-trust/timestamps.mjs` — threshold witness registry, timestamp proofs and fail-closed verification.
- `packages/execution-trust/engine.mjs` — engine joining records, log, resolution and export.
- `packages/execution-trust/server.mjs` — local API and dashboard.
- `implementations/python/execution_trust_flock.py` — persistent inode `flock` holder used by the atomic log.

## Related documents

- [ARCHITECTURE.md](ARCHITECTURE.md) — P0–P3 delivery map and component design.
- [TECHNICAL-PROOF-PACKAGE.md](TECHNICAL-PROOF-PACKAGE.md) — reproducible evidence and limits.
- [INDEPENDENT-VERIFICATION-KIT.md](INDEPENDENT-VERIFICATION-KIT.md) — how a third party verifies offline.
- [DISTRIBUTED-TIMESTAMPS.md](DISTRIBUTED-TIMESTAMPS.md) — witness threshold timestamp proofs and CLI flags.
- [COMMERCIAL-PILOT-PACKAGE.md](COMMERCIAL-PILOT-PACKAGE.md) — bounded paid pilot shape and acceptance criteria.
- [PILOT-ASSUMPTIONS.md](PILOT-ASSUMPTIONS.md) — replay, observer, authority, settlement-evidence and trust-anchor assumptions for the CORE-SHIELD-001 conditional pilot, with an offline check.
- [../EXECUTION-ASSURANCE.md](../EXECUTION-ASSURANCE.md) — signed decision-to-execution reference bundle with external trust anchor, HOLD/expiry/replay adversarial suite, and gap map.
- [pilot-evidence/README.md](pilot-evidence/README.md) — prepared pilot evidence package with bundle, reports and manifest.
- [INVESTOR-EVIDENCE-ROOM.md](INVESTOR-EVIDENCE-ROOM.md) — IP, architecture, progress, economics, roadmap and risks.
- [SECURITY-REVIEW.md](SECURITY-REVIEW.md) — internal threat model and open security work.
- [EXECUTIVE-BRIEF.md](EXECUTIVE-BRIEF.md) and [EXECUTIVE-BRIEF-ar.md](EXECUTIVE-BRIEF-ar.md) — one-page brief in English and Arabic.
# CORE-SHIELD-001 remediation

This note maps each finding in the BeyondGlobal / 0XCON CORE-SHIELD-001
assessment (baseline `8bd98d739f909d014850eeaf3b564c1f01188d18`) to the
code change that addresses it. It does not claim a new independent
assessment. Findings stay open until an assessor re-tests a new pinned
revision.

## CS-008 — settlement evidence completeness (defect, release-blocking)

File: `packages/x402/delivery-recovery.mjs`

- Added the mandatory evidence profile `DR_SETTLEMENT_EVIDENCE_FIELDS`:
  `chainId`, `txHash`, `eventIndex`, `finalizedHeight`, `observedTipHeight`,
  `asset`, `payee`, `amountAtomic`, `payer`, `credentialDigest`.
  `authorizationNonce` is also required when the record commits one.
- `settlementCheck` (DR5) now classifies every required field:
  - absent, `null`, or empty string -> `NOT_RUN`, with `missingFields` named
    on the check, so the overall status becomes `PARTIAL`, never `VERIFIED`;
  - malformed type or shape -> `FAIL`, overall `REJECTED`;
  - present but different -> `FAIL`, overall `REJECTED`;
  - only a complete, matching profile reaches `PASS`.
- DR5 reports `provenance: "NOT_EVALUATED"`. Cold-check provenance is not
  established by this module and is not implied by `VERIFIED`.

Observed outcomes after the fix (synthetic CS-008A..E inputs):

| Case | Before | After |
| --- | --- | --- |
| A complete matching evidence | VERIFIED, DR5 PASS | VERIFIED, DR5 PASS |
| B no evidence (`null`) | PARTIAL, DR5 NOT_RUN | PARTIAL, DR5 NOT_RUN |
| C empty object | VERIFIED, DR5 PASS | PARTIAL, DR5 NOT_RUN |
| D transaction hash only | VERIFIED, DR5 PASS | PARTIAL, DR5 NOT_RUN |
| E conflicting amount | REJECTED, DR5 FAIL | REJECTED, DR5 FAIL |

## CS-001 — source labels are not independent attestations

File: `packages/execution-trust/unknown.mjs`

- `resolveUnknown` accepts `trustedSources` (provisioned observer names).
  Candidates outside the registry are ignored with
  `CANDIDATE_SOURCE_UNTRUSTED` and cannot count toward quorum.
- Result adds `sourceIndependence` (`CALLER_PROVISIONED_REGISTRY` or
  `UNVERIFIED_SOURCE_LABELS`) and `distinctReceipts`. Callers that require
  independent observers should HOLD when the field is unverified.

## CS-002 — replay protection depends on surviving state

File: `packages/execution-trust/distributed-replay.mjs`

- `new DistributedReplayFence(shards, { anchorPath })` keeps a separately
  stored, monotonic copy of every accepted claim.
- With an anchor, complete shard loss or rollback returns `INCONSISTENT`
  (`STATE_ROLLBACK`), shard claims unknown to the anchor return
  `INCONSISTENT` (`ANCHOR_ROLLBACK`), and `repair` refuses to replicate a
  claim the anchor never recorded. Execution stays disallowed until the
  state is reconciled out of band.
- Without `anchorPath` the previous behaviour is unchanged. Production
  integrations must set it on storage that does not fail with the shards.

## CS-003 / CS-004 — continuity and supplied trust roots

Files: `packages/execution-trust/verifier.mjs`,
`examples/execution-trust/verify-bundle.mjs`

- `verifyContinuity` without a checkpoint now returns `ok: false` and
  `CONTINUITY_CHECKPOINT_REQUIRED`; it reports `checked: false` and never
  verified continuity.
- `verifyBundle(bundle, { trustedKeyRegistry, requireTrustedRegistry })`
  accepts caller-pinned trust roots. Every bundle key must match a pinned
  key id and public key; missing or revoked pins fail with
  `TRUSTED_KEY_MISMATCH` / `TRUSTED_KEY_REVOKED`. The checks add
  `trustAnchor`.

## CS-005 — cross-role independence

File: `packages/hold-lifecycle/policy-authority.mjs`

- Policy snapshots accept `requireIndependentRoles: true`.
  `evaluateHoldDecisions(..., { requireIndependentRoles })` can force it
  for existing snapshots.
- When required, one actor cannot hold OWNER and BACKUP seats
  (`ROLE_ACTOR_REUSED`) and one public key fingerprint cannot serve two
  seats, even under different actor or key ids (`ROLE_KEY_REUSED`). The
  result is HOLD with `ROLE_INDEPENDENCE_VIOLATION`.
- The flag is off by default so existing policies keep their behaviour;
  policies that intend independent principals must set it.

## Tests

Assertions for every fix were added to the existing reference tests
(`test/execution-trust/core.test.mjs`,
`test/integrations/hold-policy-authority.test.mjs`,
`test/integrations/x402-delivery-recovery.test.mjs`) without changing the
pinned test count. Pilot evidence in `docs/execution-trust/pilot-evidence`
was regenerated to include the new `trustAnchor` check.

## Still open by design

- Chain provenance, finality witnesses, HSM/KMS custody, multi-host
  durability, and a comparative baseline pilot are outside this change.
- No claim of production approval, certification, or payment safety is
  made or implied.
