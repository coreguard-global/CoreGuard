# Pilot Dry-Run (No Customer / NOT_PROVEN)

This is a reproducible internal dry-run of the pilot acceptance flow. It is NOT a paid customer, NOT commercial validation, and NOT production proof.

## Command
```text
node scripts/pilot-dry-run.mjs --out artifacts/pilot-dry-run
```

## What it does
- Runs the AER-1 reciprocal package (20 fixtures + corpus check).
- Generates boundary evidence bundle manifest (hashes).
- Writes a timestamped dry-run acceptance record with pass/fail and hashes.

## Acceptance criteria (machine-checked)
- reciprocal package ok=true (20/20, corpus ok, 0 NOT_CHECKED).
- evidence bundle manifest generated.
- record contains hashes and explicit NOT_PROVEN boundary labels.

## Status
Paid customer/commercial validation: **NOT_PROVEN**.
