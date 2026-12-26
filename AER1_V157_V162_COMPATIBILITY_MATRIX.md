# AER-1 v1.5.7 / v1.6.2 Compatibility Matrix

## Scope
Worktree: C:\Users\dell\AppData\Local\Temp\opencode\coreguard-aer1-work
Branch: aer1/v162-interop-hardening
Baseline HEAD: ebf4b8767dd675ffbb5d5254a547206d9e82750b

## Corpus Sources
- v1.5.7 (vendored): test/fixtures/aer1-corpus-v1.5.7 (kit 1.5.7, 72 files, 143 vectors, 146 checks, digest sha256:60bf73f325793e16843370cfa24903bb0d017525cb297e42bebc35857e2db0d2)
- v1.6.2 (vendored/public snapshot): test/fixtures/aer1-corpus-v1.6.2 (kit 1.6.2, 73 files, 144 vectors, 147 checks, digest sha256:90adb2fa49d6c5552c3884b18b34f66d1a00ec31414e551c5b7357276903b05d)

## Known Version Delta (intentional)

| Case | v1.5.7 | v1.6.2 | CG-AER1/1 (this branch) | Classification |
|---|---|---|---|---|
| payload-omits-issuer-claims.json / optional-inner-provenance.json (same schema-0.4 shape; inner issuer_claims.provenance_class absent) | INVALID (invalid/payload-omits-issuer-claims.json) | VALID (valid/optional-inner-provenance.json) | VERIFIED (accepts; follows v1.6.2 draft-26 optional inner-member behavior) | INTENTIONAL_VERSION_DELTA |

## Regression Guards (must remain)

| Case | Expected | Result |
|---|---|---|
| tampered-provenance.json (inner present, mismatched) | invalid / fail | PASS (rejected) |
| Present-but-mismatched inner issuer_claims.provenance_class (synthetic) | invalid / fail | PASS (rejected) |
| v1.6.2 optional-inner-provenance.json | verified / pass | PASS |
| All other v1.5.7 evaluated vectors (except known delta) | match corpus | PASS |
| All v1.6.2 evaluated vectors | match corpus | PASS |

## Test Version Pinning

| Test | Version intent | Notes |
|---|---|---|
| aer1-corpus-run.test.mjs | v1.6.2 default + integrity/count checks | Updated to v1.6.2 counts/digest. |
| aer1-record-checks.test.mjs | v1.5.7 fixture + v1.6.2 delta case | Keeps v1.5.7 fixture; documents known delta; adds v1.6.2 positive/negative cases. |
| aer1-interop.test.mjs | v1.5.7 kit/column interop | Keeps v1.5.7 kit pin; asserts only named delta as false-accept/divergence. |
| aer1-observation-join.test.mjs | v1.5.7 observation join | Keeps v1.5.7 pins; asserts named delta only. |
| aer1-observations.test.mjs | v1.5.7 ledger observations | Regenerated docs; no weakening. |
| others (id-binding/profile/resolution/timeline) | version-agnostic / existing fixtures | No version-delta changes. |
