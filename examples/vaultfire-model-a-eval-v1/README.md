# Model A evaluation revision v1 — external inputs

This folder is the separately pinned evaluation revision for the Vaultfire
Model A evaluation. It consumes Vaultfire's external receiver fixture and
external evidence package, checks them against out-of-band pins, and emits an
actual-decision report with `NOT_EVALUATED` preserved. The expected-outcome
table stays with Vaultfire and is never read by the evaluator.

Status: synthetic/offline reference, proposed and not jointly approved. No
payment, approval, escrow, settlement, delivery or production authority. The
frozen v0.7 baseline in `examples/vaultfire-model-a/` is untouched.

Start here:

- `EVALUATION_REVISION.md` — revision pin, scope and boundaries.
- `external-input-schema-v1.json` — input contract with types, required
  fields, canonicalization/hash rules and binding rules.
- `case-mapping-v1.json` — 34-case one-to-one mapping.
- `report-schema-v1.json` and `report-example-v1.json` — actual report shape
  and synthetic example.
- `REGRESSION.md` — reproducible commands and required regressions.

The evaluator CLI also takes `--expected-revision-manifest-sha256 <pin>`
(required; verifies the pinned evaluation manifest) and optional
`--replay-store <path>` (persists accepted replay digests across runs).
Ed25519 issuer keys use one strict format in all three implementations: base64
of exactly 32 raw public-key bytes. Invalid keys, small-order points and
malformed signatures are rejected with the same codes in JS, Python and Go.

Run the offline regression:

```text
REQUIRE_GO=1 GO=go node examples/vaultfire-model-a-eval-v1/run.mjs
```

Expected final line: `EVAL-V1-REGRESSION: OK (0 failure(s))`. Omit
`REQUIRE_GO=1` only for a local run without Go; the dedicated CI jobs require
Go and fail instead of skipping it.
