# CG-ZK/1 — Privacy Leakage Analysis

**Status**: RESEARCH · **Parent**: [`spec/CG-ZK-1.md`](../../spec/CG-ZK-1.md) · **Threat model**: [`spec/zk-threat-model-v0.1.md`](../../spec/zk-threat-model-v0.1.md)
**Tests**: `test/zk/leakage.test.mjs`

A proof system can be mathematically sound and still leak everything, because leaks usually happen outside the math. This file enumerates the surfaces, states what is checked today, and states plainly what cannot be checked yet.

---

## 1. Surfaces, in order of how often they leak

| # | Surface | Typical leak | Control | Status |
|---|---|---|---|---|
| 1 | **Public inputs** | a raw amount "for debugging" | hygiene rule: witness only as commitment/hash/root/id; enforced at seal **and** at verify | tested |
| 2 | **Error messages** | `amount 918273 exceeds limit 500000` | errors carry codes and field names only, never values | tested |
| 3 | **Logs** | witness printed at INFO by a helper | prover/verifier never log envelope internals; sentinel scan over CLI output | tested for CLI; service not built |
| 4 | **Metadata** | envelope timestamps, verifier identity, request origin | minimal metadata by design; no timestamp inside the digest; verdict record carries no witness | designed + tested for verdicts |
| 5 | **Receipts** | execution fields copied into a "private" receipt | receipts carry commitments; disclosure set is digested | design rule (existing receipt semantics) |
| 6 | **Stack traces / crash dumps** | witness in a local variable printed by a crash handler | no witness held across throw boundaries; crash reporting out of scope for v0.1 | not implemented |
| 7 | **Metrics / tracing** | labels built from values | cardinality policy + no value-derived labels | not implemented (no service) |
| 8 | **Timing** | proof time reveals value bands | fixed harness, jitter budget, constant-time verification requirement | `TIMING: NOT_MEASURED` |
| 9 | **Correlation** | two "private" proofs link to one identity | no global registry; per-role disclosure; nullifier decision pending | not implemented |

---

## 2. The low-entropy trap (the one that defeats hashing)

Hashing does not anonymize a small value set. A six-digit amount, a two-value direction, a well-known counterparty set — each is recoverable by enumeration against a hash. Consequences for CG-ZK/1:

- `amountHash` is **not** an acceptable public input where the amount space is small. Use a predicate (`≤ limit`) or a commitment with a blinding factor, and treat the blinding factor as witness.
- `counterpartyHash` over an allow-list of twenty known participants is a lookup table, not privacy. Prefer a membership predicate.
- "Hashed identity" in a market with a few thousand participants is a pseudonym at best. Say pseudonymous, never anonymous.

This is why the public-input hygiene rule in `packages/zk-privacy` blocks bare witness-class names: the rule is cheap, and the trap is expensive.

---

## 3. Predicate granularity leaks bits

"Spend is within limit" leaks nothing; "spend is within the 100k–200k band" leaks a lot. The resolution ladder:

| Disclosure | Leaks | Use when |
|---|---|---|
| `spend ≤ limit` | one bit | default |
| banded range | log(range) bits | counterparty needs a coarse magnitude |
| exact value | everything | only the owner and, if authorized, the accountant |

The disclosure policy (`spec/zk-privacy-modes.md`) makes this choice explicit and digested, so a verifier cannot widen the band after the fact.

---

## 3a. Timing harness design (design only — `TIMING: NOT_MEASURED`)

A future prover/verifier service must not turn silence into evidence. This section specifies the harness shape before any numbers exist; it does **not** record a jitter budget, a trial count, or a pass threshold.

- **Fixed operation**: measure the same seal-and-bind path for every value class; no prover backend exists today, so the only honest fixed operation is the current gate.
- **Value classes**: enumerate the witness values being compared from the smallest honest set (for example, low/mid/high bands); the class list must be committed before sampling.
- **Boundaries**: one timer from request accepted to verdict emitted; no instrumentation inside a branch that differs by value, and no timer log line that could carry witness material.
- **Jitter policy**: use an explicit, committed jitter source; the budget and distribution must be pre-registered in `measurement-preregistration-v0.1.md` before the first sample. No default is implied here.
- **Sampling**: interleave classes in a fixed schedule rather than running each class as one block; record schedule alongside samples so drift can be detected without storing witness values.
- **Warm-up and abort**: define warm-up and abort conditions in the pre-registration; an aborted run is not a sample and never becomes a pass.
- **Analysis**: compare distributions only; a single slow sample is not a leak claim. A timing claim requires the pre-registered threshold and the committed raw sample set.
- **Reporting**: publish class labels, schedule, budget, threshold and verdict; publish the raw timings or a hash of them. Never publish a conclusion without the method that produced it.
- **Current status**: nothing above has been run. The cell remains `TIMING: NOT_MEASURED`; this design is a checklist, not a result.

---

## 4. Cross-proof linkage

Two proofs about two operations can be linked if they share any of: the same blinding factor, the same verifier, the same time window, the same public-input pattern, or the same network origin. Mitigations in the spec, none implemented as a service:

- fresh blinding per envelope;
- per-role, per-verifier scoping;
- no global proof registry (a registry of all proofs is a profile of all activity);
- optional nullifier only when an integrator needs single-use proofs, and only derived from the receipt commitment.

---

## 5. What we can claim today (and nothing more)

- The envelope does not carry a witness; public inputs refuse witness-class fields; refusals do not echo values; the CLI emits no sentinel. **Tested.**
- There is no prover, therefore no prover-side leak surface exists yet — and therefore no privacy guarantee is delivered by cryptography.
- Timing, correlation and service-level logging are **not measured** and must not be described as controlled.

---

## 6. Review checklist for a future prover/verifier service

Status below is explicit: **tested in current binding layer** != deployed service guarantee. No prover/verifier service exists; `TIMING` remains `NOT_MEASURED`.

```text
[x] no witness in public-input / envelope / refusal surfaces covered by tests (binding layer; not a service-wide guarantee)
[x] no witness in error payloads/refusal metadata on covered paths; sentinel scan includes encoding/split/invisible-separator cases
[ ] no witness in any log line at any level (service not built)
[ ] no value-derived metric labels (service not built)
[x] witness commitments require CG-ZK/1/BLIND-128 and fresh blinding is tested; blinding never published
[ ] no cross-request cache keyed by witness material (service not built)
[~] timing harness design documented before any timing claim (§3a); status remains `NOT_MEASURED` — no fabricated measurement
[ ] retention policy: what is stored, for how long, by whom (service not built)
[ ] deletion path that a customer can exercise (service not built)
```

Until that list is executed, the correct public statement is: **the binding layer is tested for leakage; the privacy claim is not delivered, because there is no prover.**

*End of leakage analysis — RESEARCH.*
