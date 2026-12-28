# AER-1 Reciprocal Test Package — Run Report

- Generated: 2026-12-28T23:11:02.135Z
- Node: v26.15.1
- Result: **PASS**

## AER-1 corpus (v1.6.2)
- integrity ok: true
- digest: `sha256:90adb2fa49d6c5552c3884b18b34f66d1a00ec31414e551c5b7357276903b05d`
- expected: `sha256:90adb2fa49d6c5552c3884b18b34f66d1a00ec31414e551c5b7357276903b05d`
- notEvaluatedVectors: 0
- evaluated families:
  - merkle: ok=true rows=9 problems=0
  - unicode: ok=true rows=5 problems=0
  - anchor: ok=true rows=8 problems=0
  - anchored: ok=true rows=6 problems=0
  - schema-0.4: ok=true rows=22 problems=0
  - schema-0.3/0.2: ok=true rows=37 problems=0
  - chain-vectors-v1: ok=true rows=7 problems=0
  - chain-vectors-v07: ok=true rows=28 problems=0
  - commitment-vectors: ok=true rows=8 problems=0
  - workflow-merkle-seq-output-v1: ok=true rows=8 problems=0
  - id-binding: ok=true rows=6

## CoreGuard fixtures (20)
- pass: 20/20
- PASS F01 allowed + confirmed execution evidence
- PASS F02 allowed but not yet executed
- PASS F03 review-required blocked pending review (real control-plane path)
- PASS F04 explicitly denied action (real control-plane path)
- PASS F05 held action with unresolved evidence (real decision path)
- PASS F06 timeout after dispatch producing UNKNOWN
- PASS F07 authoritative success reconciliation
- PASS F08 authoritative failure reconciliation
- PASS F09 tampered receipt bytes (AER-1 structural fail)
- PASS F10 invalid digest/hash (CG-EVIDENCE/1)
- PASS F11 hash mismatch (AER-1)
- PASS F12 invalid provenance class
- PASS F13 duplicate receipt identity (exact retry same digest)
- PASS F14 stale evidence
- PASS F15 replayed provider event (same event id + same digest)
- PASS F16 conflicting evidence for same event identity
- PASS F17 missing or unresolvable anchor
- PASS F18 anchor not evaluated
- PASS F19 valid receipt with insufficient authorization evidence (real gate path)
- PASS F20 valid authorization with no proof of completed execution (real control-plane+storage path)

## Boundaries / non-claims
- This package uses local temp SQLite files only (no external DB/service).
- PASS means these fixtures matched expected outcomes in this run. Not a production-readiness, external-audit, or blanket conformance claim.
