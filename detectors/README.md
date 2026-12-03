# CoreGuard Detectors — Eight Product Lines Map

**Status boundary:** All modules in `detectors/` are either **PROTOTYPE** (minimal deterministic logic with unit tests) or **PLANNED** (specification only). No external customer, partner, audit, production deployment, or banking integration is claimed.

| # | Product Line | Detector Status | Location / Scope |
|---|---|---|---|
| 1 | **CoreGuard Verify** | SPEC (`PROTOTYPE`) | [`spec/VER-1.md`](../spec/VER-1.md) — Verifiable Execution Receipt v1 |
| 2 | **CoreGuard Agent** | `PROTOTYPE` | [`detectors/agent-pay/index.js`](./agent-pay/index.js) — per-tx, daily, session limits, allowlist, fail-closed |
| 3 | **CoreGuard CrossBorder** | `PLANNED` | [`detectors/crossborder/SPEC.md`](./crossborder/SPEC.md) — instruction-to-settlement integrity |
| 4 | **CoreGuard RWA** | `PLANNED` | [`detectors/rwa/SPEC.md`](./rwa/SPEC.md) — mint/redeem & reserve-data invariants |
| 5 | **CoreGuard Lending** | `PROTOTYPE` + `PLANNED` | [`detectors/oracle/index.js`](./oracle/index.js) (oracle freshness/quorum/deviation) & [`detectors/lending/SPEC.md`](./lending/SPEC.md) |
| 6 | **CoreGuard Quantum & Identity** | `PROTOTYPE` | [`detectors/pqc-readiness/index.js`](./pqc-readiness/index.js) — lexical crypto inventory (Ed25519, ECDSA, secp256k1, RSA, ML-DSA/Dilithium) |
| 7 | **CoreGuard Chain** | `PLANNED` | [`detectors/chain/SPEC.md`](./chain/SPEC.md) — multi-chain upgrade & replay guards |
| 8 | **CoreGuard Intelligence** | `PLANNED` | [`detectors/intelligence/SPEC.md`](./intelligence/SPEC.md) — claim-vs-proof & anti-scam checks |

## Signal vs Noise

- **Signal (real engineering directions):** Post-quantum signatures & crypto-agility, x402 machine-to-machine payments, tokenized deposits, card tokenization, and selective-disclosure digital identity.
- **Noise (explicitly rejected as unverified):** "Energy Cubes" unified currency claims, unsourced "Quantum Protocol 30" narratives, and "robot war / counter reset" speculation are NOT product capabilities or evidence.
- **Target ecosystems, not integrations:** SWIFT, banks, and lending apps are target markets only. No SWIFT integration is claimed.
