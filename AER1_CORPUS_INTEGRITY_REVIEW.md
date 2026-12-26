# AER-1 Corpus Integrity Review

## Reviewed change
- scripts/aer1-corpus.mjs schema-0.4 evaluation no longer hardcodes \ows.length === 21\.

## Current guarantees
- Manifest is loaded from corpus-index.json and integrity check verifies per-file SHA-256 against manifest entries.
- evaluated_set_digest is recomputed from on-disk bytes and compared to manifest expected digest.
- Missing corpus-index.json => fail.
- Missing file during integrity scan => problem recorded.
- Hash mismatch => problem recorded.
- Digest mismatch => problem recorded.
- Schema-0.4 scanner: missing manifest-listed test-vector file => problem recorded.
- Schema-0.4 scanner: rows must equal discovered schema-0.4 record count (\ows.length === expectedCount && expectedCount > 0\); mismatch => problem.
- Per-row semantic mismatch => problem.
- Overall ok requires integrity.ok && evaluated family ok.
- Not-evaluated families are reported explicitly (not silently dropped).

## Residual risks / not fully enforced
- Unexpected extra files in directory are not explicitly rejected by integrity function (manifest-driven verification covers listed files; extra files not in manifest are ignored).
- Duplicate vector IDs/check IDs not globally enforced by this runner (would require per-vector schema-aware parsing).
- Corpus version/kit version consistency is reported but not hard-failed beyond digest/manifest checks.
- Runner denominator is row/family based in places; full per-check canonical accounting remains a Phase 3 gap.

## Verdict
Dynamic count is bounded by discovered manifest entries + integrity digest/file checks. It is safer than hardcoded 21 for version compatibility, but not a complete corpus-manipulation defense on its own.
