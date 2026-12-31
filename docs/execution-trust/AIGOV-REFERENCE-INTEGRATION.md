# AIGov Reference Integration — Independent Review Record

**Record status:** EXTERNAL MAINTAINER-REVIEWED SYNTHETIC REFERENCE — MERGED.  
**CoreGuard production status:** HOLD. This record is **not** an endorsement, partnership, funding award, certification, customer commitment, independent security audit or production integration.

## One-line record

`AIGovDev/aigov-integrations` merged a maintainer-reviewed **synthetic reference** demonstrating CoreGuard-style fail-closed execution receipts alongside AIGov evidence.

That is the complete claim. The reference is synthetic and local; it is not native AIGov Core runtime integration, not an adoption of CoreGuard by AIGov and not an AIGov endorsement of CoreGuard.

## Public links

| Record | Link | Status |
|---|---|---|
| AIGov Integrations PR #18 — Add synthetic CoreGuard execution-receipt reference bundle | https://github.com/AIGovDev/aigov-integrations/pull/18 | **Merged**; merge commit `550b6df4fa32e5c9e98cc7dcc0f63b2bb1ba1100` (2026-12-30) |
| AIGov Core issue #737 — Reference idea: byte-bound fail-closed execution receipt as verifiable evidence alongside AIGov audit export | https://github.com/AIGovDev/aigov-core/issues/737 | Opened by EslaM-X on 2026-12-28; maintainer scoped a small synthetic reference example for review (not a Core runtime integration commitment) |
| AIGov Core #744 | https://github.com/AIGovDev/aigov-core/pull/744 | Merged documentation note for a reproducible local run |
| AIGov Integrations repository | https://github.com/AIGovDev/aigov-integrations | Host repository of the merged reference bundle |
| CoreGuard `EVIDENCE-MATRIX.md` row | [../EVIDENCE-MATRIX.md](../EVIDENCE-MATRIX.md) | Committed CoreGuard summary of the same facts and claim limits |

The public PR record is the source of truth for exact wording. This page does not paraphrase a maintainer statement beyond the recorded review facts and does not attribute any statement to AIGov that is not in the public record.

## Maintainer request and scope

The contribution started as a reference idea in AIGov Core issue #737. The maintainer's recorded response scoped it as follows:

> "A small synthetic reference example is in scope for review. Please keep the execution gate external, bind the receipt to the exact authorized bytes, and demonstrate both the allowed and tampered cases with pinned revisions and reproducible commands. Document the trust assumptions and the limits of what the receipt proves. This does not imply a commitment to integrate it into Core runtime."

