# CG-ZK/1 — Threat Model v0.1

**Status**: RESEARCH · **Protocol**: CG-ZK/1 · **Version**: 0.1 · **Date**: 2026-12-01
**Parent**: [`spec/CG-ZK-1.md`](CG-ZK-1.md) · **Terminology**: [`spec/zk-terminology.md`](zk-terminology.md)
**Boundary**: this document describes threats and required controls. It does **not** assert that any control is implemented today. The scoped PSL circuit, prover and verifier (`SIGMA_PSL_MODP14`, self-reviewed) exist for `PRIVATE_SPENDING_LIMITS` only; the other two families and the other three proof systems remain unbuilt. No independent review or side-channel resistance proof exists.

---

## 0. What this threat model protects (and what it does not)

Three different properties are in scope, and they are not interchangeable:

| Property | Question | In CG-ZK/1 it is satisfied by |
|---|---|---|
| **Privacy** | Who may learn which fact about this execution, under whose authority? | the disclosure policy + the public-input discipline + the privacy mode |
| **Confidentiality** | Are the underlying data kept secret at rest and in transit? | storage, transport and key management — **outside** the proof layer |
| **Zero knowledge** | Is the claim proven without revealing the witness? | a real circuit + prover + verifier — only for the scoped PSL statement (`SIGMA_PSL_MODP14`, self-reviewed); other families are **NOT IMPLEMENTED**, and no zero-knowledge claim (`zkClaim: NONE`) is made for this build |

A proof layer cannot make a leaky system confidential, and a confidential system does not become zero-knowledge by adding proofs. CG-ZK/1 therefore refuses to describe itself as "private" without naming which of the three it means, and refuses to describe a selective-disclosure proof as zero-knowledge.

---

## 1. Assets

| ID | Asset | Why it matters | Default exposure |
|---|---|---|---|
| A1 | Execution witness (amounts, counterparties, raw trace) | commercial strategy, personal data | private |
| A2 | Authorization material (mandate, delegation chain, principal identity) | authority, accountability | private, selectively disclosable |
| A3 | Policy parameters (limits, allow-lists, thresholds) | reveals risk appetite | private; hash public |
| A4 | Receipt commitment + policy hash | the public anchor everything binds to | public |
| A5 | Verification key / circuit version | soundness of the whole claim | public, pinned |
| A6 | Proof envelope metadata (who verified what, when) | correlation and linkage risk | controlled |
| A7 | Verdict records produced by verifiers | auditability vs linkage | controlled |

---

## 2. Adversaries

| ID | Adversary | Capability |
|---|---|---|
| T1 | Malicious prover | can craft arbitrary witness and proof bytes |
| T2 | Malicious verifier | can accept anything it likes, or learn more than authorized |
| T3 | Network observer | reads public inputs, envelopes, on-chain data, logs |
| T4 | Curious operator | has logs, error streams, metrics, storage |
| T5 | Replaying third party | can resubmit any envelope it has seen |
| T6 | Compromised dependency | controls a proving library, toolchain or setup ceremony |
| T7 | Policy author (insider) | can widen a limit or swap a circuit version |

---

## 3. Threats and required controls

Each threat carries the control that must exist **before** the corresponding claim may be made. "Implemented" is stated only where it is true today.

### TM-01 Unbound proof (the dominant real-world failure)
**Threat**: a mathematically valid proof, generated for *some* statement, is presented as proof about *this* receipt.
**Control**: the envelope binds `receipt_commitment`, `authorization_commitment`, `policy_hash`, `network_domain`, `protocol_version`, `circuit_version` and the verification-key id; verification pins every one of them; a mismatch is `INVALID`, never "probably fine".
**Status**: **implemented** at the envelope level (`verifyEnvelope`, `DOMAIN_MISMATCH` / `COMMITMENT_MISMATCH` / `POLICY_MISMATCH` / `CIRCUIT_VERSION_MISMATCH`). Proof-level binding for the scoped PSL family is **implemented** via in-circuit algebraic policy/receipt document commitments and Schnorr opening proofs (`pslcommit:`); proof-level binding for the other families remains **NOT IMPLEMENTED**.

