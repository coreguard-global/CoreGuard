# CG-ZK/1 — Privacy-Preserving Execution Verification Protocol

**Protocol**: CG-ZK/1 · **Version**: 0.1 · **Status**: **RESEARCH** · **Date**: 2026-12-01
**Parent**: CGEP/1 · **Predecessors**: [`spec/privacy-model.md`](privacy-model.md), [`spec/verification-levels.md`](verification-levels.md), [`spec/execution-receipt.md`](execution-receipt.md), [`spec/independent-verifier.md`](independent-verifier.md)
**Implementation**: [`packages/zk-privacy/`](../packages/zk-privacy/) — envelope + binding only

> **Prove the truth. Reveal nothing unnecessary. Claim nothing unproven.**

---

## 0. Status of this protocol (read this before the vision)

CG-ZK/1 is a **specification-first** protocol. The repository is explicit about which parts exist:

| Element | Status | Where |
|---|---|---|
| Protocol specification | **SPECIFIED** | this document and its children |
| Proof envelope (canonical form + digest) | **IMPLEMENTED** | `packages/zk-privacy/index.mjs` |
| Commitment / policy / domain binding | **IMPLEMENTED** | same module, `verifyEnvelope` |
| Negative controls + leakage tests | **TESTED** | `test/zk/` |
| Proof-system adapter contract | **SPECIFIED** · 3 reserved names `NOT_BUILT`; scoped `SIGMA_RANGE_MODP14` implemented | `spec/zk-proof-system-adapters.md` |
| Real ZK circuit | **PARTIAL** — 64-bit range circuit for `PRIVATE_SPENDING_LIMITS` only; other two families **NOT IMPLEMENTED** | `packages/zk-privacy/sigma-range.mjs` |
| Real prover | **PARTIAL** — prover for the range statement only; other families **NOT IMPLEMENTED** | `packages/zk-privacy/sigma-range.mjs` |
| Real verifier | **PARTIAL** — verifier for the range statement only; the envelope gate stays binding-only | `packages/zk-privacy/sigma-range.mjs` |
| Benchmarks / conformance vectors | **PARTIAL** — range backend measured (judged `REJECT` on proof size and verifier time); other systems unmeasured | `research/zk/sigma-range-measurements.json` |
| Verification level L4 | **RESEARCH · NOT CLAIMABLE** | `scripts/ladder/verification-levels.mjs` |

Two consequences, stated once and enforced everywhere:

1. **No result of this protocol can claim zero-knowledge today.** Every envelope-gate result carries `zkClaim: "NONE"` and `proofBackend: "NOT_BUILT"`, and the aggregate verdict has no `VERIFIED` value at all. The scoped range backend (`SIGMA_RANGE_MODP14`) verifies one statement (`spend <= limit`) with its own verifier; it is self-reviewed only, does not raise the protocol claim level, and is not consumed by the envelope gate.
2. **A correct envelope is not a privacy proof.** It proves that a claim is *bound* to one receipt, one authorization, one policy version, one chain domain and one circuit version. It proves nothing about whether the claim is true.

---

## 1. The problem

An AI agent moves money under a mandate. The enterprise must be able to demonstrate that:

- every operation stayed inside the authorized scope;
- the spend never crossed the committed limit;
- the beneficiary was inside the approved policy;
- the execution happened on the intended network;
- the execution matched the authorization that was granted;
- the agent's authority was real and properly delegated.

…**without** publishing the amounts, the counterparties, the wallet identities, the mandate contents or the internal strategy.

Today's options force a bad trade: publish everything (and leak the business), or publish nothing (and ask for trust). CG-ZK/1 exists to remove that trade — but only once a real proof backend exists. Until then it removes a different, cheaper and more common failure: **the unbound proof**.

---

## 2. Where CG-ZK/1 sits in the CoreGuard trust stack

```text
L0 — Authorization commitment      What was authorized?              (implemented)
L1 — Chain-confirmed receipt       Did it happen on chain?           (implemented)
L2 — Deterministic replay          Does execution match authorization? (implemented)
L3 — Merkle evidence               Prove one leaf, disclose one part  (implemented)
L4 — CG-ZK/1                       Prove compliance, reveal nothing   (RESEARCH)
        │
        └── envelope + binding (implemented) ──► proof backend (absent)
```

Four layers, one direction of trust:

- **Authorization layer** — what the agent was allowed to do.
- **Execution verification layer** — whether execution matched that authorization (L2 replay is the oracle here, not ZK).
- **CG-ZK/1 privacy & proof layer** — whether compliance can be proven without exposing private detail.
- **Independent verification & network adapters** — whether a second party can reproduce the verdict, on Stellar, on EVM, elsewhere.

**Hard rule**: CG-ZK/1 never replaces L2 and never upgrades unverified data into fact. A proof must bind to a receipt that CoreGuard already verified, to a policy that exists, and to a circuit version that is pinned. ZK is a disclosure-reduction layer over verified evidence — not a substitute for evidence.

---

## 3. Three proof families (first-class protocol components, not products)

