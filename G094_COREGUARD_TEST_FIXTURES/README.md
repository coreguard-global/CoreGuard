# G094/G095 CoreGuard Test Fixtures (20)

Deterministic fixtures exercised by `test/integrations/g095-coreguard-20-fixtures.test.mjs` (PASS).

Cases:
1. Allowed + confirmed execution evidence (EXTERNAL_SUCCESS_CONFIRMED)
2. Allowed + not yet executed (DISPATCH_PENDING)
3. Review-required blocked pending review
4. Explicitly denied action
5. Held action with unresolved evidence
6. Timeout after dispatch producing UNKNOWN (DISPATCHED_UNKNOWN)
7. Authoritative success reconciliation
8. Authoritative failure reconciliation
9. Tampered receipt bytes (AER-1 structural fail)
10. Invalid output/digest hash (CG-EVIDENCE/1)
11. Metadata/output hash mismatch (AER-1)
12. Invalid provenance class
13. Duplicate receipt identity (exact retry same digest -> ALREADY_APPLIED)
14. Stale evidence (rejected)
15. Replayed provider event (same event id + same digest -> ALREADY_APPLIED)
16. Conflicting evidence for same event identity (conflict, not confirmed)
17. Missing/unresolvable anchor (not verified)
18. Anchor not evaluated (not checked)
19. Valid receipt with insufficient authorization evidence (no auth claim)
20. Valid authorization with no proof of completed execution

Machine-readable result: `fixtures-results.json`.
