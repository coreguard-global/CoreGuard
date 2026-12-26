# AER-1 v1.6.2 Divergence Resolution (G-001)

## Baseline
- Worktree: C:\Users\dell\AppData\Local\Temp\opencode\coreguard-aer1-work
- Branch: aer1/v162-interop-hardening
- HEAD: ebf4b8767dd675ffbb5d5254a547206d9e82750b
- Initial suite (before this closure pass's final test/doc alignment): 5 failures, all from one version-semantic delta.

## Divergence
- v1.6.2 schema-0.4 vector: base/test-vectors/valid/optional-inner-provenance.json
- Expected (v1.6.2): verified
- Observed before fix: invalid (reason: provenance_class matches the committed issuer_claims)
- Root cause: CG-AER1/1 required issuer_claims.provenance_class binding whenever schema 0.4; v1.6.2/draft-26 makes inner member optional when absent.

## Fix
- packages/agent-commerce/aer1.mjs: binding check applies only when both issuer_claims.provenance_class (inner) and outer provenance_class are present. Mismatch still fails. Absent inner member is accepted (v1.6.2).
- scripts/aer1-corpus.mjs: schema-0.4 row accounting tightened (no hardcoded 21; requires discovered count match and reports missing files). Prevents silent drop while supporting v1.5.7/v1.6.2 counts.
- Default corpus moved to v1.6.2 fixture; v1.5.7 fixture retained.

## v1.5.7 Compatibility
- v1.5.7 corpus run: integrity PASS; 1 known delta only (payload-omits-issuer-claims.json now verified under v1.6.2 semantics). All other evaluated rows pass.
- v1.6.2 corpus run: integrity PASS; all evaluated rows pass (schema-0.4 22/22).

## Security Invariants Preserved
- Tampered/mismatched inner provenance still fails.
- No false-accept regression beyond the named, documented v1.5.7->v1.6.2 delta.
- No tests skipped/weakened; assertions updated to be explicit and version-aware.
