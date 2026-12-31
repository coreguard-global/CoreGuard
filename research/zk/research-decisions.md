# CG-ZK/1 — Research Decision Log

**Status**: RESEARCH · **Parent**: [`spec/CG-ZK-1.md`](../../spec/CG-ZK-1.md)
**Format**: ADR-lite. Each decision has an id, a status, a ground, and what would reverse it. New decisions append; old ones are never rewritten — a reversed decision becomes `SUPERSEDED` with a pointer.

**Status vocabulary**: `PROPOSED` (open for review) · `ACCEPTED` (design ground, still research) · `OWNER-GATED` (needs an explicit owner decision) · `REJECTED` · `SUPERSEDED`.

---

## Group 1 — Protocol shape

### DEC-ZK-001 — Protocol, not a feature
**Status**: ACCEPTED · 2026-12-01
**Decision**: CG-ZK/1 is a protocol layer over the existing receipt/evidence stack (L0–L3), not an optional library bolted onto a receipt.
**Ground**: a privacy proof with no binding to a verified receipt proves nothing about an execution; the value is the binding, and the binding is protocol-shaped.
**Reversal**: if a real integrator needs a standalone proof of a single fact with no receipt, that is a different product and should not borrow this name.

### DEC-ZK-002 — Specification first, no fake implementation
**Status**: ACCEPTED · 2026-12-01
**Decision**: ship the specification, the envelope and the tests; do **not** ship a stub prover or a verifier that returns `true`.
**Ground**: a fake ZK implementation is worse than none — it converts an honest research gap into a silent false claim that survives review because tests pass.
**Reversal**: none. This one is structural.

### DEC-ZK-003 — Proof-system agnosticism via a versioned adapter
**Status**: ACCEPTED · 2026-12-01
**Decision**: no proving system is named in the protocol; a versioned adapter provides `verify()` and declares its setup model. Registry entries (`GROTH16`, `PLONK_HALO2`, `STARK`) are reserved names, all `NOT_BUILT`.
**Ground**: the choice cannot be made honestly before our own benchmark exists; and a protocol welded to one library is a protocol with a single point of failure.
**Reversal**: if a single system proves so dominant on our circuits that the adapter costs outweigh the flexibility — a decision that must be supported by measured rows, not opinion.

### DEC-ZK-004 — Three proof families are first-class
**Status**: ACCEPTED · 2026-12-01
**Decision**: PEV, PSL and PAA share one envelope, one domain, one gate, one disclosure policy; they differ only in circuit and witness class.
**Ground**: buyers ask three different questions ("was it authorized", "was it within limits", "was the agent allowed"), and answering one does not answer the others.
**Reversal**: none expected; new families append to the registry.

### DEC-ZK-005 — Three privacy modes, resolved by policy
**Status**: ACCEPTED · 2026-12-01
**Decision**: Selective / Full Private / Adaptive are promises, not strengths; the resolved disclosure set is digested into the envelope.
**Ground**: "adaptive" without a digested resolution is a promise nobody can audit.

### DEC-ZK-006 — Replay protection scope
**Status**: PROPOSED · 2026-12-01
**Decision under review**: whether a nonce/epoch registry is required at protocol level, or whether idempotency belongs to the verifier operator.
**Ground so far**: chain/receipt/version binding already kills cross-domain and cross-receipt replay; same-receipt resubmission to one verifier is an operational concern.
**Needed to close**: a real integrator's threat statement.

---

## Group 2 — Circuit and backend

### DEC-ZK-007 — First prototype backend choice
**Status**: PROPOSED · 2026-12-01
**Lean**: a transparent- or universal-setup system first, because ceremony risk is the only risk we cannot test away.
**Reversal**: our own benchmark showing Groth16-class verification is dramatically cheaper on Soroban/EVM while a publishable ceremony exists.

### DEC-ZK-008 — Trusted setup policy
**Status**: PROPOSED · 2026-12-01
**Rule proposed**: a system with a per-circuit trusted setup may not carry a claim above RESEARCH unless its ceremony transcript and participants are published.
**Ground**: TM-04 — subverted setup forges proofs no test can catch.

### DEC-ZK-009 — Independent verifier before any privacy claim
**Status**: ACCEPTED · 2026-12-01
**Decision**: a second, independent implementation must reproduce the verdict from public inputs alone before any claim above RESEARCH; divergence is HOLD.
**Ground**: Three Verifiers Rule already established in this repository for the JS/Rust split.

