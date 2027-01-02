# Internal Pre-Audit Self-Review — PSL Policy Circuit and Disclosure Policy Engine

**Status:** INTERNAL SELF-REVIEW ONLY — **NOT** an independent third-party review. No external reviewer has been engaged.

- **Pinned code commit reviewed:** `0457d6fd9f5d42c129d1e0b9834e545b2c80369c`
- **Review kind:** internal adversarial pre-audit pass by repository maintainers
- **Independent review status:** `NOT_PERFORMED`
- **Reviewer engaged:** no
- **Protocol status:** `RESEARCH` · **zkClaim:** `NONE` · **GAP-REVIEW:** `OPEN`
- **External review package:** `docs/security/ZK-PSL-DISCLOSURE-REVIEW-PACKAGE.md`
- **Machine-readable record:** `docs/security/ZK-PSL-DISCLOSURE-REVIEW-RECORD.json`
- **Post-review remediation:** ZK-SR-04 through ZK-SR-07 were addressed in a later internal remediation pass on the current tree; those edits postdate the pinned self-review commit and are not covered by it or by any independent review.

This record exists so the result is written down without overclaiming. An internal pass can find defects and fix them; it cannot make the backend independently reviewed. `docs/KNOWN-GAPS.md` keeps `GAP-REVIEW` OPEN.

## 0. Scope correction

The request named `SIGMA_RANGE_MODP14`. That backend was removed. The backend reviewed here is the `SIGMA_PSL_MODP14` PSL policy circuit (`packages/zk-privacy/psl-policy-circuit.mjs`) plus the disclosure policy engine (`packages/zk-privacy/disclosure-policy.mjs`). The old range proof is not in the tree. Circuit `0.3.0` later replaced verifier-side document SHA-256 binding with in-circuit algebraic document commitments (DEC-ZK-034); this historical self-review does not cover that delta. The later internal remediation for ZK-SR-04 through ZK-SR-07 also postdates the pinned commit and is not covered by this pass.

## 1. What was done in this pass

- Read both modules against their specifications (`spec/zk-circuit-requirements-v0.1.md`, `spec/zk-privacy-modes.md`, `spec/zk-threat-model-v0.1.md`) and the proof-system registry (`packages/zk-privacy/proof-systems.mjs`).
- Checked the proof statement, document binding, domain binding, range/order proof construction, Fiat-Shamir transcript, verifier refusal paths, prover refusals, and proof/public-input hygiene tests.
- Checked disclosure validation, default deny, role normalization, mode caps, jurisdiction tightening, scope checks, denial records and determinism tests.
- Ran the focused suites on the pinned code:

| Command | Result |
|---|---|
| `node --test --test-concurrency=1 test/zk/psl-policy-circuit.test.mjs` | 13 passed, 0 failed |
| `node --test --test-concurrency=1 test/zk/disclosure-policy.test.mjs` | 11 passed, 0 failed |
| `npm run boundary:audit` | PASS, 0 violations |
| `npm run claims:audit` | PASS |

The benchmark artifact was read, not re-timed in this pass: `research/zk/psl-policy-measurements.json` records 30 runs, proofBytes 602840, prover p50 5138.7 ms, verifier p50 5254.1 ms, verdict `REJECT` against pre-registered 4096 bytes / 100 ms. A `REJECT` row is not changed or hidden.

## 2. Findings register

Severity is scoped to these two modules as reference code, not to a deployed product. "FIXED" means fixed in commit `0457d6fd9f5d42c129d1e0b9834e545b2c80369c` with a regression test; it does not mean externally verified.

| ID | Severity | Status | Summary |
|---|---|---|---|
| ZK-SR-01 | High (module scope) | FIXED | Disclosure rule scope bypassed when `operation.scope` omitted |
| ZK-SR-02 | Medium | FIXED | Jurisdiction equal-form predicate/scope widening accepted |
| ZK-SR-03 | Low | FIXED | Case-variant duplicate role keys accepted and silently resolved to first key |
| ZK-SR-04 | Low | FIXED (post-review internal remediation) | PSL verifier did not check subgroup membership of parsed field elements |
| ZK-SR-05 | Informational | DOCUMENTED (post-review internal remediation) | Prover accepts caller-supplied blindings; reuse links proofs |
| ZK-SR-06 | Informational | FIXED (post-review internal remediation) | Top-level proof object ignored unknown fields |
| ZK-SR-07 | Informational | FIXED (post-review internal remediation) | Parts of threat model and auditor memo predated the PSL circuit |

### ZK-SR-01 — Disclosure rule scope bypass when `operation.scope` is omitted (High, FIXED)

**Location:** `packages/zk-privacy/disclosure-policy.mjs`, `resolveDisclosure` scope check.

