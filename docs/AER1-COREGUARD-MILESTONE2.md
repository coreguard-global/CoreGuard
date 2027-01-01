# AER-1 x CoreGuard — Milestone 2 delivery note

The Milestone 2 direction is implemented in `examples/aer1-milestone2/`
(`m2.mjs`, README) with tests in
`test/integrations/aer1-milestone2.test.mjs` (5 tests). It builds on the
merged Millestone 1 pieces: `examples/execution-assurance/`,
`examples/aer1-approval-binding/` and `examples/aer1-decision-binding/`.

| Direction item | Implementation |
| --- | --- |
| 1. Native CoreGuard decision | `nativeDecisionRequest` / `emitNativeDecision` take the posture from CG-DECIDE/1 (`packages/agent-commerce/decision.mjs`). Only `ALLOW` becomes `allow`; `ALLOW_UNVERIFIED` never becomes allow. |
| 2. Immutable decision commitment | The emitted canonical bytes, id and `sha256` are computed once and preserved; the attestation must equal the decision record and hash. |
| 3. AER-1 execution receipt with full tool-call arguments | Chain verification through `examples/aer1-approval-binding/chain.mjs` checks the full canonical arguments object and the decision-to-offer-to-execution citations. |
| 4. Independent verification | `assessAxes` separates Binding, Attribution (Ed25519 record signatures against pinned anchor keys) and Temporal (independent signed witness). |
| 5. Single-use replay enforcement | `claimSingleUse` uses an atomic exclusive directory claim keyed by decision id plus nonce; the test races 8 concurrent processes and exactly one wins. Same-host filesystem gate, not distributed consensus. |
| 6. Temporal evidence | Decision issued/expiry window, record timestamps and the witness observation time are checked separately. Missing witness gives `Temporal=UNVERIFIED`, never `FULLY VERIFIED`. |
| 7. Reciprocal reproducibility | `exportReciprocalBundle` writes a flat folder that runs with `node` alone (pack, anchor, verifier, optional witness, checksums). |

## Three-axis outcome

`FULLY VERIFIED` is printed only when Binding, Attribution and Temporal are all
`VERIFIED`. A verified chain with valid signatures and no time witness prints
`Binding=VERIFIED, Attribution=VERIFIED, Temporal=UNVERIFIED` and is not fully
verified. UNKNOWN is never success.

## Honest boundary

Synthetic fixtures and test keys only. No production authorization service,
no trusted clock and no distributed replay store are claimed. The earlier
PR #336 branch is superseded by the merged implementation in PR #341 and
PR #343 (hardened approval-binding checker, 18 vectors, decision bridge); this
milestone adds the remaining direction items without duplicating it.

Milestone 3 (Native Record Bridge: native CG-DECIDE/1 capture, exact bytes,
signature attribution, full tool-call binding, replay, trusted time and cold
reproduction bundle) is in [AER1-COREGUARD-MILESTONE3.md](AER1-COREGUARD-MILESTONE3.md).
