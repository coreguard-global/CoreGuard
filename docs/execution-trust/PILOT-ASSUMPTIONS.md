# CORE-SHIELD-001 Conditional Pilot: Replay, Identity and Authority Assumptions

This document records the assumptions agreed for the conditional synthetic
comparative pilot in the BeyondGlobal / 0XCON CORE-SHIELD-001 assessment. It
maps each assumption to the reference control that enforces it and to an
offline check that can be re-run by an assessor.

Scope: synthetic, offline, reference code only. This document is not a
certification, production approval, declaration of payment safety, or an
endorsement. Production financial integration remains on HOLD.

## Assumptions and enforcing controls

| Id | Pilot assumption | Enforcing control | Fail-closed behavior |
| --- | --- | --- | --- |
| A1 Replay state | Replay state survives process restart and partial or complete shard loss, or the fence refuses execution until state is reconciled. | `DistributedReplayFence(shards, { anchorPath })` in `packages/execution-trust/distributed-replay.mjs`. The anchor is a separately retained monotonic copy of accepted claims. | Missing or rolled-back shard state returns `INCONSISTENT` with `STATE_ROLLBACK` or `ANCHOR_ROLLBACK` and `executionAllowed: false`. `repair` refuses claims the anchor never recorded. |
| A2 Observer identity | Only independently provisioned observer identities count toward an UNKNOWN quorum, and each observation is bound to the exact operation and receipt. | `resolveUnknown({ unknownRecord, candidates, quorum, trustedSources })` in `packages/execution-trust/unknown.mjs`. | Candidates outside `trustedSources` are ignored with `CANDIDATE_SOURCE_UNTRUSTED`. Without a registry the result reports `sourceIndependence: "UNVERIFIED_SOURCE_LABELS"` so the caller can HOLD. |
| A3 Role authority | OWNER and BACKUP release seats use distinct actors and distinct public keys when policy requires independent principals. | `requireIndependentRoles: true` on policy snapshots and in `evaluateHoldDecisions(..., { requireIndependentRoles })` in `packages/hold-lifecycle/policy-authority.mjs`. | A reused actor or reused key fingerprint returns `HOLD` with `ROLE_INDEPENDENCE_VIOLATION` and `releaseAuthorized: false`. |
| A4 Settlement evidence | A recovery record reaches a financial conclusion only with the complete settlement evidence profile: chain, transaction, event, asset, payee, amount, finalized and observed tip heights, payer, credential digest and the committed nonce. | `verifyRecoveryEvidence` (DR5) in `packages/x402/delivery-recovery.mjs` with `DR_SETTLEMENT_EVIDENCE_FIELDS`. | Absent, `null` or partial evidence returns `NOT_RUN` and overall `PARTIAL`; malformed or conflicting evidence returns `FAIL` and `REJECTED`. DR5 reports `provenance: "NOT_EVALUATED"`. |
| A5 Verification anchor | Independent verification requires a continuity checkpoint and trust roots pinned by the relying party, not supplied only by the bundle. | `verifyContinuity` and `verifyBundle(bundle, { trustedKeyRegistry, requireTrustedRegistry })` in `packages/execution-trust/verifier.mjs`; standalone parity in `examples/execution-trust/verify-bundle.mjs`. | Missing checkpoint returns `CONTINUITY_CHECKPOINT_REQUIRED` with `checked: false`. A bundle key that does not match a pinned key returns `TRUSTED_KEY_MISMATCH`; a missing pinned registry under `requireTrustedRegistry` returns `TRUSTED_REGISTRY_REQUIRED`. |

## Operational conditions for the pilot

These are integration conditions for the pilot parties, not code features:

1. **Replay anchor storage.** `anchorPath` must be placed on storage that is
   not lost or rolled back together with the shard files. Both parties record
   the anchor location and the reconciliation procedure before any scenario
   runs. Re-initialization after state loss requires an explicit reconciled
   snapshot, never a silent fresh fence.
2. **Observer provisioning.** Observer identities are issued out of band by the
   pilot operator and passed as `trustedSources`. The pilot logs which observer
   produced each receipt. A label is not an identity.
3. **Authority registry.** Membership, key custody and revocation come from the
   pilot `keyRegistry` supplied to `evaluateHoldDecisions`. Policies that need
   independent principals set `requireIndependentRoles: true`. The pilot uses
   separate keys for OWNER, BACKUP and ESCALATION.
4. **Settlement evidence source.** The cold-check evidence is produced by the
   party that operates the chain watcher, not by the merchant asserting
   delivery. The pilot records the evidence source and the observation time
   separately from the record's signature time. DR5 checks completeness and
   consistency; chain finality and provenance remain the watcher's
   responsibility.
5. **Pinned trust roots.** Each relying party keeps its own copy of the key
   registry and the signed continuity checkpoint. Bundles supplied by the
   other party are verified against those pins.

## Re-run the assumptions check

The offline check uses Node built-ins, synthetic keys and temporary files only.
It performs no network call and writes no file in the repository.

```bash
node examples/execution-trust/pilot-assumptions-check.mjs
```

Exit code `0` means every gate (A1 to A5) held on the current code and the
JSON output has `ok: true`. Exit code `1` means at least one gate failed and
the `gates` array names the assumption and the observed status.

## Pilot acceptance gates

1. The assumptions check above passes on the frozen pilot revision.
2. Both parties freeze synthetic inputs, expected verdicts and the baseline
   before execution.
3. Both parties run paired offline workflows and record correctness,
   ambiguous-outcome handling, third-party reproducibility, reconciliation
   time and operating burden.
4. Integration proceeds only if incremental assurance is measurable against
   the existing payment and release controls and the added complexity is
   acceptable.

## Explicitly outside this pilot scope

Chain settlement finality and reorganization, trusted clocks and timestamp
witnesses, production HSM/KMS custody, multi-host availability and disaster
recovery, distributed Byzantine fault tolerance, human delivery
acknowledgement, live funds, and certification. These remain NOT RUN or NOT
ESTABLISHED.
