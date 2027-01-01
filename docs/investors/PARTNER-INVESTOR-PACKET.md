# CoreGuard — Partner & Investor Packet

**Prepared:** 2026-12-31 · **Stage:** open-source prototype with mainnet execution evidence, no commercial pilots yet · **Contact:** CoreGuard maintainers, `github.com/coreguard-global/CoreGuard`

Start with the demos, then the benchmark, then the gaps. Every claim below names the file that proves it. `VERIFIED ≠ SAFE`.

## 1. At a glance

| Question | Current answer | Evidence |
|---|---|---|
| What is the product? | Independent execution trust layer: authorization firewall, execution verification and verifiable consent receipts. It sits beside wallets, payment rails and chains; it does not replace them. | [README](../../README.md) · [Positioning](../POSITIONING.md) |
| What is real today? | Stellar mainnet Soroban anchor and one owner-authorized gated DEX swap are executed/confirmed. Core DAO EvidenceRegistry V1 and V2 are live. The four-pillar demo and pilot evidence bundle verify offline. | [Evidence matrix](../EVIDENCE-MATRIX.md) · section 3 below |
| Engineering state | 3506 tests pass; boundary audit has `0` violations; exact pinned file count is in the snapshot. | [state-snapshot.json](../state-snapshot.json) |
| Commercial state | `$0` revenue, `0` paying customers, `0` signed pilots or partners, no third-party audit. The founder is solo. | [Investment readiness](COREGUARD-INVESTMENT-READINESS.md#6--current-limitations) |
| Funding status | `$150,000` requested, **not awarded**. Milestone-gated over four months. | [Investment readiness](COREGUARD-INVESTMENT-READINESS.md#8--funding-requirements) |

## 2. Demo artifacts to run or open

| Artifact | Command / path | What it actually shows | Boundary |
|---|---|---|---|
| Four-pillar offline demo | `npm run trust:demo` · [examples/execution-trust](../../examples/execution-trust/README.md) | PASS for a conforming envelope; named refusals (`XDR_BINDING_MISMATCH`, `RECEIPT_EXPIRED`, `BAD_DIGEST`); receipt digest `890fc4e2…9ebb64`; envelope SHA-256 `02ddf278…08f74f`. | Runs offline with no key and no chain call. It proves authorization and evidence integrity, **not execution**. |
| Pilot evidence package | `docs/execution-trust/pilot-evidence/` · verify with `node examples/execution-trust/verify-pilot-evidence.mjs --dir docs/execution-trust/pilot-evidence` | Returned `VALID_PILOT_EVIDENCE_PACKAGE` for case `cg-pilot-ap-payment-assurance-2026-01`; bundle `recordCount: 8`; head `sha256:11c3a710…82a396d`. | Synthetic reference case; no customer data, payment, broadcast or audit. Uses a public deterministic fixture signing key. |
| 90-second demo | `node submission/demo-90s/run-demo-90s.mjs` · [README](../../submission/demo-90s/README.md) | Recorded Core mainnet proof plus offline fail-closed checks: tampered target → `INVALID`; wrong caller → `NOT_PROVEN`; missing history → `UNVERIFIED`. | Stage 1 is recorded evidence. Stages 2–4 are synthetic offline demos. Live re-derivation is optional and read-only; it never broadcasts. |
| EVM/Core DAO range verifier | `test/contract/CoreGuardRangeVerifier.t.sol` · fixture `fixtures/zk/psl-parity-valid.bin` | The Solidity verifier accepts the existing `SIGMA_PSL_MODP14` parity proof; 8 Foundry tests reject tampered challenge, statement, commitment, response and malformed length. | Local Foundry EVM only; no deployment. Cost is rejected for on-chain use; see section 4. |

## 3. Mainnet evidence (real and re-derivable)

| Network | Artifact | What it records | Verify |
|---|---|---|---|
| Stellar mainnet | [stellar-soroban-commit-executed.json](../evidence/stellar-soroban-commit-executed.json) | Soroban anchor contract `CCKA2GYVILX7YZVSXGVIHOPNLTRBBF2SSWKBTQBIE7M67N5N2QMMXPSP`; first `commit()` tx `69044807410f65027c1227f4e525ad83f23a6cb1a2bb79790d82849c5dbc9fec`; ledger `65337373`. | `node scripts/stellar-soroban-commit-executed.mjs --verify` |
| Stellar mainnet | [stellar-dex-swap-executed.json](../evidence/stellar-dex-swap-executed.json) | Gated `pathPaymentStrictSend` swap: tx `ac2a7990b3387aab96b197c0c921d57756bd25d65ad0e75b93561ded640b9097`; ledger `65338112`; confirmed. | `node scripts/stellar-dex-swap-executed.mjs --verify` |
| Core DAO mainnet | [Evidence matrix](../EVIDENCE-MATRIX.md) · `scripts/verify-live.json` | EvidenceRegistry V1 `0x037dF08F2d43c5D03759279Fe35664f6AFf9EA6E`; V2 `0x66268a47e81b8f657798d7b5bbedc956df7b13fd` deployed and immutable. | Read the matrix row and `scripts/verify-live.json` |

**Boundary:** the execution record is real. The integration record is empty: every surface is `integration = NOT_BUILT`; no external project runs CoreGuard in production.

## 4. Benchmarks (measured, with verdicts)

| Benchmark | Result | Verdict and limit |
|---|---|---|
| Execution-risk correctness benchmark | `5/5` scenarios pass: replay/conflict, stale authorization, unknown outcome, crash recovery, tamper and rollback. Reference output: [results.json](../../benchmarks/execution-risk/results.json). | Deterministic offline reference run. No network call or deployment. It is not a throughput or vendor benchmark. |
| Agent-gate in-process timing | `2,000` samples: evaluate p50 `15 µs` / p95 `51 µs`; verify receipt p50 `317 µs` / p95 `850 µs`; issue receipt p50 `276 µs` / p95 `744 µs`. Source: [agent-gate-bench.json](../evidence/agent-gate-bench.json). | Single-thread, offline, in-process. Not deployed-service latency, chain confirmation or throughput. |
| `SIGMA_PSL_MODP14` policy proof | 30 runs on one host: proof `602,840` bytes; prover p50 `5,138.7 ms`; verifier p50 `5,254.1 ms` (p95 `6,522.5 ms`). Source: [psl-policy-measurements.json](../../research/zk/psl-policy-measurements.json). | **REJECT** against the pre-registered limits: proof size vs `4,096` bytes; verifier time vs `100 ms`. Prover time was inside `10,000 ms`. Self-reviewed only; protocol `RESEARCH`, `zkClaim = NONE`. |
| PSL verifier cost breakdown | 30 verifier runs: p50 `4,751.914 ms` / p95 `5,087.659 ms`; fixed-base exponentiation `390/777` modular exponentiations = `52.0%` of p50 (`H` `51.7%`, `G` `0.3%`); variable-base `46.7%`; inverse `1.1%`; other `0.3%`. Source: [psl-verifier-breakdown.json](../../research/zk/psl-verifier-breakdown.json). | Same pre-registered thresholds, no new threshold; judged **REJECT** on proof size `602,840` bytes and verifier time vs `100 ms`. Decision input for next prototype choice `PLONK_HALO2` (`GROTH16` comparator, `STARK` deferred); all `NOT_BUILT`. |
| EVM range verifier parity | Fixture `295,744` bytes; valid proof gas `2,232,923,944` on local Foundry EVM. Source: [CoreGuardRangeVerifier.t.sol](../../test/contract/CoreGuardRangeVerifier.t.sol) and [spec/zk-proof-system-adapters.md](../../spec/zk-proof-system-adapters.md). | **REJECT** against `4,096` bytes and `300,000` gas. This is a local parity result, not a testnet gas figure; no contract is deployed. |
| Timing side-channel characterization | 6 classes × 5 interleaved samples: refusal p50 `83.1–95.8 ms` for early checks vs `5,148.1 ms` at the last bit; valid witness-class p50 `5,155.49–5,439.114 ms` (zero-vs-one delta `283.624 ms`). Source: [psl-timing-sidechannel.json](../../research/zk/psl-timing-sidechannel.json). | Exploratory only: n=5, one host, no pre-registered side-channel threshold. The verifier is **not claimed constant-time**; no side-channel resistance claim. `GAP-TIMING` stays `PARTIAL`, `GAP-REVIEW` stays `OPEN`. |

Use these numbers as engineering evidence for the next R&D step, not as performance marketing.

## 5. Remaining gaps and what funding closes

| Gap | State today | What it blocks | Needed next |
|---|---|---|---|
| Independent review | `GAP-REVIEW` **OPEN**. No third-party cryptographic or security review is complete. | Any claim above `RESEARCH`; enterprise trust. | Fund the independent review and audit retainer. |
| On-chain ZK path | `GAP-ONCHAIN` **PARTIAL**. The EVM/Core DAO range verifier exists locally; gas and proof size are **REJECT**. `GAP-AGGREGATION` is **OPEN**. | On-chain settlement gated by a proof; high-volume use. | Cheaper proof system or aggregation, independent review, then a deployment decision. |
| ZK scope and timing | Only the PSL policy circuit exists (`GAP-CIRCUIT`, `GAP-PROVER`, `GAP-VERIFIER` partial); Groth16, PLONK/Halo2 and STARK are `NOT_BUILT`. `GAP-TIMING` is partial: an exploratory timing run exists (n=5, no side-channel resistance claim; failure-path timing and exploratory witness-class medians differ; no constant-time guarantee). | Broader privacy claims and timing-safety claims. | Build the missing circuits; run a pre-registered timing test and a constant-time implementation before any side-channel claim. |
| Commercial adoption | `0` external adopters, `0` signed pilots, `0` revenue; solo founder. | Product-market evidence. | A two-week scoped pilot with one partner flow and a published, reproducible artifact bundle. |
| Stellar production lane | Authorized `commit_authorized` lane is built and tested but **not deployed**. The live contract exposes only permissionless `commit`. No wallet integration; Pi is plan-only. | A production lane and wallet flow. | Deploy the authorized lane after review; build one wallet integration. |
| Core DAO registry | Live V2 is immutable and has the documented `receiptId = 0` overwrite caveat. The source fix is in V3, **not deployed**. | A full live fix. | Deploy a new contract after review; the live V2 cannot be edited. |

Full gap list and one-line detail: [KNOWN-GAPS.md](../KNOWN-GAPS.md).

## 6. Funding ask and follow-up path

**Ask:** `$150,000` requested, not awarded. Tranches: `$40,000` after M1; `$55,000` after M2; `$55,000` after M3 and M4. Budget lines: engineering `$84,000`; independent review `$18,000`; audit retainer `$12,000`; pilot support `$12,000`; infrastructure `$6,000`; legal `$6,000`; docs and DX `$6,000`; contingency `$6,000`.

**Two-week pilot offer:** one named partner engineer (about 4 hours per week), one payment or agent flow, the exact bytes and policy, and permission to publish reproducible results. Deliverable: a third-party-verifiable evidence bundle that the partner can re-run and check. Success signal: the partner reproduces the same PASS/REFUSE outcomes.

**First three things to send a partner:**

1. Run `npm run trust:demo` and inspect the named refusals.
2. Run `node examples/execution-trust/verify-pilot-evidence.mjs --dir docs/execution-trust/pilot-evidence` and read the bundle boundary.
3. Open [EVIDENCE-MATRIX.md](../EVIDENCE-MATRIX.md) and one mainnet evidence JSON from section 3.

## 7. Claims discipline

- Do not claim revenue, customers, signed partners, awarded funding, production readiness or a completed audit.
- `VERIFIED ≠ SAFE`: a valid receipt or evidence chain is not safety, settlement finality or a legal opinion.
- The ACP #328 external reproduction is a technical reproduction of an open kit by an outside team. It is not a commercial pilot, customer, partnership or endorsement.
- MCPRush and EgyptInnovate listings are directory/profile records. They are not funding awards, partnerships or audits.
- The ZK protocol stays `RESEARCH` with `zkClaim = NONE`; `GAP-REVIEW` stays **OPEN**.
