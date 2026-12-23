# VF-CG-01 — Vaultfire x CoreGuard offline invoice conformance fixture

Synthetic offline conformance fixture for one invented invoice using the
VF-CG-01 values proposed by Vaultfire: `VF-CG-01`, revision `2`, treasury
`T-4`, payee `V-7` (altered to `V-8` in Case 2), asset `TEST`, amount `4200`
minor units, operation `mock-prepare-payment`.

Scope boundary: this is an independent conformance exercise built from the
proposed fixture values. No data, code, endpoint or message was exchanged
with Vaultfire. It is not a live integration, a bilateral interoperability
test, or a Vaultfire endorsement.

Files:

- `run.mjs` — builds the approval record, runs all cases, verifies the exact
  arc, and writes `artifacts.json`.
- `verify.mjs` — standalone re-verifier over the committed `artifacts.json`;
  re-derives every case using CoreGuard's published verification
  implementation. It is standalone in execution from the generator, but it
  is not an independent third-party implementation.
- `artifacts.json` — committed evidence: full approval record, altered trace,
  self-consistent altered record, case outcomes, drift names, privacy boundary,
  determinism check.

Run:

    node examples/vaultfire-vf-cg-01/run.mjs
    node examples/vaultfire-vf-cg-01/verify.mjs

Report: `docs/VAULTFIRE-VF-CG-01-CONFORMANCE-REPORT.md`.

No network, keys, wallets, real payments or funds. `VERIFIED` does not mean
`SAFE`. This fixture proves approval-to-execution data binding and drift
detection; it does not prove invoice confidentiality or a cryptographic
equality proof that hides the invoice values. A canonical digest is not a
zero-knowledge equality proof.

Those three gaps (privacy-preserving equality, an independent verifier, and
approver identity and authority) are addressed by the follow-up fixture
`examples/vaultfire-vf-cg-02-private-equality/` and its report
`docs/VAULTFIRE-VF-CG-02-PRIVATE-EQUALITY-REPORT.md`. That fixture is also
synthetic offline conformance evidence and exchanges nothing with Vaultfire.
