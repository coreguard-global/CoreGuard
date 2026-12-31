# Known gaps — CG-ZK/1

**Protocol:** CG-ZK/1 · **Status:** RESEARCH · **zkClaim:** NONE · **proofBackend:** NOT_BUILT

This page is generated, not maintained. It answers one question before anyone else has to ask it: *what is missing, and what does it block?* Every row names its state — OPEN, PARTIAL or CLOSED — the evidence file and, when something was built, the artifact that closed it. A closed row stays listed: deleting a gap is how a gap becomes invisible.

## What the tree measured

- Boundary audit: **3109 files, 0 violations** (pinned in the state snapshot).
- Suite size the documents pin: **3430 tests**.
- Proof systems registered: **4** — **3** `NOT_BUILT`, every measurement `null`; **1** BUILT (`SIGMA_PSL_MODP14`) for scoped statements only, self-reviewed.
- Proof families specified: **3**; circuits: **1 partial** (PSL policy circuit for PRIVATE_SPENDING_LIMITS only).
- Claimable level: **L4 is RESEARCH and not claimable.** No envelope can raise a receipt to it.

## The gaps

| Gap | State | Missing | Blocks | Evidence | Artifact | Discuss |
|---|---|---|---|---|---|---|
| `GAP-CIRCUIT` | PARTIAL | A circuit for any of the three families | Every claim that a relation was proven rather than recorded | spec/zk-circuit-requirements-v0.1.md | `packages/zk-privacy/psl-policy-circuit.mjs` | #189 |
| `GAP-PROVER` | PARTIAL | A prover | Producing proof bytes at all | packages/zk-privacy/proof-systems.mjs | `packages/zk-privacy/psl-policy-circuit.mjs` | #189 |
| `GAP-VERIFIER` | PARTIAL | A verifier | Distinguishing a valid proof from an absent one | packages/zk-privacy/index.mjs | `packages/zk-privacy/psl-policy-circuit.mjs` | #184 |
| `GAP-SETUP` | PARTIAL | A verification key and any ceremony artifact | Any claim above RESEARCH for a trusted-setup system | spec/zk-proof-system-adapters.md | `packages/zk-privacy/psl-policy-circuit.mjs` | #189 |
| `GAP-BENCHMARK` | PARTIAL | Any measured proof size, prover time, verifier time or memory figure | Choosing between systems on evidence rather than folklore | research/zk/circuit-benchmark-plan.md | `research/zk/psl-policy-measurements.json` | #185 |
| `GAP-ONCHAIN` | PARTIAL | A deployed on-chain verification adapter for Soroban, EVM or Core DAO | On-chain settlement gated by a proof | spec/zk-proof-system-adapters.md | `contracts/CoreGuardRangeVerifier.sol` | #185 |
| `GAP-DISCLOSURE` | CLOSED | The disclosure policy engine | Resolving role × field × mode into a disclosure set at runtime | spec/zk-privacy-modes.md | `packages/zk-privacy/disclosure-policy.mjs` | #191 |
| `GAP-SECOND-IMPL` | CLOSED | A second, independent implementation of the binding layer | Treating a verdict as a cross-implementation fact | conformance/vectors.v0.1.json | `conformance/independent/python/cgzk_binding.py` | #184 |
| `GAP-TIMING` | PARTIAL | A pre-registered timing acceptance test and a side-channel resistance proof | Any statement about side-channel resistance | research/zk/privacy-leakage-analysis.md | `research/zk/psl-timing-sidechannel.json` | #192 |
| `GAP-AGGREGATION` | OPEN | Recursive aggregation of many operations into one short proof | Economic on-chain verification for high-volume agent traffic | research/zk/proof-system-comparison.md | — | #194 |
| `GAP-REVIEW` | OPEN | An independent cryptographic review | Any statement stronger than RESEARCH, whatever the code does | spec/zk-threat-model-v0.1.md | — | #187 |
| `GAP-API` | CLOSED | A production service surface | Integration without reading the module | packages/zk-privacy/service/api.mjs | `packages/zk-privacy/service/api.mjs` | #195 |

## What each gap is today, in one line