**Pre-fix behavior:** the check was `if (rule.scope !== undefined && operation.scope !== undefined && rule.scope !== operation.scope)`. A policy rule restricted to `per-period` or `per-counterparty` was enforced only when the caller supplied a different `operation.scope`. If the caller omitted `operation.scope`, the check passed and the disclosure was returned. A caller could therefore obtain a disclosure outside the scope the policy authorized.

**Fix:** the rule now denies with `SCOPE_MISMATCH` whenever `rule.scope !== operation.scope`, including a missing operation scope.

**Regression test:** `test/zk/disclosure-policy.test.mjs` — "scope: a scoped rule fails closed when operation.scope is missing or differs". It checks missing scope, wrong scope and matching scope.

### ZK-SR-02 — Jurisdiction equal-form predicate/scope widening (Medium, FIXED)

**Location:** `packages/zk-privacy/disclosure-policy.mjs`, jurisdiction override loop.

**Pre-fix behavior:** a jurisdiction rule replaced a base rule when its form rank was lower or equal. Equal form is not necessarily equal or tighter: a different `PREDICATE` string could replace the base predicate (for example base `amount < limit` replaced by `amount <= limit`), and a rule that dropped an existing scope restriction was accepted as a "tightening".

**Fix:** an equal-form jurisdiction rule is accepted only when its predicate is identical (for `PREDICATE`) and its scope does not widen the base rule. Otherwise the widening is refused and recorded with `JURISDICTION_WIDENING_REFUSED`; the base rule stays in force. A stricter form is also refused if it drops an existing scope restriction.

**Regression test:** same file — "jurisdictions: same-form predicate changes and scope widening are refused; duplicate role keys are invalid".

**Residual limit:** the engine compares opaque predicate strings for equality, not logical implication. A jurisdiction rule cannot change an existing predicate now, but it cannot prove one arbitrary predicate implies another either.

### ZK-SR-03 — Case-variant duplicate role keys (Low, FIXED)

**Location:** `packages/zk-privacy/disclosure-policy.mjs`, `validatePolicy`.

**Pre-fix behavior:** `roles` could define `OWNER` and `owner`; both passed validation, and resolution picked the first matching key, silently ignoring the other list. The same applied inside a jurisdiction's role map.

**Fix:** validation rejects a role defined more than once after case normalization, in both `roles` and `jurisdictions[code]`.

**Regression test:** included in the new jurisdiction test above.

### ZK-SR-04 — No subgroup membership check on parsed proof elements (Low, FIXED post-review)

**Location:** `packages/zk-privacy/psl-policy-circuit.mjs`, `parseField` (line ~248) and `parseScalarHex` (line ~257). `parseField` accepts any `0 < x < p`; it does not check `x^q mod p == 1`. Honest commitments and bit commitments are quadratic residues in the order-`q` subgroup because `g`, `h` and their powers are squares modulo `p`.

**Why Low / OPEN in the pinned pass:** no exploit was demonstrated in this pass. The proof equations and the commitment product check remain hard to satisfy without a witness; however, enforcing prime-order subgroup membership is standard defense in depth for this group, and the pinned check accepted elements outside it.

**Post-review remediation:** `parseField`, `normalizeCommitment`, commitment parsing and document field validation now reject elements outside the prime-order subgroup. For prime `p`, the Jacobi symbol `(x/p)` equals `x^q mod p`, so checking `(x/p) == 1` is the documented equivalent of `x^q mod p == 1` without an extra exponentiation per parsed element. Regression tests: `test/zk/psl-policy-circuit.test.mjs` — "subgroup membership: non-subgroup field elements are refused". This hardening postdates the pinned commit and the committed benchmark row was not re-timed after it; the benchmark stays published as `REJECT` for the earlier snapshot, not as a measurement of the hardened tree.

### ZK-SR-05 — Caller-supplied blindings can be reused (Informational, DOCUMENTED post-review)

**Location:** `packages/zk-privacy/psl-policy-circuit.mjs`, `parseBlinding` (line ~238), `proveSpendingPolicy`.

**Detail:** `proveSpendingPolicy` accepts `spendBlinding` and `limitBlinding` from the caller; tests use fixed blindings for determinism. Fresh random blindings are generated by `commitAmount` when omitted, and `parseBlinding` rejects zero/out-of-range values, but it cannot detect reuse across proofs. Reused or low-entropy blindings link commitments across envelopes and can weaken privacy. Recommendation: production callers must generate fresh 256-bit blindings per commitment; keep deterministic blindings test-only. No claim of unlinkability is made.

