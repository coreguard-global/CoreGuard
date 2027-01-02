# Independent Security Review Request — PSL Policy Circuit and Disclosure Policy Engine

**Document status:** PREPARED REQUEST PACKAGE — reviewer **NOT ENGAGED**, independent security review **NOT PERFORMED**, no independent report exists.

**Pinned code commit under review:** `0457d6fd9f5d42c129d1e0b9834e545b2c80369c`

**Delta note:** this package and its file hashes describe that earlier pinned snapshot. Circuit `0.3.0` replaced the verifier-side document SHA-256 binding with in-circuit algebraic document commitments (DEC-ZK-034), and a later internal remediation pass addressed ZK-SR-04 through ZK-SR-07; those post-pin changes require a delta review before any review-status claim changes.

**Repository:** `https://github.com/coreguard-global/CoreGuard`

**Prepared:** 2026-12-31

## 0. Scope correction: the backend name

The request named `SIGMA_RANGE_MODP14`. That backend was removed. The current backend is **`SIGMA_PSL_MODP14`** — the PRIVATE_SPENDING_LIMITS (PSL) policy circuit in `packages/zk-privacy/psl-policy-circuit.mjs`, circuit version `cgzk1/psl-policy/modp14/0.3.0`, adapter version `cgzk1-sigma-psl/0.2`.

The old `SIGMA_RANGE_MODP14` code and its measurements were deleted in the change that introduced `SIGMA_PSL_MODP14`. The old proof checked only a ratio between caller-supplied commitments and did not bind a policy limit or receipt. This request covers the current `SIGMA_PSL_MODP14` circuit and the disclosure policy engine (`packages/zk-privacy/disclosure-policy.mjs`). Older commits remain in git history; they are not the target.

## 1. Why this review is requested

`SIGMA_PSL_MODP14` is a real prover, verifier and pinned verification key for one statement (`spend <= limit` under a committed policy limit and bound receipt). The disclosure policy engine decides which role receives which disclosure form. Both are implemented and tested, and both are **self-reviewed only**. Protocol status stays `RESEARCH`, `zkClaim` stays `NONE`, and no claim above `RESEARCH` is allowed until an independent review exists (`GAP-REVIEW`).

This document is the handoff package for an independent reviewer. It is not an audit result and must not be cited as one. The internal pre-audit pass is recorded separately in `docs/security/ZK-PSL-DISCLOSURE-SELF-REVIEW.md`; it is **not** an independent review.

## 2. Exact code under review

All paths relative to the repository root. SHA-256 values are over the committed bytes at the pinned commit. Review documents added after the pinned commit are not code under review.

| File | SHA-256 | Bytes | Role |
|---|---|---|---:|
| `packages/zk-privacy/psl-policy-circuit.mjs` | `9584ce7e96b594fee970c8d49fd6891d4682e8afacb9c50846c4b65bd5153d3b` | 39641 | PSL circuit: documents, domain digest, key, prover, verifier |
| `packages/zk-privacy/proof-systems.mjs` | `a4e62af8c45cc95bffaaf80ded302b2005c9a712361150aea0ea8af1374b4268` | 7948 | Proof-system registry and adapter contract |
| `packages/zk-privacy/disclosure-policy.mjs` | `2dcdfb62a1be55e3b6c6a07884ded768a89ce79924073abbed6966aee93ff08d` | 16147 | Disclosure policy validator and resolver |
| `test/zk/psl-policy-circuit.test.mjs` | `87e8a4eb45c38200e6e2afcce4e0aa22bfacb73e76a54e55694e08dcc69b2d01` | 26856 | PSL completeness, binding, soundness, negative controls |
| `test/zk/disclosure-policy.test.mjs` | `5528eb676e07fe30dbca104283422c7cd8293854916a3f7fcf92b1b71e49a983` | 12657 | Disclosure default-deny, scope, mode, jurisdiction, determinism |
| `research/zk/psl-policy-measurements.json` | `9bcb6be4cf8a51f47dfaa166ce46634932de485e17138df6e2e57ae7c5cecdd4` | 3038 | Measured row and thresholds |
| `spec/zk-circuit-requirements-v0.1.md` | `02d1ed47e7fa0f0f8b2250cbb9400fce3ff33cc9ffa89486c28ad50cea9dd886` | 5945 | Circuit requirements to review against |
| `spec/zk-privacy-modes.md` | `cbab0345fe3d2d0e998cb2470afd34ca4ca3f5acc56416b90d33f32934226db2` | 6373 | Disclosure rules to review against |
| `spec/zk-threat-model-v0.1.md` | `a377c10a9f9065da367525b2722f5e1edf8014a7b0c1243dfa427ac28b136afd` | 11187 | Threat model (pinned snapshot; later claims-consistency pass postdates this pin) |

Pin rule: findings and the final report must name the reviewed commit. If code changes after the report, the changed code needs an explicit delta review; older evidence does not cover it.

