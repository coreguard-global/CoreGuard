# BeyondGlobal / 0XCON — Replacing the Synthetic Expected Table

**Status:** procedure only. No external sending or publication has been performed. Production remains **HOLD**.
**Applies to:** `examples/execution-trust-comparative-pilot/` and the generated `CORE-SHIELD-002-Pilot/` package.

The shipped pilot uses **CoreGuard-authored synthetic reference inputs**. Its `scenarios.json` carries `status: "SYNTHETIC REFERENCE INPUTS — not BeyondGlobal/0XCON's independently authored expected table"` and `baseline-config.json` is a transparent synthetic stand-in (`model: "SYNTHETIC stand-in for BeyondGlobal-style controls"`). A real joint pilot requires BeyondGlobal/0XCON to author and freeze its own expected verdicts before any run. This document is the short replacement procedure.

## What changes

| File | What it is | Who authors it in a real pilot |
|---|---|---|
| `frozen-inputs/scenarios.json` | Scenario set + expected verdicts (`expected.*`) | **BeyondGlobal/0XCON** (expected fields only; scenario shapes may be reused) |
| `frozen-inputs/baseline-config.json` | Baseline control rules | **BeyondGlobal/0XCON** (real checklist/policy, or the stand-in kept with its label) |
| `frozen-inputs/coreguard-config.json` | Anchor/observer/role/verification/settlement policy | Joint; pin `reference_revision`/`reference_tree` to the revision under test |

Everything else (runner, arms, verifier, package layout) stays unchanged.

## Procedure

1. **Take a clean checkout** of CoreGuard at the pinned revision under test.
   ```text
   git checkout <pinned-commit>
   node --version   # record; must match the package's node_version
   ```

2. **Author the expected verdicts.** For every scenario in `examples/execution-trust-comparative-pilot/frozen-inputs/scenarios.json`, set the `expected.*` fields to the verdict BeyondGlobal/0XCON's own control set produces for that scenario (`decision`, `code`, `status`, `state`, `checks`, `missingFieldsIncludes`, `errorsInclude`, `rejectedIncludes`, `checked`, `trustAnchor`, `allowedCount`, `maxAllowed`, `parity`, `dr5Provenance`, `newClaimBlocked`, `sourceIndependence`). Keep `id`, `control`, `workflow`, `title`, `params` and `baselineFacts` as the shared scenario identity. Do not edit expected verdicts after the freeze.

3. **Replace the baseline.** Edit `frozen-inputs/baseline-config.json` so `rules` reflect BeyondGlobal/0XCON's real control model, or keep the synthetic stand-in and record that choice as a limitation. Update `model` to describe the real implementation.

4. **Flip authorship.** In `scenarios.json`, set `status` to a client-owned label (for example `"CLIENT-AUTHORED EXPECTED VERDICTS — BeyondGlobal/0XCON"`) and `authorship` to name the author and date. In `baseline-config.json`, set `boundaries.realBeyondGlobalImplementation` to `true` when a real implementation is used.

5. **Pin the revision.** In `frozen-inputs/coreguard-config.json`, set `reference_revision` and `reference_tree` to the commit and tree under test. The runner records `commit`/`tree` from `git HEAD` automatically.

6. **Re-freeze hashes.** Record the new SHA-256 of the three frozen files:
   ```text
   node -e "const c=require('node:crypto'),f=require('node:fs');for(const x of ['scenarios.json','baseline-config.json','coreguard-config.json'])console.log(x,c.createHash('sha256').update(f.readFileSync('examples/execution-trust-comparative-pilot/frozen-inputs/'+x)).digest('hex'))"
   ```
   Store these in the run record / pilot ticket.

7. **Run the pilot.**
   ```text
   node examples/execution-trust-comparative-pilot/run-pilot.mjs
   ```

8. **Verify the package independently.**
   ```text
   node examples/execution-trust-comparative-pilot/verify-package.mjs CORE-SHIELD-002-Pilot
   sha256sum -c CORE-SHIELD-002-Pilot/SHA256SUMS.txt
   node --test test/integrations/execution-trust-comparative-pilot.test.mjs
   ```

9. **Read the result honestly.**
   - `coreguard-semantic-match` must pass: CoreGuard's arm must match the client's expected verdicts. A mismatch is an open high finding that blocks go.
   - `zero-coreguard-false-allow` must pass: no ALLOW where HOLD was expected.
   - `fail-closed-100-percent` must pass for the required scenarios.
   - `no-open-high-finding` must pass.
   - `boundaries.production_status` must stay `HOLD`; no production approval, certification, payment-safety, funding, partnership or investment claim is added.
   - If CoreGuard mismatches the client's expected verdicts, that is a real finding to resolve before any go decision — not a verifier bug to silence.

## Re-running on a new pinned revision (CoreGuard side)

When CoreGuard itself advances, re-run the pilot so the package pins the new revision:

```text
node examples/execution-trust-comparative-pilot/author-frozen-inputs.mjs   # only if regenerating synthetic inputs
node examples/execution-trust-comparative-pilot/run-pilot.mjs
node examples/execution-trust-comparative-pilot/verify-package.mjs CORE-SHIELD-002-Pilot
```

The runner records `run.commit` and `run.tree` from `git HEAD`, re-hashes the frozen inputs and control modules, and refreshes `SHA256SUMS.txt`. Update `CORE-SHIELD-002-Pilot/README.md`'s pinned revision lines via the regenerated output (do not hand-edit). Confirm `test/integrations/execution-trust-comparative-pilot.test.mjs` passes.

## Boundaries (unchanged)

- Synthetic/offline only unless BeyondGlobal/0XCON supplies real inputs and a real baseline arm.
- No live funds, customer data, network call or production system.
- No production approval, certification, payment-safety, funding, partnership or investment claim.
- No package is sent or published externally by the runner.
- Production remains **HOLD**.
- Expected verdicts are compared on semantic statuses and codes; never signature bytes. Keys are synthetic per run and are never stored.