### DEC-ZK-010 — `evidenceRoot` requirement for PEV
**Status**: PROPOSED
**Question**: is L3 Merkle evidence mandatory for PEV, or optional per deployment?
**Trade-off**: mandatory ties ZK to the existing L3 layer (stronger story, bigger circuit); optional makes PEV usable without L3 (weaker evidence chain).

### DEC-ZK-011 — `periodId` representation in PSL
**Status**: PROPOSED
**Question**: raw window or hashed window?
**Trade-off**: a raw window leaks activity timing; a hashed window makes cross-period aggregation harder.

### DEC-ZK-012 — Revocation in PAA
**Status**: PROPOSED
**Question**: how to prove non-revocation or valid-membership without leaking which delegation is in use.
**Note**: classic set-membership problem; do not invent a scheme in a spec without a proof.

### DEC-ZK-013 — Nullifier placement
**Status**: PROPOSED
**Question**: protocol-level nullifier or per-deployment policy?
**Trade-off**: protocol-level gives replay safety by default but creates a global linkage key; per-deployment keeps linkage local but lets an integrator forget it.

---

## Group 3 — Disclosure policy

### DEC-ZK-020 — Jurisdiction dimension in v0.1
**Status**: PROPOSED
**Lean**: defer until a real deployment needs it; the policy shape already allows it.

### DEC-ZK-021 — Where denial records live
**Status**: PROPOSED
**Trade-off**: CoreGuard-side storage aids audit but creates a linkage surface; verifier-side storage avoids centralization but fragments the record.

### DEC-ZK-022 — Adaptive policy authority
**Status**: PROPOSED
**Question**: one owner policy with role rules, or a separate committee-approved policy for adaptive flows?

### DEC-ZK-023 — Policy rotation announcement
**Status**: PROPOSED
**Question**: how an old envelope is refused predictably when a policy rotates (it already fails `POLICY_MISMATCH`; the question is notice and grace).

---

## Group 4 — Claims discipline

### DEC-ZK-030 — Status table is part of the protocol
**Status**: ACCEPTED · 2026-12-01
**Decision**: every CG-ZK/1 document carries the SPECIFIED / IMPLEMENTED / TESTED / NOT IMPLEMENTED table, and no document may state a row more strongly than the repository can reproduce.
**Ground**: the fastest way to lose a technical audience is one overclaimed row.

### DEC-ZK-031 — No ecosystem claim without a counterparty
**Status**: ACCEPTED · 2026-12-01
**Decision**: no partnership, integration, pilot, audit or funding outcome may be stated for CG-ZK/1 until a counterparty exists and is named with consent.
**Ground**: this repository's claims registry has an `UNKNOWN` status for exactly this reason.

### DEC-ZK-032 — A scoped range backend ships before a general SNARK
**Status**: ACCEPTED · 2026-12-30
**Decision**: ship `SIGMA_RANGE_MODP14` — a transparent-setup Fiat-Shamir OR-proof over RFC 3526 MODP-14 — for ONE statement (`PRIVATE_SPENDING_LIMITS` / `spend <= limit` over 64-bit range) with its own circuit, prover, verifier and pinned verification key. Keep `GROTH16`, `PLONK_HALO2` and `STARK` `NOT_BUILT`; keep the envelope gate binding-only; keep protocol status `RESEARCH` and L4 not claimable. Publish the measured row even though it is judged `REJECT` (201074-byte proof, ~2.2 s prover and verifier p50 on the benchmark host, against pre-registered 4096 bytes and 100 ms).
**Ground**: a real, small, reproducible proof with named negative controls is worth more to a reviewer than three unbuilt names, and pre-registering thresholds means a REJECT result becomes the evidence for choosing a succinct system next instead of folklore.
**Not decided**: on-chain verification, recursive aggregation, the other two families, and any claim above RESEARCH — all still need an external cryptographic review.

---

## Open review requests

| For | Ask |
|---|---|
| cryptographers | attack DEC-ZK-007/008/012 before we spend on a prototype |
| Soroban / EVM engineers | is on-chain verification of the three families viable at our transaction sizes? |
| enterprise security reviewers | does the disclosure matrix in `spec/zk-privacy-modes.md` match how your audit actually works? |
| standards people | is the six-field domain sufficient for cross-chain domain separation in your reading? |

*End of decision log — RESEARCH. Nothing here authorizes an implementation claim.*