## 3. Scope

### In scope

1. **PSL policy circuit** (`SIGMA_PSL_MODP14`): RFC 3526 MODP-14 group use, generator derivation, Pedersen commitments, three 64-bit range/order proofs, Fiat-Shamir transcript, statement digest, policy/receipt document validation and in-circuit algebraic document commitments with Schnorr opening proofs, domain recomputation, verification-key pinning, prover refusals, verifier refusal codes and fail-closed behavior.
2. **Disclosure policy engine**: policy validation, default deny, role handling, mode caps, jurisdiction tightening, rule scope enforcement, denial records, deterministic resolution and digest construction.
3. **Tests**: whether the tests actually check the claimed properties, whether negative controls can fail, and which attack cases are missing.
4. **Claims and documentation consistency**: whether `spec/`, `research/zk/psl-policy-measurements.json`, `docs/KNOWN-GAPS.md` and public copy claim more than the code and tests support.

### Out of scope

- No production deployment, no on-chain verifier, no network or chain calls, no transaction signing or broadcast.
- No review of the HTTP API service (`packages/zk-privacy/service/api.mjs`), the envelope/binding layer (`packages/zk-privacy/index.mjs`) unless it intersects the two engines, other proof families (`PRIVATE_EXECUTION_VERIFICATION`, `PRIVATE_AGENT_AUTHORIZATION`), or the three unbuilt systems (`GROTH16`, `PLONK_HALO2`, `STARK`).
- No formal verification and no proof of absence of defects.
- No timing side-channel experiment is claimed or included; timing is `NOT_MEASURED`.
- No legal, regulatory, tax or financial-compliance review.

## 4. Security model and assumptions

- The statement proved is: under a policy document whose algebraic commitment is `policyHash` and that names `limitCommitment`, and a receipt document whose algebraic commitment is `receiptCommitment` and that names `spendCommitment`, committed spend is `<=` committed limit, with both values and their difference below `2^64`.
- Group: RFC 3526 2048-bit MODP group 14, safe prime `p`, prime-order subgroup of order `q = (p-1)/2`. `g = 4`; `h` is derived from SHA-512 by squaring modulo `p` (transparent setup, no ceremony secret).
- Proof: Cramer-Damgård-Schoenmakers Fiat-Shamir OR proofs for every bit of the three ranges, one master challenge over the statement and all 192 first-round messages.
- Document binding is an in-circuit algebraic commitment scheme in MODP-14: `policyHash = limitCommitment * g^policyMeta * h^rPolicy` and `receiptCommitment = spendCommitment * policyHash * g^receiptMeta * h^rReceipt`; the proof carries Schnorr opening proofs and the verifier checks those proof equations, deriving public metadata scalars from the documents. No verifier-side SHA-256 hash of a policy or receipt document is computed. This is **not** a general SHA-in-circuit SNARK, and policy/receipt documents are public metadata, so hiding is not claimed.
- Trusted computing base: the OS, Node.js, and `node:crypto` SHA-256/SHA-512. Callers must supply fresh random blindings in production; deterministic blindings exist only in tests.
- An accepted proof is not a legal, tax or safety opinion. `VERIFIED != SAFE`.

## 5. Baseline evidence stated by maintainers (not independent review evidence)

These results were produced locally on the pinned code. The reviewer must reproduce or refute them.

| Check | Local baseline on `0457d6fd` |
|---|---|
| `node --test --test-concurrency=1 test/zk/psl-policy-circuit.test.mjs` | 13 passed, 0 failed |
| `node --test --test-concurrency=1 test/zk/disclosure-policy.test.mjs` | 11 passed, 0 failed |
| Benchmark artifact (`research/zk/psl-policy-measurements.json`, 30 runs) | Verdict `REJECT`: proofBytes 602840 > 4096; verifierMs p50 5254.1 > 100; proverMs p50 5138.7 <= 10000 |
| Protocol claim | `RESEARCH`; `zkClaim: NONE`; independent review absent |

Local environment: Linux x64, Node.js v24.22.1, 4.0 GiB RAM. CI status is not asserted here and does not replace reviewer reproduction.

**Post-pin internal remediation:** ZK-SR-04 through ZK-SR-07 were addressed in a later internal remediation pass (subgroup membership checks, strict top-level proof fields, blinding documentation/tests, claims-consistency updates). Those changes postdate `0457d6fd`; the pinned hashes and the 13-test baseline above describe only the pinned snapshot. The current-tree focused PSL suite has 16 passing tests (self-reported, not independent review evidence). The committed benchmark row predates this hardening and was not re-timed; it remains `REJECT` for the earlier snapshot, not a measurement of the hardened tree.

## 6. Questions for the reviewer

For each question, answer **Yes / No / Partially / Not applicable**, name file and line, and give a proof of concept or reasoning.

