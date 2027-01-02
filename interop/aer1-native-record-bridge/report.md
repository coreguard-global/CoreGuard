# AER-1 Native Record Bridge — independent reproduction run report

- Result: **PASS**
- Fixture: SYNTHETIC — inputs and keys are test fixtures; decision computed by the real CG-DECIDE/1 code path
- Evaluation time: `2026-12-29T00:30:00Z` (supplied by the verifier, not a trusted clock)

## Native decision

- Decision id: `7d3f5a1e-2b4c-4d5e-8f6a-9b0c1d2e3f40`
- Nonce: `nonce-aer1-m3-synthetic-0001`
- Exact bytes: 976 bytes, SHA-256 `sha256:24f236614c5e7bed7b395c75efa67ce07895757ac88f56f5835d672c94bc7c2d`
- Canonical bytes: true
- Produced by: `packages/agent-commerce/decision.mjs` · `decidePayment` · CG-DECIDE/1
- Decision: **ALLOW** (outcome VERIFIED, policy strict)

## Signature attribution

- Algorithm: Ed25519 over the exact decision bytes
- Pinned key id: `cg-issuer-1` (anchor is outside the pack)
- Verified by cold verifier: true

## Cold verification

- Verifier: verify.mjs (self-contained, Node built-ins only)
- Exit code: 0
- Outcome: `NATIVE RECORD VERIFIED (TRUSTED TIME UNVERIFIED)`
- Checks: 43 passed, 0 failed
- Axes: Binding=VERIFIED, Attribution=VERIFIED, Temporal=UNVERIFIED
- Trusted time: UNVERIFIED
- Replay: NOT_CHECKED — no verifier-owned consumed-decision set supplied

## Pins

- Trust anchor pin: `sha256:ce832a49abc1cb292eee6d4639f818938f421837af72e09994d792573a54f3dd`
- Manifest pin: `sha256:defdd4386436264a0cc15f273fbb4ff3ebd6cee1e9aefd464b58c0d856946884`

## Completion status (honest)

- Synthetic reference bundle: PASS — package bytes, signatures, chain binding and cold verifier checks
- Genuine native runtime capture: OPEN — needs a real CoreGuard runtime decision with real inputs; synthetic inputs and test keys are not presented as genuine
- Recorded replay refusal run: PASS — separate replay-report.json uses a verifier-owned consumed set and exits 2
- Independent external reproduction: PENDING — Brennan or another reviewer has not run and reported this package yet
- CI evidence: docs/AER1-MILESTONE3-CI-EVIDENCE.md lists verified GitHub run URLs; no claim is made for commits with no visible run

## Boundaries / non-claims

- Synthetic inputs and test keys only; no customer data and no payment.
- The native decision object is computed by packages/agent-commerce/decision.mjs (CG-DECIDE/1), then serialized once; exact bytes are hashed and pinned.
- Signature attribution proves possession of the issuer key pinned in the external trust anchor, not who operated it.
- Tool-call binding covers the full canonical arguments object, not only the tool name.
- Trusted time is UNVERIFIED without an independent signed witness; plain timestamps are consistency checks only.
- Replay enforcement is an atomic local filesystem claim or verifier-owned consumed set; not distributed consensus.
- A passing run proves bytes, key possession and one covered chain; it does not prove the work was correct or the policy was fair.
- Verification covers these records only; it does not prove or prevent effects in external execution systems.