- **GAP-CIRCUIT** (PARTIAL) — PARTIAL: a PSL policy circuit exists for PRIVATE_SPENDING_LIMITS (spend <= limit with committed policy limit, in-circuit policy/receipt document commitments and 64-bit range/order) via SIGMA_PSL_MODP14; PRIVATE_EXECUTION_VERIFICATION and PRIVATE_AGENT_AUTHORIZATION still have no circuit.
- **GAP-PROVER** (PARTIAL) — PARTIAL: proveSpendingPolicy() produces real proofs for the one PSL statement; GROTH16, PLONK_HALO2 and STARK stay NOT_BUILT with null measurements.
- **GAP-VERIFIER** (PARTIAL) — PARTIAL: verifyPolicyProof() verifies the PSL policy proof with named refusals (including in-circuit policy/receipt document-commitment openings); the envelope gate stays binding-only (proofVerdict NOT_PROVEN) and does not consume the backend yet.
- **GAP-SETUP** (PARTIAL) — PARTIAL: the built PSL backend uses TRANSPARENT_SETUP with a pinned, hash-derived verification key (no ceremony secret exists); trusted-setup systems remain unbuilt.
- **GAP-BENCHMARK** (PARTIAL) — PARTIAL: measured for SIGMA_PSL_MODP14 on one host (30 runs) and judged REJECT against the pre-registered thresholds (proof size and verifier time over budget); a verifier breakdown (30 runs, same thresholds) measures fixed-base exponentiation as 52.0% of verifier p50 (390/777 modular exponentiations) and supports the DEC-ZK-035 next choice PLONK_HALO2 (NOT_BUILT); no candidate system is measured.
- **GAP-ONCHAIN** (PARTIAL) — PARTIAL: a self-reviewed EVM/Core DAO range verifier contract, parity fixture and Foundry tests exist locally and verify the existing SIGMA_PSL_MODP14 fixture; no verifier is deployed, no chain has been touched, statementDigest/policy binding is supplied by the caller, the full network adapter is NOT_BUILT, and local Foundry EVM gas (~2.23B) plus proof size (295,744 bytes) reject on-chain economic feasibility against the 300k gas / 4 KiB thresholds. GAP-REVIEW stays OPEN.
- **GAP-DISCLOSURE** (CLOSED) — CLOSED: resolveDisclosure() implements default-deny resolution, exact predicates, mode caps, jurisdiction tightening and recorded denials; contract tests in test/zk/disclosure-policy.test.mjs.
- **GAP-SECOND-IMPL** (CLOSED) — CLOSED: a clean-room Python 3 implementation (stdlib only) reproduces all 11 verify vectors and their digests; runner scripts/zk-independent-check.mjs, contract test test/zk/second-impl.test.mjs.
- **GAP-TIMING** (PARTIAL) — PARTIAL: prover/verifier wall-clock percentiles and an exploratory timing side-channel characterization exist for SIGMA_PSL_MODP14; the verifier is not claimed constant-time (failure-path timing is distinguishable and exploratory witness-class medians differ; n=5), and no side-channel resistance is claimed.
- **GAP-AGGREGATION** (OPEN) — Aggregation is an open research question with no design chosen; DEC-ZK-035 selects a PLONK/Halo2-class system as the next prototype candidate (NOT_BUILT), and its aggregation path is unmeasured.
- **GAP-REVIEW** (OPEN) — The threat model is published for attack; the built PSL backend is self-reviewed only. An internal pre-audit pass and an external review request package exist (docs/security/ZK-PSL-DISCLOSURE-REVIEW-PACKAGE.md), but no independent reviewer has been engaged and no third-party review has been performed.
- **GAP-API** (CLOSED) — CLOSED: reference HTTP surface with hashed bearer API keys (scopes, expiry, revocation), SQLite persistence with retention and subject deletion, per-key rate limits and auth-failure throttling; zkClaim stays NONE and proofBackend NOT_BUILT until independent review (GAP-REVIEW).

## Status counts

- OPEN: **2**
- PARTIAL: **7**
- CLOSED: **3**

## How this page stays true

The generator reads `docs/state-snapshot.json` and the proof-system registry, so the numbers above are measured rather than remembered. The page is checked for freshness on every run of the documentation contract: a stale page fails the build instead of quietly describing an older tree.

## What is deliberately not on this list

Partnerships, pilots, customers, audits and funding. Those are not gaps in the protocol, and listing them here would turn a technical page into a sales page. The scope statement in `spec/CG-ZK-1.md` is the only place those words belong, and only to say that none of them exists.