1. **Q-01 Group and generator.** Is `p` the RFC 3526 MODP-14 prime, is `g = 4` in the prime-order subgroup, and is the hash-to-group derivation of `h` sound and free of a known discrete-log trapdoor? Check the `h === 0` edge and subgroup membership of parsed proof elements.
2. **Q-02 Commitment binding.** Can two different `(value, blinding)` pairs open the same Pedersen commitment for the 64-bit value domain? Does the verifier enforce that the policy and receipt documents name the exact commitments used by the proof?
3. **Q-03 Range and order soundness.** Can a malicious prover prove `spend > limit` — including modular wrap, `limit - spend = 0`, values near `2^64`, negative or oversized values — by choosing commitments, bit commitments, challenges or responses? Check the three range proofs compose with the commitment product check.
4. **Q-04 Fiat-Shamir soundness.** Is the master challenge bound to the full statement and all first-round messages? Are range and bit challenges domain-separated and unambiguous? Can a proof be replayed or moved across a policy, receipt, domain, circuit version, adapter version or verification key?
5. **Q-05 Verifier fail-closed behavior.** Does every malformed, truncated, oversized, non-canonical, wrong-key or hostile input return a named refusal instead of throwing or accepting? Check unknown fields, hex casing, field range, and proof shape.
6. **Q-06 Zero-knowledge hygiene.** Do the proof and public inputs leak witness values, blindings, or other linkable data? Is the transcript HVZK under the stated model? What happens if a caller reuses blindings or supplies weak blindings?
7. **Q-07 Disclosure default deny.** Can any policy, role, missing field list, unknown role, malformed rule or mode combination disclose a field that the policy did not authorize?
8. **Q-08 Scope and jurisdiction.** Does a rule with `scope` fail closed when `operation.scope` is missing or different? Can a jurisdiction rule widen a base rule's form, predicate or scope? Check the newly fixed paths and look for related bypasses.
9. **Q-09 Mode caps.** Does `FULL_PRIVATE_EXECUTION` only tighten, never grant? Is the public claim predicate handled as specified? Does `ADAPTIVE_PRIVACY` handle an empty set honestly?
10. **Q-10 Denials and determinism.** Is every denial recorded with its rule id? Is resolution deterministic across field order, role casing and key order? Can two policies or role keys create ambiguity?
11. **Q-11 Test quality.** Are the negative controls non-vacuous? Which soundness, binding, replay, malformed-input, policy or disclosure cases are missing? Are any assertions weakened or duplicated?
12. **Q-12 Claims consistency.** Does any document claim zero-knowledge, production readiness, on-chain suitability, a passing benchmark or an independent review? Flag stale statements that predate the PSL circuit.
13. **Q-13 DoS and performance.** Are proof and document sizes bounded? Can a hostile proof cause excessive work before rejection? Is the measured `REJECT` verdict represented honestly?
14. **Q-14 Anything else.** Report any other security issue in scope, including fail-open defaults and unsafe API usage.

## 7. Deliverables requested

1. Executive summary with overall conclusion, reviewed commit, methodology and limitations.
2. Findings register: ID, title, severity, file/line, preconditions, impact, proof of concept, recommendation, retest need.
3. Severity scale: Critical / High / Medium / Low / Informational.
4. Coverage and test-quality assessment against Q-01..Q-14.
5. If remediation is in scope: retest report naming the new commit.
6. Signed final report and a short quotable scope-and-status statement.

## 8. Completion criteria before any review-status claim changes

The review status may change from `NOT_PERFORMED` only when:

1. A signed independent report names the reviewed commit and exact scope.
2. All Critical and High findings are resolved or explicitly accepted in writing with named residual risk.
3. A retest report exists for remediated code on a named commit.
4. Public wording keeps the report link and scope limits visible.
5. No reviewed code changes without a delta review or an explicit statement that the review no longer covers it.

## 9. Claims prohibited until then

Do not say or imply: "audited", "third-party reviewed", "independently verified", "security review passed", "zero-knowledge proof" for this build, "production-ready", "on-chain ready", "zero vulnerabilities", or "auditor found no issues". Allowed wording: "Internal pre-audit self-review completed; external review request package prepared; independent third-party security review NOT PERFORMED. Backend is self-reviewed only; protocol status RESEARCH; zkClaim NONE."

## 10. How to obtain and reproduce

No credentials or private infrastructure are required. Do not deploy, broadcast or sign transactions.

```text
git clone https://github.com/coreguard-global/CoreGuard.git
cd CoreGuard
git checkout 0457d6fd9f5d42c129d1e0b9834e545b2c80369c
npm ci --ignore-scripts --no-audit --no-fund
node --test --test-concurrency=1 test/zk/psl-policy-circuit.test.mjs
node --test --test-concurrency=1 test/zk/disclosure-policy.test.mjs
node scripts/zk-psl-policy-bench.mjs --check
```

`node scripts/zk-psl-policy-bench.mjs --write --runs 30` reproduces the measured row on the reviewer's own host. Do not edit the committed measurement row to match a different host.
