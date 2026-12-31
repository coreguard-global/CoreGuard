# ALLIANCE-001 — Frozen Review Revision

Status: FROZEN BASELINE RECORD. Synthetic/offline review only. Production remains HOLD.

## Pinned baseline

- Base commit: `bc55f95d531038217451a728cbd0b433aceee499`
- Base tree: `bf45388d42d00e4b71f8780acf33fc47ff3678eb`
- Node version: `v24.22.1`
- Snapshot test count: `3333` (includes 7 new CG-TIME-001 acceptance tests)

## Frozen pilot inputs

- `scenarios.json`: `a5aaaa932c993c24bba8a32418675c1853221e1b6a60e5766f6b447893f33be8`
- `baseline-config.json`: `127210ecd673f72df83ed953504806eec2424b20faaa8b5425c9538ec02c7f74`
- `coreguard-config.json`: `61e7a5c7d2d0ddb3c3b61ecb61f24b5228e8bb90a3a4633c0d8eb8b5755edcfe`

## Change set under review

- CG-TIME-001 acceptance tests: `test/integrations/cg-time-001.test.mjs`.
- Scoping docs: KMS/HSM, HA storage, external pen-test scope, funded pilot plan.
- State snapshot re-pinned to 3430 tests.

## Rule

Review results apply only to this pinned revision and the listed inputs. Any change to code, tests, or frozen inputs needs a new pin. A synthetic result does not prove production enforcement.

## Note

The review candidate becomes the merge commit of this change. Re-anchor this record after merge if needed.