### TM-02 Cross-chain and cross-context replay
**Threat**: a proof produced for Stellar/Soroban is accepted on Ethereum/EVM or Core DAO, or for another operation in the same chain.
**Control**: the domain digest covers `chainId`, `networkDomain`, `protocolVersion`, `policyHash`, `receiptCommitment`, `circuitVersion` under a domain-separated tag; the verifier pins the expected domain and refuses everything else. `chainId` alone is never treated as the domain.
**Status**: **implemented** at the envelope level; on-chain replay protection is **NOT IMPLEMENTED** (no adapter performs a write).

### TM-03 Verification-key / circuit-version substitution
**Threat**: a proof valid under a weaker circuit or a different verification key is accepted as if it were the audited one.
**Control**: `circuit_version` and the key id are public inputs and domain fields; the verifier pins them; a drifted value is `CIRCUIT_VERSION_MISMATCH`; adapter version drift breaks the envelope digest.
**Status**: **implemented** for pinning; key registry and ceremony accountability are **NOT IMPLEMENTED**.

### TM-04 Trusted-setup compromise
**Threat**: a per-circuit trusted setup (e.g. Groth16-style) is subverted, so false statements can be proven.
**Control**: the setup model is a declared property of the proof-system adapter; any system with a trusted setup must publish the ceremony, its transcript and the participants, or the circuit must not be used for a claim above RESEARCH.
**Status**: **NOT IMPLEMENTED** — this is a gate on choosing a system, recorded in `research/zk/research-decisions.md`.

### TM-05 Witness leakage through public inputs
**Threat**: the prover puts a real value into public inputs "for convenience", so the proof discloses what it was meant to hide.
**Control**: public-input hygiene — witness-class fields are only legal as commitments, hashes, digests, roots or ids; sealing refuses a violation, and the gate refuses a hand-built envelope that bypasses sealing.
**Status**: **implemented** at the envelope level (`PUBLIC_INPUTS_LEAK`); the scoped PSL prover emits commitment-only public inputs, while general circuit-level enforcement for other families is **NOT IMPLEMENTED**.

### TM-06 Witness leakage through logs, errors and metadata
**Threat**: the envelope is clean but the pipeline prints the witness in a log line, an error message, a stack trace, a metric label or a receipt field.
**Control**: a leak probe (`scanForWitnessLeak`) runs over every emittable surface in tests; errors carry codes and field names, never values; receipts carry commitments only.
**Status**: **tested** for envelope JSON, public inputs, error objects, verdict metadata and CLI stdout/stderr (`test/zk/leakage.test.mjs`). Log/metric pipelines of a future prover service are **NOT IMPLEMENTED**.

### TM-07 Timing and side-channel leakage
**Threat**: proof generation or verification time reveals properties of the witness (e.g. value ranges) even when the bytes are clean.
**Control**: constant-time verification is a requirement on the proof-system adapter; prover-side timing must be measured under a fixed harness with a documented jitter budget; no timing claim may be made before measurement exists.
**Status**: **TIMING: NOT_MEASURED** for side-channel resistance — an exploratory timing characterization exists in `research/zk/psl-timing-sidechannel.json`; failure-path timing and exploratory witness-class medians differ in that run (n=5, one host), the verifier is not claimed constant-time and no side-channel resistance claim is made. The requirement stays open.

### TM-08 Linkage and correlation
**Threat**: individually private proofs become a profile when correlated by verifier, time, envelope metadata or network origin.
**Control**: envelope metadata is minimal by default; verifier-side storage is scoped to the caller; no global proof registry is created; disclosure policy is evaluated per requester, per operation and per mode (Adaptive Privacy).
**Status**: **NOT IMPLEMENTED** (no verifier service exists). Design constraint recorded in `spec/zk-privacy-modes.md`.

