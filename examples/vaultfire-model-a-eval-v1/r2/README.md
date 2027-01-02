# VF-CG-02-R2 fixture and sidecar contract

This folder defines the narrow sidecar layer for the separate no-cost
`VF-CG-02-R2` evaluation. It does not modify the evaluators, the `/4`
receiver schema or the 34-case mapping. The original receiver fixture, pins
and expected outcomes stay unchanged, and the original evaluation stays
`NOT_EVALUATED`.

## Contract

- **R2 receiver:** same `coreguard.vf-model-a.receiver-expectations/4` schema,
  distinct synthetic fixture identity, distinct issuer/key set and a fresh
  consumed replay digest disjoint from the original receiver.
- **A07 supplement:** schema `coreguard.vf-model-a.a07-supplement/1`. It
  carries the fictional A07 handoff preimage, the R2 receiver pin, the
  structured replay digest, the derived A07b handoff id and its distinct
  digest. The computed structured digest must equal the supplement field and
  the R2 receiver's consumed replay entry exactly.
- **Run manifest:** schema `coreguard.vf-model-a.r2-run-manifest/1`. It pins
  the R2 receiver, supplement, upstream revision manifest, frozen baseline
  and case mapping, marks the original evaluation `NOT_EVALUATED`, and names
  the original fixture for lineage only.
- **Reference fixtures:** `reference/` holds deterministic synthetic examples
  built by `build-reference-fixture.mjs`. They are not Vaultfire's files.
  `reference/` is excluded from `manifest.json` because the R2 run manifest
  pins the upstream revision manifest; keeping it inside would be circular.

## Pipeline use

All six R2 flags are optional and must be supplied together. With them,
`pipeline.mjs worksheet`, `evidence` and `evaluate` validate and bind the R2
receiver, supplement and manifest; `verify` revalidates them from the frozen
inputs and `--rerun` still requires byte-identical JS, Python and Go reports.

```text
--r2-manifest <file> --r2-manifest-sha256 <pin>
--a07-supplement <file> --a07-supplement-sha256 <pin>
--original-receiver <file> --original-receiver-sha256 <pin>
```

`pipeline.mjs intake` accepts roles `r2-receiver-expectations`,
`r2-a07-supplement` and `r2-run-manifest` with the same pin-before-parse
rules as the other roles.

For R2, `worksheet` takes the A07 preimage from the pinned supplement and
must produce all 33 entries `READY`; a conflicting `--a07-handoff-id` fails
with `R2_SUPPLEMENT_PREIMAGE_MISMATCH`. `evidence` requires the signed `A07`
payload to use that same preimage (`R2_A07_PREIMAGE_MISMATCH` otherwise).
`evaluate` adds the frozen supplement, run manifest and original receiver
(lineage) to the freeze manifest and records an `r2` block; `verify` checks
those digests and the contract again.

## Fail-closed codes

`R2_MANIFEST_PIN_MISMATCH`, `R2_MANIFEST_SCHEMA_INVALID`,
`R2_FIXTURE_IDENTITY_NOT_DISTINCT`, `R2_ISSUER_NOT_DISTINCT`,
`R2_REPLAY_NOT_FRESH`, `R2_RECEIVER_PIN_EQUALS_ORIGINAL`,
`R2_RECEIVER_PIN_BINDING`, `R2_SUPPLEMENT_PIN_BINDING`,
`R2_LINEAGE_PIN_MISMATCH`, `R2_UPSTREAM_PIN_MISMATCH`,
`R2_BASELINE_PIN_MISMATCH`, `R2_MAPPING_PIN_MISMATCH`,
`R2_RECEIVER_SCHEMA`, `R2_CURRENCY_INVALID`, `R2_ORIGINAL_STATUS_INVALID`,
`A07_SUPPLEMENT_RECEIVER_MISMATCH`, `A07_STRUCTURED_REPLAY_MISMATCH`,
`A07B_PREIMAGE_MISMATCH`, `A07B_REPLAY_COLLISION`,
`R2_SUPPLEMENT_PREIMAGE_MISMATCH`, `R2_A07_PREIMAGE_MISMATCH`,
`FREEZE_R2_BINDING_MISMATCH`.

## Boundaries

Synthetic fixtures and test keys only. No Vaultfire signature, approval,
partnership, investment, paid pilot or production authority is claimed. R2 is
a separate experiment and never substitutes for the original evaluation
result. Expected outcomes stay with Vaultfire; the evaluator never reads
them. Vaultfire's final R2 receiver and supplement bytes have not been
supplied yet; these reference files prove the contract and the pipeline
support. The exact artifacts will be frozen once both sides agree.