**Post-review remediation:** the prover JSDoc now states the fresh-per-commitment production requirement and that deterministic values are test-only. A regression test, "blinding handling: zero/out-of-range rejected, omitted blindings are fresh, reuse links commitments", covers zero and out-of-range rejection, fresh random generation when omitted, and the known linkability of reuse. This is an honest documentation and test control; reuse cannot be detected from a single proof and no unlinkability claim is made.

### ZK-SR-06 — Top-level proof object ignores unknown fields (Informational, FIXED post-review)

**Location:** `packages/zk-privacy/psl-policy-circuit.mjs`, `verifyPolicyProof` (line ~819 and around).

**Detail:** range keys, range fields and bit-proof fields are shape-checked strictly, but extra top-level fields on the proof object are ignored. Extra fields do not change the verified statement or the transcript, so this is not a soundness bug; strict rejection would still be cleaner for canonical encoding. Recommendation: reject unknown top-level proof fields in a future circuit version.

**Post-review remediation:** `verifyPolicyProof` now rejects unknown top-level proof fields with `PROOF_MALFORMED`. Regression test: `test/zk/psl-policy-circuit.test.mjs` — the malformed-proof test adds an unknown top-level `witness` field and asserts the named refusal.

### ZK-SR-07 — Stale documentation predating the PSL circuit (Informational, FIXED post-review)

**Detail:** several documents still describe a state before `SIGMA_PSL_MODP14` existed:

- `spec/zk-threat-model-v0.1.md` header says "there is no circuit, no prover and no verifier", and TM-01 says proof-level binding inside the circuit is "NOT IMPLEMENTED"; the PSL circuit now binds policy and receipt for one family.
- `docs/zk-auditor-memo.md` says "There is no circuit, prover or verifier in this build".
- `spec/zk-privacy-modes.md` header says the policy engine is implemented, while the final footer says "engine not implemented".
- The benchmark row is `REJECT`; any wording that implies on-chain readiness or a passing benchmark would be wrong.

**Risk:** claim drift could be read as either overclaiming or contradictory scope. The authoritative status remains `RESEARCH`, `zkClaim: NONE`, self-reviewed only, one family only, measured `REJECT`. Recommendation: update these documents in a dedicated claims pass; the independent reviewer must check claim consistency (Q-12).

**Post-review remediation:** a claims-consistency pass updated `spec/zk-threat-model-v0.1.md` (zero-knowledge property row, TM-05/TM-11 status, residual risk statement), `docs/zk-auditor-memo.md` (final scope paragraph), `spec/zk-privacy-modes.md` (footer and scoped-backend wording), `docs/CG-ZK-1-RESEARCH-BRIEF-2026-12.md` (status table and zero-knowledge row), `spec/zk-terminology.md` (allowed language examples), `formal/README.md` (model scope wording) and `scripts/zk-measure-harness.mjs` (template note). Wording keeps `RESEARCH`, `zkClaim: NONE`, `GAP-REVIEW: OPEN`, self-reviewed only, one family only, and benchmark `REJECT`; it does not claim zero-knowledge, production readiness, on-chain readiness or independent review.

## 3. What this review does NOT establish

- It is **not** an independent third-party review; no external reviewer has seen or signed anything.
- It does **not** prove soundness, zero-knowledge, or absence of defects. It records an internal read-through, the existing tests, and the fixes above.
- It does **not** cover the post-pin circuit `0.3.0` change or the post-review remediation of ZK-SR-04 through ZK-SR-07; those need a delta review.
- It does **not** validate the measured benchmark on a new host, on-chain cost, or timing side channels (`NOT_MEASURED`). The benchmark row was not re-timed after the post-review hardening.
- It does **not** cover the other two proof families, the other three `NOT_BUILT` systems, the HTTP service layer, or legal/regulatory questions.
- It does **not** change `zkClaim` from `NONE`, protocol status from `RESEARCH`, or `GAP-REVIEW` from `OPEN`.

## 4. Status table

| Item | Status |
|---|---|
| Internal pre-audit self-review | COMPLETED on `0457d6fd` |
| Internal findings fixed originally | 3 (ZK-SR-01 High, ZK-SR-02 Medium, ZK-SR-03 Low) in the pinned pass with regression tests |
| Post-review internal remediation | ZK-SR-04 and ZK-SR-06 fixed with regression tests; ZK-SR-05 documented with test; ZK-SR-07 claims consistency updated |
| Internal findings still open in the internal register | none; post-pin changes still need independent delta review |
| External review request package | PREPARED (`docs/security/ZK-PSL-DISCLOSURE-REVIEW-PACKAGE.md`) |
| Independent third-party review | **NOT PERFORMED** |
| Independent reviewer engaged | NO |
| Protocol claim level | RESEARCH |
| `zkClaim` | NONE |
| `GAP-REVIEW` | OPEN |
