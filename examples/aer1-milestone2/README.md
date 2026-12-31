# AER-1 x CoreGuard — Milestone 2

Native authorization-to-execution proof built on
`examples/execution-assurance` and `examples/aer1-approval-binding`.

Status: synthetic reference implementation, offline, Node built-ins only.
Not a production authorization service.

## What this milestone adds

1. **Native CoreGuard decision.** `nativeDecisionRequest()` and
   `emitNativeDecision()` in `m2.mjs` take the verdict from CoreGuard's payment
   decision table (`packages/agent-commerce/decision.mjs`, CG-DECIDE/1). Only
   `ALLOW` maps to decision verdict `allow`. `ALLOW_UNVERIFIED`, `HOLD` and
   `DECLINE` map to `hold`, which the approval-binding bridge refuses to turn
   into an offer. The hand-picked verdict string is no longer the source.
2. **Three independent result axes.** `assessAxes()` returns Binding,
   Attribution and Temporal separately:
   - Binding: canonical decision bytes, attestation equals the decision,
     complete offer -> acceptance -> execution -> packet chain, allowed
     verdict.
   - Attribution: every record signature against the pinned anchor keys.
   - Temporal: an independent signed witness record, pinned by its own public
     key, observed inside the decision issue/expiry window and at or after the
     execution record. No witness means `UNVERIFIED`.
   `FULLY VERIFIED` is printed only when all three axes are `VERIFIED`. A
   verified chain and valid signatures with no time witness stay
   `Binding=VERIFIED, Attribution=VERIFIED, Temporal=UNVERIFIED`. UNKNOWN is
   never success.
3. **Single-use replay enforcement.** `claimSingleUse()` uses exclusive
   directory creation as an atomic claim over decision id plus nonce. Eight
   concurrent child processes race in the test and exactly one wins. Boundary:
   this is a same-host filesystem gate, not a distributed consensus store.
4. **Reciprocal reproducibility.** `exportReciprocalBundle(dir)` writes a flat
   folder with the pack, external anchor, `verify.mjs`, `assurance.mjs`,
   `chain.mjs`, `emit.mjs`, an optional witness and `MANIFEST.sha256`. The
   folder runs with `node` alone, with no CoreGuard service, account or
   network.

## Boundary

Synthetic fixtures and test keys only. A verified proof shows records match
pinned keys and one covered chain. It does not prove the work was correct,
that policy was fair, who operated either system, or that money moved.
Temporal validity is only as strong as the pinned witness key.
