# Investor Evidence Room

This is a factual evidence room for CoreGuard Execution Trust. It separates what exists in the repository from what is planned or not performed. It is not a valuation, fundraising promise or safety guarantee.

## 1. What the company is building

**CoreGuard Execution Trust — Independent Execution Trust Infrastructure.**

A layer between an authorization decision and an execution outcome that:

- verifies that the decision and context are valid before execution;
- records signed, linked proof of what happened;
- keeps UNKNOWN outcomes as UNKNOWN until explicit evidence resolves them;
- lets an independent party re-verify the evidence without trusting CoreGuard's servers;
- turns these properties into measurable controls for payment and agent-execution assurance.

One-line product message: **Verify Before Execution. Prove After Execution. Hold When Unknown.**

## 2. Intellectual property and licensing

- Repository license: MIT for the repository code unless a specific file says otherwise.
- New package: `@coreguard/execution-trust` in `packages/execution-trust`.
- Core reusable assets in this work: proof-carrying record binding, P0 atomic/flock log pattern, UNKNOWN quorum resolution rules, standalone zero-import verifier, continuity checkpoints, distributed replay boundary model, and the deterministic risk benchmark.
- No patent filing, trademark registration or formal IP valuation has been performed. Any IP claim beyond copyright/license and the written specification should be treated as not assessed.

## 3. Architecture and product surfaces

| Layer | Implementation | Boundary |
|---|---|---|
| Cryptographic identity | Ed25519 records; key registry with rotation and revocation | No HSM/KMS or external identity issuer |
| Evidence records | Authorization, execution request, observation, UNKNOWN state, resolution | Reference schema `CG-ET/1` |
| Atomic log | Validate+append under same-inode flock; atomic replace; crash recovery | Local file storage reference |
| UNKNOWN resolution | Distinct-source quorum; conflict => CONTRADICTED | Pure decision engine; evidence sourcing is external |
| Independent verification | Package verifier, CLI, standalone zero-import script | Verifies bundle and supplied public keys |
| Trust continuity | Hash chain plus signed checkpoint; rollback/fork/truncation detection | External freshness pinning is a deployment responsibility |
| Distributed replay | Independent shard claims with fail-closed consistency rules | Local shard-file reference; not a consensus network |
| Product surface | SDK/engine, local HTTP API, dashboard, CLI, pilot runner, proof builder | Local reference; NOT_DEPLOYED |

## 4. Progress: implemented vs not performed

### Implemented in this repository

- Offline reference package with modules for crypto, records, locking, atomic log, UNKNOWN resolution, verification, distributed replay, engine, server and CLI.
- Automated Node tests covering ledger invariants, multi-process exclusion, same-inode flock, key rotation/revocation, proof binding, UNKNOWN logic, crash recovery, tamper and rollback rejection, standalone verifier parity, replay fence, API, dashboard, pilot runner, benchmark determinism and proof package hashing.
- Foundry fuzz and invariant tests for `EvidenceRegistryV4` covering guards, exact fees and replay resistance (contract source remains source-only, not deployed).
- Deterministic execution-risk benchmark with committed results.
- Offline demonstration and commercial pilot scenario runner.
- Complete prepared pilot evidence package at `docs/execution-trust/pilot-evidence/`: 14/14 acceptance criteria, signed bundle, three verifier transcripts and SHA-256 manifest for a synthetic accounts-payable payment-assurance reference case.
- Product, verification, security self-review and investor documents under `docs/execution-trust`.

### Not performed or not deployed

- No smart contract deployment, transaction broadcast or mainnet action.
- No published public API, hosted dashboard or SDK package release.
- No customer pilot and no customer outcome data.
- No independent third-party security audit or certification.
- No HSM/KMS integration, production key custody policy or organization identity proof.
- No distributed consensus network or multi-organization shard deployment.
- No revenue, signed customer contract or financing commitment.

## 5. Cost structure (planning assumptions, not incurred-cost statements)

Future cost drivers to operate the product commercially:

- security review and audit of the evidence, verifier and key-handling design;
- production key management (HSM/KMS), access control and monitoring;
- hosted API/evidence retention and backup operations if a customer does not run it offline;
- integration engineering for each pilot flow;
- compliance and legal review per customer jurisdiction.

