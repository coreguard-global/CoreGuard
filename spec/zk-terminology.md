# CG-ZK/1 — Terminology and Claim Vocabulary v0.1

**Status**: RESEARCH · **Parent**: [`spec/CG-ZK-1.md`](CG-ZK-1.md)

Three words are used interchangeably in this market, and that sloppiness is how buyers get misled. CG-ZK/1 fixes the vocabulary and refuses synonyms.

---

## 1. The three properties

| Term | Definition | Guarantee type | What it does **not** give you |
|---|---|---|---|
| **Privacy** | Control over *which facts about an execution are disclosed, to whom, under whose authority.* | policy + protocol design | it does not make data secret at rest; it does not hide what a chain publishes |
| **Confidentiality** | The *secrecy of the underlying data* in storage, transit and access control. | encryption, key management, access policy | it does not prove anything about correctness, and it does not stop a legitimate holder from disclosing |
| **Zero knowledge** | A proof that a statement is true *without revealing the witness*, under a specific proof system's soundness and zero-knowledge guarantees. | cryptography (circuit + prover + verifier) | it does not prove the statement is *meaningful* (an unbound proof is valid and useless); it does not hide metadata or timing |

A system can be confidential without being private (everything encrypted, but the operator reads it). It can be private by policy without being confidential (fields withheld, but stored in the clear). It can be zero-knowledge without being either (a proof over a leaky public-input set). **CG-ZK/1 requires all three to be named separately, every time.**

---

## 2. Protocol terms

| Term | Meaning in CG-ZK/1 | Not to be confused with |
|---|---|---|
| **Receipt commitment** | the public anchor a CoreGuard receipt produces (L0–L2) | a proof; a transaction hash |
| **Authorization commitment** | the digest of the mandate/policy that authorized the operation | the policy text itself |
| **Policy hash** | the exact policy version a claim is about; part of the domain | a policy *result* |
| **Execution commitment** | the digest over the execution evidence the receipt attests | raw trace |
| **Proof family** | one of PEV / PSL / PAA — *what* is being proven | a proof system |
| **Proof system** | the proving technology (Groth16, PLONK/Halo2, STARK-based, future) | a proof family |
| **Privacy mode** | Selective / Full Private / Adaptive — *how much* is disclosed | a security level |
| **Envelope** | the canonical, digested container: family, mode, system, domain, public inputs, proof bytes | the proof itself |
| **Domain** | the six-field binding set (`chainId`, `networkDomain`, `protocolVersion`, `policyHash`, `receiptCommitment`, `circuitVersion`) | a chain id alone |
| **Binding** | the property that an envelope is inert outside its exact receipt/domain/version | soundness of the proof |
| **Public inputs** | values the verifier sees and the circuit constrains | disclosures (a subset of the envelope, role-scoped) |
| **Witness** | private values the prover knows and the verifier must not learn | public inputs (a common and costly confusion) |
| **Disclosure set** | the role-scoped facts a policy authorizes revealing | public inputs (a superset relationship, not identity) |

---

## 3. Verdict vocabulary (closed set)

| Verdict | Meaning | When it may be emitted |
|---|---|---|
| `VERIFIED` | the named checks passed at the named level | never for the aggregate ZK verdict today |
| `INVALID` | a contradiction: a binding, digest or pin does not hold | any failed check |
| `NOT_PROVEN` | nothing contradicted, but nothing was proven either | bound envelope with no backend |
| `INCONCLUSIVE` | the level cannot be established with available evidence | L4 claimed without a backend (`LEVEL_UNAVAILABLE`) |

Missing evidence is never `VERIFIED`. A contradiction is never downgraded to `NOT_PROVEN`.

---

## 4. Language rules for documents, decks and posts

**Allowed**

- "CG-ZK/1 is a research protocol for privacy-preserving execution verification."
- "The proof envelope and commitment binding are implemented and tested."
- "The envelope gate consumes no circuit, prover or verifier; a scoped, self-reviewed PSL policy circuit exists for `PRIVATE_SPENDING_LIMITS` only; L4 is not claimable."
- "The protocol is proof-system agnostic: Groth16, PLONK/Halo2 and STARK-based systems are reserved names, not capabilities."

**Not allowed**

- "CoreGuard supports zero-knowledge proofs." (no independent review; only a scoped self-reviewed PSL backend exists and `zkClaim` is `NONE`)
- "Private execution" as a present-tense capability. (research only)
- "Confidential" used as a synonym for "zero-knowledge".
- "Quantum-resistant ZK" without naming the concrete hash/field instantiation.
- Any proof-size, prover-time, verifier-time or memory number that was not measured by us.
- "Partnership", "integration", "pilot" or "audit" for any ZK counterparty. (none exists)

---

## 5. Why this file exists

Because the cheapest way to lose a technical audience is to use three cryptographic words as if they were one. The discipline is also a commercial asset: a buyer who sees `privacy`, `confidentiality` and `zero knowledge` separated correctly knows the vendor will not oversell the next feature either.

*End of Terminology v0.1 — RESEARCH.*