### TM-09 Policy drift after proof generation
**Threat**: the policy is edited after the proof is produced, so the proof attests to a limit that no longer exists.
**Control**: `policy_hash` is a domain field and a public input; changing the policy changes the domain digest, so the old envelope no longer binds (`POLICY_MISMATCH`).
**Status**: **implemented** at the envelope level.

### TM-10 Unknown upgraded to VERIFIED
**Threat**: missing evidence (no backend, no benchmark, no conformance) is silently treated as success — the failure mode this repository refuses everywhere else.
**Control**: `proofVerdict` is always `NOT_PROVEN` while `proofBackend` is `NOT_BUILT`; `l4Verdict` is always `INCONCLUSIVE` with code `LEVEL_UNAVAILABLE`; the overall `verdict` has no `VERIFIED` value from the gate; L4 remains `RESEARCH` and **not claimable**.
**Status**: **implemented and tested** (negative control 9).

### TM-11 Prover/verifier collusion
**Threat**: the party that generates the proof also asserts its validity, so nothing is independently checked.
**Control**: the Three Verifiers Rule — an independent re-derivation must reproduce the verdict from public inputs and the envelope alone; divergence is HOLD, never reconciliation.
**Status**: **NOT IMPLEMENTED** for independent ZK verification — the only backend is the self-reviewed scoped PSL circuit, no independent verifier has reproduced it, and independent review remains `NOT_PERFORMED`; the rule itself is established practice in this repository (`spec/independent-verifier.md`).

### TM-12 Receipt/claim escalation
**Threat**: a successful envelope test is reported as "CoreGuard supports ZK", which is a false capability claim.
**Control**: every emitted result carries `zkClaim: "NONE"`, `proofBackend: "NOT_BUILT"`; the claims registry caps the ZK claim at RESEARCH; the published status table states the gap row by row.
**Status**: **implemented** in the emitted objects and the claim registry.

---

## 4. Out of scope (explicitly)

- Settlement correctness, market risk and strategy quality (CoreGuard answers "did execution conform to authorization", never "was this a good trade").
- Confidentiality of storage and transport (a separate control plane).
- Legal finality, KYC/AML status, or regulatory sufficiency of any disclosure.
- Any claim about post-quantum security: that is a property of a concrete hash/field instantiation, never of a family name.

---

## 5. Leakage test matrix (what must be proven before any privacy claim)

| Surface | Check | Status |
|---|---|---|
| Envelope JSON | no witness value in any field | tested |
| Public inputs | commitment-only shape, enforced twice | tested |
| Error objects / messages | codes and field names only, never values | tested |
| Verdict metadata | no witness value in any refusal record | tested |
| CLI stdout / stderr | sentinel scan over full report | tested |
| Receipts | commitments only | design rule, enforced by existing receipt semantics |
| Prover service logs / metrics | sentinel scan + redaction policy | NOT IMPLEMENTED (no service) |
| Timing | fixed harness + jitter budget | TIMING: NOT_MEASURED for resistance; exploratory characterization exists, no constant-time guarantee |

---

## 6. Residual risk statement

The envelope gate itself still consumes no circuit, prover or verifier, and the binding layer prevents a future integration from accepting a valid-but-unrelated proof. A scoped, self-reviewed PSL policy circuit (`SIGMA_PSL_MODP14`) now exists for `PRIVATE_SPENDING_LIMITS` only, so that proof layer can be attacked and a buggy or malicious circuit could in principle prove a false statement; the binding layer does not prevent that. Independent review is not performed (`GAP-REVIEW` stays OPEN), the measured benchmark row is `REJECT`, timing side-channel resistance is `NOT_MEASURED`, and no claim above `RESEARCH` or zero-knowledge claim (`zkClaim: NONE`) is made. Controls relevant to unbuilt systems and independent verification remain prerequisites, not follow-ups.

*End of CG-ZK/1 Threat Model v0.1 — RESEARCH.*