Exact amounts depend on vendor choices, audit scope and customer requirements. This document does not claim any spend has been committed.

## 6. Revenue model (hypotheses, not booked revenue)

| Offering | Buyer | Proposed model | What must be true |
|---|---|---|---|
| CoreGuard Verify | Developer platform / agent platform | Subscription or usage-based API and SDK | Reusable integration and measurable value in one flow |
| CoreGuard Evidence | Enterprise assurance / audit teams | Per-evidence retention and audit export contract | Evidence retention and access controls fit customer policy |
| CoreGuard Recovery | Payment operations / risk teams | Operational module licence or managed service | Reconciliation workflow shortens handling of UNKNOWN/stuck operations |
| CoreGuard Independent Verifier | Auditors / counterparties | Enterprise licence or bundled assurance package | External party can run verification offline and trust key pinning |
| Paid pilot | One customer flow | Fixed-fee professional services engagement | Pilot reaches the written acceptance criteria |

No revenue has been booked and no pricing is final.

## 7. Roadmap and current status

| Phase | Scope | Current status |
|---|---|---|
| P0 | Atomic validate+append, same-inode flock, multi-process exclusion, full regression | IMPLEMENTED offline and tested; production hardening remains |
| P1 | UNKNOWN reconciliation, persistent recovery, cryptographic authenticity, independent verification | IMPLEMENTED offline and tested |
| P2 | Distributed replay boundary, security audit | Local shard reference IMPLEMENTED; external independent audit NOT_PERFORMED |
| P3 | Commercial packaging, SDK, API, dashboard | Offline product reference IMPLEMENTED; hosted packaging and customer pilots NOT_PERFORMED |

## 8. Risks and mitigations

| Risk | Why it matters | Current mitigation / next step |
|---|---|---|
| Claim inflation | Telling investors or customers that offline tests equal production safety or audit | Explicit `VERIFIED != SAFE` boundary, `NOT_DEPLOYED`/`NOT_PERFORMED` labels, honest failure reporting |
| Key custody gap | A valid signature does not prove who controls the key in production | Pilot requires customer-owned key policy; HSM/KMS integration is listed as next production step |
| Independent audit gap | Self-review does not replace external security review | `SECURITY-REVIEW.md` lists threats and open work; external audit is a planned cost, not a current claim |
| Distributed consistency gap | Shard files are not a consensus network | Fail-closed consistency boundary; no cross-organization deployment claimed |
| Single-flow pilot risk | One pilot is one data point, not adoption | Pilot acceptance criteria and no-go path are written; publish findings rather than hide them |
| Performance and operations risk | Reference code is not a load-tested hosting stack | Benchmark scope is explicitly offline; production load/operations proof remains future work |

## 9. Evidence index

- Package: `packages/execution-trust`
- Tests: `test/execution-trust`
- Foundry V4 fuzz/invariant tests: `test/contract/EvidenceRegistryV4.invariant.t.sol`
- Benchmark and committed results: `benchmarks/execution-risk/run.mjs`, `benchmarks/execution-risk/results.json`
- Demo: `examples/execution-trust/demo.mjs`
- Standalone verifier: `examples/execution-trust/verify-bundle.mjs`
- Pilot evidence verifier: `examples/execution-trust/verify-pilot-evidence.mjs`
- Prepared pilot evidence package: `docs/execution-trust/pilot-evidence/`
- Pilot runner: `scripts/execution-trust-pilot.mjs`, `examples/execution-trust/pilot-case.json`
- Proof builder: `scripts/execution-trust-proof.mjs`
- Architecture: `docs/execution-trust/ARCHITECTURE.md`
- Security self-review: `docs/execution-trust/SECURITY-REVIEW.md`
- Technical proof package: `docs/execution-trust/TECHNICAL-PROOF-PACKAGE.md`
- Pilot package: `docs/execution-trust/COMMERCIAL-PILOT-PACKAGE.md`
- Independent verification kit: `docs/execution-trust/INDEPENDENT-VERIFICATION-KIT.md`
