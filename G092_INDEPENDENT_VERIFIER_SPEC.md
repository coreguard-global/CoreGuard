# G092 - Independent Verifier Spec

## Goal
A separately executable verifier that can validate exported evidence without CoreGuard DB access.

## Inputs (bundle)
- Manifest (version, producer, export time, hash algorithm, files).
- Evidence envelopes (CG-EVIDENCE/1).
- Trust store snapshot (public keys + validity/revocation metadata) or signed trust anchor.
- Receipt/lifecycle linkage records (operation/attempt/outbox/replay/decision records) as exported JSON.
- Optional hash chain / audit records.

## Checks
- Canonicalization validity.
- Payload digest recomputation.
- Signature verification.
- Key trust/validity/revocation/expiry/binding.
- Identity binding (tenant/op/attempt/outbox/provider/event).
- Replay/conflict detection by (tenant,provider,provider_event_id) + digest.
- Missing/reordered/tampered record detection.
- Deterministic verdict output.

## Outputs
- Machine-readable report (JSON) + human summary (MD).
- Per-evidence status: VERIFIED / INVALID_SIGNATURE / DIGEST_MISMATCH / UNTRUSTED_KEY / REVOKED_KEY / STALE_EVIDENCE / REPLAYED_EVIDENCE / IDENTITY_MISMATCH / ...
- Overall verdict: PASS/FAIL/INCONCLUSIVE with reasons.

## Constraints
- No CoreGuard DB access.
- No network trust required for offline verification when trust store is included.
- No custom crypto.
- Same fixture verified by second implementation/library where feasible.

## Current state
- Verifier packages exist (`packages/verifier`, `packages/independent-verifier`, verifier-c/go) but end-to-end CG-EVIDENCE/1+v2 lifecycle bundle verifier is not fully productized/validated in this run.