Every envelope names exactly one family. There is no default; an unnamed family is refused.

| Family | Question it answers | What it proves | What it must not reveal |
|---|---|---|---|
| **PEV** — Private Execution Verification | Did execution conform to the granted authorization? | the committed execution fields satisfy the committed authorization | amounts, counterparty, wallet identity, raw trace |
| **PSL** — Private Spending Limits | Did the spend stay inside the committed policy limit? | `spend ≤ limit` under the committed policy | the amount, the limit value, budget composition |
| **PAA** — Private Agent Authorization | Was this agent authorized, through a valid delegation chain? | a valid delegation chain reaches this agent for this scope | principal and agent identity, delegation contents |

All three share one envelope, one domain model, one verification gate and one disclosure policy. They differ only in circuit and witness class — which is exactly why adding a fourth family later is a registry entry plus a circuit, not a protocol redesign.

---

## 4. Three privacy modes (different promises, not three strengths)

| Mode | Promise | What it explicitly cannot do |
|---|---|---|
| **Selective Privacy** | disclose the minimum set a named role needs; prove the rest | hide fields the network publishes for settlement |
| **Full Private Execution** | hide the whole witness from everyone but the proving party | hide settlement facts, or prove properties the circuit does not encode |
| **Adaptive Privacy** | pick the mode per role, per operation, per verifier | grant a disclosure the policy engine never authorized |

A deployment may mix modes: Selective for an accountant, Full Private for a counterparty, Adaptive for a regulator-facing flow. The mode is a declared property of the envelope (`privacyMode`), so a verifier can never misread a selective disclosure as a zero-knowledge one.

---

## 5. Proof-system agnosticism

CG-ZK/1 does not choose a proving system in the protocol. A proving system is an **adapter** behind a versioned contract:

```text
Groth16        ─┐
PLONK / Halo2  ─┼─►  ProofSystemAdapter (versioned)  ─►  CG-ZK/1 envelope
STARK-based    ─┤      id · adapterVersion · setupModel
future systems ─┘      proofEncoding · publicInputEncoding
                       verificationKeyId · verify(proof, publicInputs, vk)
```

The registry today contains three names, each `NOT_BUILT`, each with `measurements: null`. That is the honest state: a name reserved is not a capability. See [`spec/zk-proof-system-adapters.md`](zk-proof-system-adapters.md) and the comparison in `research/zk/proof-system-comparison.md`.

Why this matters commercially: the enterprise decision "which proving system" is deferred without deferring the integration. A partner can build against CG-ZK/1 envelopes today and swap the backend when the research concludes.

---

## 6. Cross-chain domain separation

An envelope is valid for **one** domain and no other. The domain is six fields, all mandatory, none defaulted:

| Field | Purpose |
|---|---|
| `chainId` | numeric or named chain reference (never inferred) |
| `networkDomain` | e.g. `stellar:soroban`, `evm:ethereum`, `core-dao:mainnet` |
| `protocolVersion` | the receipt protocol version the claim is made under |
| `policyHash` | the exact policy version the proof is about |
| `receiptCommitment` | the exact receipt the proof is about |
| `circuitVersion` | the exact circuit and verification key generation |

They are hashed under a domain-separated tag into `domainDigest`. A proof produced for Stellar/Soroban and presented on Ethereum/EVM or Core DAO is `INVALID/DOMAIN_MISMATCH` — not "probably fine". The same rule kills replay across operations inside one chain, because `receiptCommitment` is part of the domain.

**What Full Private cannot hide**: settlement facts the ledger publishes (amount, parties, timestamp), the fact that *some* transaction occurred, and any property the circuit does not encode. A protocol that promises otherwise is lying to its buyer. This is stated in every mode table and in the threat model (TM-02, TM-08).

---

## 7. The privacy policy intelligence engine (deterministic, not AI)

An engine that decides *who may see what*. It is a policy evaluation, not a model:

- **Inputs**: requesting role, operation, proof family, privacy mode, owner policy, jurisdictional constraints.
- **Output**: an allowed-disclosure set (field + form: raw, range proof, commitment, predicate) and a required public-input set.
- **Compiled into**: the envelope's `publicInputs` and `disclosures` (which are inside the envelope digest, so a disclosed set cannot be widened after sealing).

Example resolution for one operation:

| Role | Sees | Does not see |
|---|---|---|
| Owner | full amount, counterparty | — |
| Accountant | "within limit" predicate + policy hash | amount, counterparty |
| Auditor | authorization binding + execution binding | amount, identity |
| Network | settlement fields the chain requires | policy internals, mandate |
| CoreGuard | commitments and verdicts | raw witness |

Because the engine is deterministic and its output is digested into the envelope, two parties can independently recompute *what was authorized to be disclosed*. That is the auditability property a regulator conversation actually needs — and it does not require a prover.

---

## 8. Verification rules (normative)

A verifier MUST, in this order, and MUST stop at the first failure:

