# CG-ZK/1 — Circuit Requirements v0.1

**Status**: SPECIFIED — one partial circuit exists (`SIGMA_RANGE_MODP14`: 64-bit range for `PRIVATE_SPENDING_LIMITS` only, self-reviewed; no independent review, no claim above RESEARCH) · **Parent**: [`spec/CG-ZK-1.md`](CG-ZK-1.md)
**Inputs**: [`spec/zk-public-private-inputs-v0.1.md`](zk-public-private-inputs-v0.1.md) · **Threats**: [`spec/zk-threat-model-v0.1.md`](zk-threat-model-v0.1.md)

A circuit is the only component that can turn CG-ZK/1 from a binding protocol into a privacy protocol. This document states the requirements a circuit must satisfy **before** any claim above RESEARCH is allowed. The checklist below is not fully satisfied by any circuit today: the scoped range backend meets the structural and negative-control tests it ships with, but its independent review is still open and the other two families have no circuit.

---

## 0. The rule that governs everything else

> A proof proves exactly what the circuit constrains — nothing more. Auditing the proving library is not auditing the circuit, and a correct library over a wrong circuit yields confidently false claims.

Therefore: **circuit review is a release gate**, not a code review comment. A circuit may be used only with (a) a written constraint inventory, (b) a reviewer independent of its author, and (c) a negative-control suite that fails when a constraint is removed.

---

## 1. Structure requirements

| ID | Requirement | Why |
|---|---|---|
| CR-01 | One circuit per (family, claim predicate); no multi-purpose circuit | a shared circuit makes one predicate's bug everyone's bug |
| CR-02 | Deterministic witness layout, versioned with `circuitVersion` | a layout change silently changes the statement |
| CR-03 | Every public output bound to a public input by a constraint | unbound output = attacker-chosen value |
| CR-04 | Domain fields constrained **inside** the circuit | envelope-only binding is bypassable by a re-targeted proof |
| CR-05 | No dead constraint: every constraint is reachable from a public output | unreachable constraints give false assurance |
| CR-06 | Constraint count and public-input count published per version | reviewability; also the only way to detect a silent growth |

## 2. Soundness requirements

| ID | Requirement | Why |
|---|---|---|
| CS-01 | Range-check every compared value to the field modulus | overflow is the classic forged-comparison |
| CS-02 | Comparisons are exact: `≤` never implemented as `<` | one-character claim inflation |
| CS-03 | No unconstrained hint values | a prover-chosen free variable is a forged witness |
| CS-04 | Hash preimage constraints match the canonical encoding used outside | two encodings = two statements |
| CS-05 | Commitment openings constrained to the committed digest | otherwise the "bound" value is decorative |
| CS-06 | Malicious-prover test: an attempt to satisfy the circuit with a false statement must fail, and the failing constraint must be named | proves the constraint bites |

## 3. Zero-knowledge requirements

| ID | Requirement | Why |
|---|---|---|
| CZ-01 | Witness values never appear in public inputs, public outputs, or the proof's auxiliary data | the most common real leak |
| CZ-02 | No witness-dependent branching in the verifier | timing/behaviour leak |
| CZ-03 | Setup artifacts (if the system has a trusted setup) published with transcript and participants, or the circuit is barred from any claim above RESEARCH | TM-04 |
| CZ-04 | Simulator argument documented per proof system | "zero-knowledge" is a claim about a simulator |
| CZ-05 | Soundness and completeness error targets declared numerically **after** measurement — never before | no invented security levels |

## 4. Operational requirements

| ID | Requirement | Why |
|---|---|---|
| CO-01 | Verification key pinned by id in the domain; rotation is an explicit, announced event | key substitution |
| CO-02 | Circuit version pinned; upgrade invalidates outstanding envelopes by design | silent semantic drift |
| CO-03 | Prover input handling: witness never written to disk or logs unencrypted | TM-06 |
| CO-04 | Timing harness with a documented jitter budget before any timing claim | TM-07 |
| CO-05 | Conformance vectors committed: valid, invalid, unbound, replayed, version-drifted | makes "it works" reproducible |
| CO-06 | Independent verifier re-derives the verdict from public inputs alone | Three Verifiers Rule |

## 5. Acceptance checklist (a circuit is "usable" only when every line is true)

```text
[ ] constraint inventory written and reviewed independently
[ ] CR-01..CR-06 satisfied and demonstrated per version
[ ] CS-01..CS-06 satisfied; malicious-prover tests committed
[ ] CZ-01..CZ-05 satisfied; leak scan over prover output is clean
[ ] CO-01..CO-06 satisfied; conformance vectors committed
[ ] benchmarks measured (size, prover time, verifier time, memory) and published
[ ] no claim above RESEARCH published before all of the above
```

Until every box is checked, the correct status for the circuit is **NOT IMPLEMENTED**, and the correct status for L4 is **RESEARCH · NOT CLAIMABLE**.

## 6. Anti-patterns (rejected in review)

- a circuit that takes the amount as a public input "to make debugging easier";
- a circuit that proves `hash(witness) == commitment` and nothing else (that is a commitment check, not a policy check);
- a circuit whose public inputs duplicate the witness in hashed-but-low-entropy form (a 6-digit amount hashed is a 6-digit amount);
- a "privacy mode" flag implemented inside the circuit rather than by disclosure policy (mode is a protocol property, not a proof property);
- benchmarks quoted from a library's README instead of measured on our circuit.

*End of Circuit Requirements v0.1 — SPECIFIED, no circuit implemented.*
