# Security Threat Model — Execution Trust Reference (Draft)

Status: INTERNAL REVIEW DRAFT. Not an external audit. Production remains HOLD.

## Scope

In scope: hold lifecycle, approval verification, temporal checks, evidence records, decision bridge, standalone verifier, local evidence store.

Out of scope: production deployment, live funds, customer data, key custody, availability of hosted services.

## Assets

- Approval authority and signing keys.
- Hold state and decision records.
- Evidence bundles and their digests.
- Trusted time witness evidence.
- Release and escalation decisions.

## STRIDE summary

| Threat | Example | Current control | Gap |
|---|---|---|---|
| Spoofing | Forged actor or key | Ed25519 signed approval bound to hold and actor | Key custody is reference only |
| Tampering | Changed record or clock | Record digest, canonical bytes, tamper checks | No external anchor for all records |
| Repudiation | Denied approval or release | Signed approval and decision record | No external timestamp authority connected |
| Information disclosure | Leaked keys or customer data | No secret material in bundles; synthetic data | No KMS/HSM; provider audit missing |
| Denial of service | Clock or witness unavailable | Fail closed HOLD | No availability design or SLA |
| Elevation of privilege | Role reuse or escalation abuse | Role separation and quorum checks | Needs external review |

## Open security gaps

1. Key custody: no managed KMS/HSM integration.
2. Time source: no connected independent time authority; witness is caller-supplied in reference tests.
3. Storage: single-node SQLite WAL, no multi-node HA.
4. Verification: internal tests only, no external penetration test.
5. Process: no formal incident response, access control, or certification evidence.

## Boundary

This document is an internal working draft. Internal tests and this model do not replace an independent security audit or certification.