1. **Envelope integrity** — recompute the envelope digest; any edit is `INVALID/ENVELOPE_INVALID`.
2. **Protocol pin** — `protocol` and `protocolVersion` must be the pinned ones.
3. **Family and mode registration** — an unregistered family or mode is `INVALID`; no defaults.
4. **Proof-system registration and adapter conformance** — unregistered is `INVALID`; registered-but-not-conforming means no proof can be accepted.
5. **Domain recomputation** — the six domain fields must reproduce `domainDigest`.
6. **Public-input hygiene and binding** — witness-class fields are illegal, and `publicInputsDigest` must recompute.
7. **Identity pins** — every expectation supplied (chain, domain, receipt, policy, circuit version, protocol version, family, system, mode) must match exactly.
8. **Proof evaluation** — only if a conforming adapter exists. Otherwise the proof verdict is `NOT_PROVEN`.

A verifier MUST NOT:

- accept an envelope it cannot bind;
- treat a proof object as evidence when no conforming verifier produced it;
- emit `VERIFIED` for the aggregate verdict while the proof backend is absent;
- upgrade a receipt to L4 on the strength of an envelope;
- log, echo or persist a witness value in any refusal record.

---

## 9. Failure semantics (fail-closed, closed vocabulary)

| Code | Meaning | Aggregate verdict |
|---|---|---|
| `ENVELOPE_INVALID` | digest does not recompute, required field missing | `INVALID` |
| `PROTOCOL_MISMATCH` / `PROTOCOL_VERSION_MISMATCH` | wrong protocol or version | `INVALID` |
| `FAMILY_UNKNOWN` / `PRIVACY_MODE_UNKNOWN` / `PROOF_SYSTEM_UNKNOWN` | unregistered component | `INVALID` |
| `DOMAIN_INVALID` | domain under-specified or digest does not recompute | `INVALID` |
| `DOMAIN_MISMATCH` | envelope is for another chain/domain | `INVALID` |
| `COMMITMENT_MISMATCH` | envelope is for another receipt | `INVALID` |
| `POLICY_MISMATCH` | envelope is for another policy version | `INVALID` |
| `CIRCUIT_VERSION_MISMATCH` | envelope is for another circuit/key generation | `INVALID` |
| `PUBLIC_INPUTS_MISMATCH` / `PUBLIC_INPUTS_LEAK` | public inputs altered or carry witness data | `INVALID` |
| `PROOF_BACKEND_ABSENT` | bound, but nothing can evaluate the proof | `NOT_PROVEN` |
| `LEVEL_UNAVAILABLE` | L4 claimed without a backend | `INCONCLUSIVE` (L4) |

The aggregate verdict domain is **`{INVALID, NOT_PROVEN}`** while the backend is absent. `VERIFIED` is reserved for a future in which a conforming adapter, an audited circuit and conformance vectors exist — and even then it will mean "bound and proven for the committed claim", never "safe".

---

## 10. Lifecycle

```text
AUTHORIZE ─► EXECUTE ─► RECEIPT (L2 replayed) ─► ENVELOPE (seal)
                                                     │
                              ┌──────────────────────┴──────────────────┐
                              ▼                                         ▼
                     VERIFY BINDING (today)                  PROVE (when a backend exists)
                     INVALID | NOT_PROVEN                    NOT_PROVEN | (future) proven
```

A proof is never generated before the receipt exists. A proof never travels without its envelope. An envelope never travels without its domain.

---

## 11. Non-claims (binding)

CG-ZK/1 v0.1 does **not** claim, and no downstream document may claim on its behalf:

- that CoreGuard supports zero-knowledge proofs;
- that any privacy guarantee is achieved cryptographically;
- that any proof size, prover time, verifier time, memory cost or setup cost has been measured;
- that L4 is claimable, or that any receipt can be L4;
- that any network adapter performs a write, a settlement or an anchor;
- any partnership, integration, customer, pilot, audit or funding outcome;
- post-quantum security of any kind.

The only claimable statements are the four rows marked IMPLEMENTED/TESTED in §0, and only through the commands named in this repository.

---

## 12. Reading order

1. [`spec/zk-terminology.md`](zk-terminology.md) — privacy ≠ confidentiality ≠ zero knowledge.
2. [`spec/zk-proof-envelope-v0.1.md`](zk-proof-envelope-v0.1.md) — the wire object.
3. [`spec/zk-public-private-inputs-v0.1.md`](zk-public-private-inputs-v0.1.md) — what may be public, per family.
4. [`spec/zk-circuit-requirements-v0.1.md`](zk-circuit-requirements-v0.1.md) — what a circuit must satisfy before it may be used.
5. [`spec/zk-threat-model-v0.1.md`](zk-threat-model-v0.1.md) — the attacks and their controls.
6. [`spec/zk-proof-system-adapters.md`](zk-proof-system-adapters.md) — the proving-system seam.
7. [`spec/zk-privacy-modes.md`](zk-privacy-modes.md) — the disclosure matrix per role.
8. `research/zk/` — prior art, comparison, leakage analysis, benchmark plan, decisions.

*End of CG-ZK/1 v0.1 — RESEARCH · NOT CLAIMABLE.*
