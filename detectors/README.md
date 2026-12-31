# CoreGuard Detectors — Eight Product Lines Map

**Status boundary:** All modules in `detectors/` are either **PROTOTYPE** (minimal deterministic logic with unit tests) or **PLANNED** (specification only). No external customer, partner, audit, production deployment, or banking integration is claimed.

| # | Product Line | Detector Status | Location / Scope |
|---|---|---|---|
| 1 | **CoreGuard Verify** | SPEC (`PROTOTYPE`) | [`spec/VER-1.md`](../spec/VER-1.md) — Verifiable Execution Receipt v1 |
| 2 | **CoreGuard Agent** | `PROTOTYPE` | [`detectors/agent-pay/index.js`](./agent-pay/index.js) — per-tx, daily, session limits, allowlist, fail-closed |
| 3 | **CoreGuard CrossBorder** | `PROTOTYPE` | [`detectors/crossborder/index.js`](./crossborder/index.js) — instruction-to-settlement integrity (spec: [`SPEC.md`](./crossborder/SPEC.md)) |
| 4 | **CoreGuard RWA** | `PROTOTYPE` | [`detectors/rwa/index.js`](./rwa/index.js) — mint/redeem & reserve-data invariants (spec: [`SPEC.md`](./rwa/SPEC.md)) |
| 5 | **CoreGuard Lending** | `PROTOTYPE` | [`detectors/oracle/index.js`](./oracle/index.js) (oracle freshness/quorum/deviation) & [`detectors/lending/index.js`](./lending/index.js) (decision/disbursement, repayment, collateral) (spec: [`SPEC.md`](./lending/SPEC.md)) |
| 6 | **CoreGuard Quantum & Identity** | `PROTOTYPE` | [`detectors/pqc-readiness/index.js`](./pqc-readiness/index.js) — lexical crypto inventory (Ed25519, ECDSA, secp256k1, RSA, ML-DSA/Dilithium) |
| 7 | **CoreGuard Chain** | `PROTOTYPE` | [`detectors/chain/index.js`](./chain/index.js) — multi-chain adapter, replay & upgrade-timelock guards (spec: [`SPEC.md`](./chain/SPEC.md)) |
| 8 | **CoreGuard Intelligence** | `PROTOTYPE` | [`detectors/intelligence/index.js`](./intelligence/index.js) — claim-vs-proof source-host & primary-reference checks (spec: [`SPEC.md`](./intelligence/SPEC.md)) |

## Signal vs Noise

- **Signal (real engineering directions):** Post-quantum signatures & crypto-agility, x402 machine-to-machine payments, tokenized deposits, card tokenization, and selective-disclosure digital identity.
- **Noise (explicitly rejected as unverified):** "Energy Cubes" unified currency claims, unsourced "Quantum Protocol 30" narratives, and "robot war / counter reset" speculation are NOT product capabilities or evidence.
- **Target ecosystems, not integrations:** SWIFT, banks, and lending apps are target markets only. No SWIFT integration is claimed.
