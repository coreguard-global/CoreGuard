# G-033.3E — Final Closure & PR Readiness

**Status:** focused hardening + verification (disposable worktree). Not production-ready.  
**Decision:** `G0333E_READY_WITH_LIMITATIONS`

## Baseline / isolation
- Original repo unchanged: `C:\REPO X\CoreGuard` `fix/0xcon-poc-p0-gaps` @ `b8f5157a05defe5a7dd7a7e95a2939cd6c4f305b`.
- G-033.3C preserved: `C:\Users\dell\AppData\Local\Temp\opencode\coreguard-g0333c-impl`.
- G-033.3D audit preserved: `C:\Users\dell\AppData\Local\Temp\opencode\coreguard-g0333d-audit\G0333D_INDEPENDENT_SECURITY_AUDIT.md`.
- New disposable worktree: `C:\Users\dell\AppData\Local\Temp\opencode\coreguard-g0333e-closure` @ `62ee440ffeec54fa3af30fad49b6b6d2d35bb1ff`.
- No commit/push/PR/merge/release/deploy.

## Final evidence-set semantics (v2)
- Manifest schema: `coreguard.evidence-set/1`; required item fields: `evidenceId,evidenceType,sourceId,digestAlgorithm,evidenceDigest,schemaVersion`; no extra fields.
- `digestAlgorithm` must be `sha256`; `evidenceDigest` must be `sha256:<64hex>`; `schemaVersion` must be `"1"`.
- Duplicate `evidenceId` => reject. Duplicate `evidenceDigest` => reject.
- Empty evidence manifest => **fail closed** (`EMPTY_EVIDENCE_SET_NOT_ALLOWED`). Null/missing manifest => fail closed.
- Canonical order: sort by (`evidenceId`,`evidenceDigest`). `evidenceSetDigest = digestObject(canonicalManifest)` bound in attestation.
- Verifier requires manifest/receipt evidence-set exact match (sorted) and requires recomputed decision evidence digest present.
- Receipt v1 unchanged.

## Empty-set policy
- Conservative default selected: v2 authenticity requires >=1 valid evidence item. No implicit empty/omitted/null/alternate-serialization bypass.
- Rationale: existing PA decision flow requires money evidence; empty set would be semantically ambiguous.

## Independent evidence test matrix (G-033.3E)
| Test | Mutation | Digests recomputed | Original attestation retained | Expected | Actual |
|---|---|---:|---:|---|---|
| E1 empty manifest | items=[] | rebuilt bundle | yes | fail closed EMPTY_EVIDENCE_SET_NOT_ALLOWED | PASS |
| E2 missing manifest | delete manifest | no | yes | fail closed | PASS |
| E3 null manifest | manifest=null | no | yes | fail closed | PASS |
| E4 duplicate evidenceId | builder input | n/a | n/a | DUPLICATE_EVIDENCE_ID | PASS |
| E5 duplicate digest | builder input | n/a | n/a | DUPLICATE_EVIDENCE_DIGEST | PASS |
| E6 reorder | reorder items | n/a | n/a | deterministic same digest | PASS |
| E7 removal | items=[] | rebuilt bundle | yes | fail closed | PASS |
| E8 extra item | push item | rebuilt bundle | yes | fail closed | PASS |
| E9 type substitution | evidenceType changed | no rebuild needed | yes | fail closed | PASS |
| E10 source substitution | sourceId changed | no | yes | fail closed | PASS |
| E11 alg substitution | digestAlgorithm=md5 | no | yes | fail closed | PASS |
| E12 invalid digest | bad digest | no | yes | fail closed | PASS |
| E13 cross-operation reuse | op/id changed | rebuilt bundle | yes | authenticity invalid | PASS |
| E14 evidenceSetDigest mutation | signed payload digest changed | no | mutated | BUNDLE_AUTHENTICITY_INVALID | PASS |
| E15 identical content diff IDs | builder input | n/a | n/a | DUPLICATE_EVIDENCE_DIGEST | PASS |

## Regression / verification
- `node --test test/integrations/payment-assurance-g0333e-evidence-semantics.test.mjs` => 15 pass, 0 fail.
- `node --test` (G-033 v1 + G-033.3/G-033.3A/G-033.3C + G-033.3E + PA regressions: 9 files) => 79 pass, 0 fail.
- `npm ci` (existing lockfile) => exit 0.
- Full suite attempt `node --test` => exit 1; tail failure `test/p2/consensus/combiner.test.js` syntax error (`const TOKEN = CONSENSUS_TOKEN Fusion;`) present in original baseline repo. Pre-existing baseline issue, not regression.
- `node scripts/ladder/claim-registry.mjs --audit` => PASS.
- `node scripts/boundary-audit.mjs` => PASS (3125 files scanned, 0 violations).

## Registry trust contract (unchanged, explicit)
- Registry digest pin / minRegistryIssuedAt enforced only when independently trusted config is supplied.
- Missing issuedAt fails closed when min required.
- Stateless verifier cannot maintain persistent monotonic registry version.
- Bundle-supplied registry cannot establish trust.
- Persistent rollback prevention: NOT_BUILT.

## Canonicalization
- CG-CANONICAL-JSON/1 retained. No Receipt v1 digest semantic change. No RFC 8785 claim.

## Compatibility
- Receipt v1 unchanged.
- v2 additive attestation + canonical evidence manifest; v1 integrity-only behavior preserved.

## Known limitations
- RFC 8785 JCS: NOT_VERIFIED/NOT_BUILT.
- Persistent rollback protection: NOT_BUILT.
- Full suite not cleanly green due pre-existing baseline `combiner.test.js` syntax error.
- Signed registry chain / TSA / key custody / Python parity: NOT_BUILT.

## Safe external claims
- Reference/synthetic: v2 bundle authenticity binds canonical evidence manifest and fails closed on tested empty/duplicate/substitution/rewrap/parser-bypass cases; raw-byte strict parsing required for v2 authenticity API/CLI; receipt v1 unchanged.
- Prohibited: production-ready, certified, tamper-proof, fully secure, RFC 8785 compliant, persistent rollback protection, trusted time/TSA.

## PR readiness recommendation
**Ready for a separately authorized PR preparation step (docs/code packaging only), with limitations explicitly carried forward.** Do not claim full-suite green (pre-existing baseline syntax error) or production/security certification.
