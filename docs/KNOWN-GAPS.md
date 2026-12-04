# Known gaps — CG-ZK/1

**Protocol:** CG-ZK/1 · **Status:** RESEARCH · **zkClaim:** NONE · **proofBackend:** NOT_BUILT

This page is generated, not maintained. It answers one question before anyone else has to ask it: *what is missing, and what does it block?* Every row below is something this build does not do today, with the file that shows the absence.

## What the tree measured

- Boundary audit: **1930 files, 0 violations** (pinned in the state snapshot).
- Suite size the documents pin: **2502 tests**.
- Proof systems registered: **3**, all `NOT_BUILT`, every measurement `null`.
- Proof families specified: **3** (specification only; no circuit for any of them).
- Claimable level: **L4 is RESEARCH and not claimable.** No envelope can raise a receipt to it.

## The gaps

| Gap | Missing | Blocks | Evidence | Discuss |
|---|---|---|---|---|
| `GAP-CIRCUIT` | A circuit for any of the three families | Every claim that a relation was proven rather than recorded | spec/zk-circuit-requirements-v0.1.md | #189 |
| `GAP-PROVER` | A prover | Producing proof bytes at all | packages/zk-privacy/proof-systems.mjs | #189 |
| `GAP-VERIFIER` | A verifier | Distinguishing a valid proof from an absent one | packages/zk-privacy/index.mjs | #184 |
| `GAP-SETUP` | A verification key and any ceremony artifact | Any claim above RESEARCH for a trusted-setup system | spec/zk-proof-system-adapters.md | #189 |
| `GAP-BENCHMARK` | Any measured proof size, prover time, verifier time or memory figure | Choosing between systems on evidence rather than folklore | research/zk/circuit-benchmark-plan.md | #185 |
| `GAP-ONCHAIN` | An on-chain verification adapter for Soroban, EVM or Core DAO | On-chain settlement gated by a proof | spec/zk-proof-system-adapters.md | #185 |
| `GAP-DISCLOSURE` | The disclosure policy engine | Resolving role × field × mode into a disclosure set at runtime | spec/zk-privacy-modes.md | #191 |
| `GAP-SECOND-IMPL` | A second, independent implementation of the binding layer | Treating a verdict as a cross-implementation fact | conformance/vectors.v0.1.json | #184 |
| `GAP-TIMING` | Any timing measurement, and any timing harness run | Any statement about side-channel resistance | research/zk/privacy-leakage-analysis.md | #192 |
| `GAP-AGGREGATION` | Recursive aggregation of many operations into one short proof | Economic on-chain verification for high-volume agent traffic | research/zk/proof-system-comparison.md | #194 |
| `GAP-REVIEW` | An independent cryptographic review | Any statement stronger than RESEARCH, whatever the code does | spec/zk-threat-model-v0.1.md | #187 |
| `GAP-API` | A production service surface | Integration without reading the module | scripts/zk-api-stub.mjs | #195 |

## What each absence means, in one line

- **GAP-CIRCUIT** — The file states the constraint inventory only; no constraint system is implemented.
- **GAP-PROVER** — All three registered systems report NOT_BUILT with null measurements.
- **GAP-VERIFIER** — The gate returns proofVerdict NOT_PROVEN unconditionally; there is no verify path for bytes.
- **GAP-SETUP** — The setup model is described per system; no artifact exists.
- **GAP-BENCHMARK** — The plan and the pre-registration exist; both carry thresholds, neither carries a result.
- **GAP-ONCHAIN** — No verifier contract is deployed; no chain has been touched.
- **GAP-DISCLOSURE** — The matrix is specified; the resolver is not implemented. The envelope can only carry a sealed disclosure set.
- **GAP-SECOND-IMPL** — The corpus exists for a second implementation to consume; no second implementation exists yet.
- **GAP-TIMING** — Timing is declared NOT_MEASURED; with no prover, a timing claim would be fabricated.
- **GAP-AGGREGATION** — Aggregation is an open research question with no design chosen.
- **GAP-REVIEW** — The threat model is published for attack; no external review has been performed.
- **GAP-API** — The HTTP surface is a local stub with no persistence, no auth and no keys.

## How this page stays true

The generator reads `docs/state-snapshot.json` and the proof-system registry, so the numbers above are measured rather than remembered. The page is checked for freshness on every run of the documentation contract: a stale page fails the build instead of quietly describing an older tree.

## What is deliberately not on this list

Partnerships, pilots, customers, audits and funding. Those are not gaps in the protocol, and listing them here would turn a technical page into a sales page. The scope statement in `spec/CG-ZK-1.md` is the only place those words belong, and only to say that none of them exists.

