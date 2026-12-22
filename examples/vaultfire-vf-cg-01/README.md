# VF-CG-01 — Vaultfire x CoreGuard offline invoice fixture

Synthetic offline interoperability fixture for one invented invoice:
`VF-CG-01`, revision `2`, treasury `T-4`, payee `V-7` (altered to `V-8` in
Case 2), asset `TEST`, amount `4200` minor units, operation
`mock-prepare-payment`.

Files:

- `run.mjs` — builds the approval record, runs all cases, verifies the exact
  arc, and writes `artifacts.json`.
- `verify.mjs` — standalone re-verifier over the committed `artifacts.json`;
  recomputes every case with the public CoreGuard surface only.
- `artifacts.json` — committed evidence: full approval record, altered trace,
  self-consistent altered record, case outcomes, drift names, privacy boundary,
  determinism check.

Run:

    node examples/vaultfire-vf-cg-01/run.mjs
    node examples/vaultfire-vf-cg-01/verify.mjs

Report: `docs/VAULTFIRE-VF-CG-01-INTEROP-REPORT.md`.

No network, keys, wallets, real payments or funds. `VERIFIED` does not mean
`SAFE`. A canonical digest is not a zero-knowledge equality proof.