In the same issue thread the maintainer asked for a small reference-bundle PR in `AIGovDev/aigov-integrations` (linked to #737 and integrations issue #17), including pinned sources, manifest and SHA-256, offline reproduction and verification commands, and the reported three-case outputs. The maintainer also asked to preserve the synthetic/demo HMAC caveat and to distinguish a gate receipt from an independently observed side effect by verifying any demonstrated effect through a separate readback, with no change to Core runtime or authorization authority.

PR #18 implemented that requested scope:

- a synthetic, local CoreGuard-style execution-receipt reference at `examples/coreguard-execution-receipt/` placed alongside AIGov evidence;
- a fail-closed gate (`gate.py`) that does not release an action when authorization is missing or evidence is invalid, returning a named `ALLOW` / `HOLD` / `DENY` receipt with reasons and binding the exact payload and evidence bytes;
- a disposable-state executor (`executor.py`) that applies a synthetic payload only for a valid `ALLOW` with matching bytes;
- an independent readback (`readback.py`) that reads only the state file plus baseline and records `reads_gate_receipt: false`;
- `PINNED-SOURCES.json`, `MANIFEST.sha256`, reproducible commands and the recorded three-case output (`all_expected: true`).

The scope excludes a live runtime hook, a production integration, AIGov Core adoption, AIGov authorization authority, legal or compliance claims, real funds, real side effects and any endorsement. The PR record at #18 and issue #737 are the authoritative copies of the request and review thread.

## What CoreGuard implemented in response

- A synthetic CoreGuard execution-receipt reference bundle at `examples/coreguard-execution-receipt/` in the AIGov Integrations repository, pinned in `PINNED-SOURCES.json` to CoreGuard commit `8bd98d739f909d014850eeaf3b564c1f01188d18` and AIGov Core commit `a088a33dbfdc5c4125a034b6b35bd9bee056486d`, with exact file URLs and Git blob hashes. No upstream source is vendored or executed.
- Fail-closed synthetic gate, disposable-state executor, independent readback, manifests and tests, documented in the merged PR #18 and its issue thread #737.
- Recorded three-case outcomes: valid context + valid authorization -> `ALLOW` with one observed synthetic effect; valid AIGov context without authorization -> `HOLD` / `AUTHORIZATION_MISSING` with no effect; tampered evidence -> `DENY` with no effect.
- Regression coverage for the review finding: malformed/non-ASCII signature input must produce a clean fail-closed rejection rather than an uncaught `TypeError`.
- **License note:** the new code in that bundle carries `AGPL-3.0-only` according to its own documentation (`LICENSE-CODE` and `NOTICE`). CoreGuard links to the bundle and does **not** copy its code into this repository pending compatibility and license review.

No new comment and no new pull request was posted to AIGov as part of preparing this record. The existing merged PR #18 remains the external record.

## Independent re-test results reported by the review

The maintainer independently reran the host repository and the CoreGuard reference bundle. The recorded outcomes were:

| Check | Recorded result |
|---|---|
| CoreGuard reference bundle tests | **18/18 passed** |
| Host repository tests | **40/40 passed** |
| Additional malformed-signature checks | **18 additional checks passed** |
| Expected outcomes | **3/3** expected outcomes matched, synthetic state unchanged |
| Manifests | Both manifests passed (bundle and hub root) |
| Hosted static workflow | Passed |
| Review decision | **Approved as a scoped synthetic reference, then merged** (merge commit `550b6df4fa32e5c9e98cc7dcc0f63b2bb1ba1100`) |

AIGov Core #744 separately records a documentation note for a reproducible local run, reporting verified outcomes separately from steps not run. That note is documentation, not a production integration or endorsement.

## Defect found during review and how it was handled

**Finding:** during the first independent rerun the maintainer reported that setting either demo HMAC field to a non-ASCII string (for example `'é' * 64`) raised a `TypeError` in `hmac.compare_digest` rather than returning `DENY` / `INVALID_RECEIPT`; the synthetic state remained unchanged.

**Why it mattered:** a verifier must return a deterministic fail-closed rejection for hostile or malformed input. An uncaught type error is a robustness gap at a trust boundary even when the input is invalid.

**Response:** CoreGuard added one strict validation rule in `gate.py` and the independent copies in `verify_poi.py`: the signature value must be a string matching exactly 64 lowercase hexadecimal characters before `hmac.compare_digest`. Regression coverage includes non-ASCII, uppercase hex, 63/65-character, non-hex and leading-whitespace inputs. The fix is recorded at commit `6854517`; the bundle was re-submitted, and the maintainer independently reran it: 18/18 bundle tests, 40/40 hub tests, 18 additional malformed-signature checks, all three expected outcomes and both manifests matched, and the hosted static workflow passed. The maintainer then approved it as a scoped synthetic reference and PR #18 was merged.

The same fail-closed rule is now also covered in CoreGuard's local key-management signing service: the receipt verifier returns `RECEIPT_SIGNATURE_INVALID` and the provider verifier returns `SIGNATURE_INVALID` for malformed or non-ASCII signatures without throwing. See [Key Management & Resilience Reference v0.1](../../examples/key-management-resilience/README.md) and its regression test.

## What this proves and what it does not prove

| Proves | Does not prove |
|---|---|
| An external maintainer reviewed, requested changes to, independently reran, approved and merged a **synthetic/local** CoreGuard-referenced execution-receipt bundle | That AIGov adopted CoreGuard, endorses CoreGuard, partners with CoreGuard or funds CoreGuard |
| The reference demonstrates fail-closed handling for missing authorization, tampered evidence and malformed signature input in that bundle | That CoreGuard is production-ready, certified, audited or safe for live funds |
| The review expected outcomes and manifests matched when rerun by the maintainer | Any live side effect, customer deployment, revenue, investment, grant or commercial commitment |
| The defect found in review was fixed and regression-tested before merge | Native AIGov Core runtime integration, a hosted service, or an independent security audit of CoreGuard |

## Re-run the reference

The merged bundle is available from the AIGov Integrations repository at PR #18:

https://github.com/AIGovDev/aigov-integrations/pull/18

Use the merged commit `550b6df4fa32e5c9e98cc7dcc0f63b2bb1ba1100` and follow the commands in that repository's documentation. CoreGuard does not duplicate or vendor the AGPL-3.0-only code here.

For CoreGuard's own next-stage local resilience work (provider interface, rotation/revocation, envelope encryption, replay across restart, state/clock failure injection, independent readback and simulated two-region topology), see:

```text
examples/key-management-resilience/README.md
```

The local resilience reference is separate work. It does not change the status of PR #18 and it does not convert this review record into a production or endorsement claim.
