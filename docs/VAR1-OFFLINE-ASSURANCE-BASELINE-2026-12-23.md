# VAR/1 offline assurance baseline - 2026-12-23

## What this is

A public, offline, deterministic baseline for the question raised by the paid
assurance offer in `agentic-commerce-protocol/agentic-commerce-protocol#329`
(comment `7964262394`): for approval and evidence records, **what can a third
party check offline, and what can it not check?**

It covers both profiles named in that offer:

- `VAR/1` approval receipt (`urn:sha256:5ef764922585a8dd51672a289b0503673d8e5c69864688d9b0c6d491e65cdb00`)
- `nachweis/v1` public demo export (`receipt_id` `3cbb6b2c1031230eb49f3f7169812d2cc9ffd9123ec140287739334bb4136e6b`)

Code: `examples/var1-offline-assurance/` (see its README). Evidence:
`examples/var1-offline-assurance/baseline.json` (sha256
`4a022920004931e14a691cb2bbf93113ed70d43f09b33f90433e6da33145f727`). Runner:
`node examples/var1-offline-assurance/run.mjs` (check) and `--write`. Test:
`test/integrations/var1-offline-assurance.test.mjs` (6 tests).

This is a free public baseline. It is not a Metrecept report, not an
NDA-scoped engagement, not a certification, not a legal opinion, and not
evidence of delivery, authority or settlement. No payment, partnership,
endorsement or adoption is claimed or implied. The orders are synthetic.

## Measured result

12/12 probes land where expected, 11 established-offline facts, 12 named gaps.
Two runs produce byte-identical `baseline.json`. The fixtures are pinned:
the VAR/1 receipt is built by the pilot-kit code from seed `1111...1111` at
`2026-06-01T00:00:00Z` with pinned key id
`503d8ee46d581c649966569ae095e27041de83322e8e0480e5539e00d2d5d874`; the
nachweis/v1 input is the reduced Apache-2.0 copy of Prokura's public demo at
`prokura-network/prokura-verify` commit `eecab7b86ed5f1b66ed40837866602cc8537ed29`.

## VAR/1: established offline

- body digest recomputes from canonical JSON (`body_digest=sha256:ac271dbc5681d2a719f22fc248efe0df89fe8cfb86df526e35291b21ad4cef90`);
- Ed25519 attestation verifies and binds the body digest, with `issued_at` equal to the attestation time;
- issuer key id matches the pinned key and is trusted at the signed `issued_at`;
- approval intent digest recomputes (`sha256:7785488116d1a6ce728a64a1a2d6bda5ec981e36788832cdd614d7e4837a876d`) and equals the verifier's own intent;
- executed fields equal approved fields (zero drift) and the executed total equals the line sum (12900);
- content-addressed id equals SHA-256 of the canonical envelope.

Probe outcomes:

| Probe | Result |
|---|---|
| `baseline_receipt` | `VERIFIED` |
| `future_dated_receipt` (signed 2027-01-01, supplied clock 2026-06-01) | `VERIFIED` |
| `unsigned_tamper_total` | `VERIFICATION_FAILED`, body-binding check fails |
| `resigned_drift_total` | `VERIFICATION_FAILED`, drift names `total_minor` |
| `unpinned_issuer` | `NOT_CHECKED`, `key_status=unknown` |
| `pin_outside_validity` | `VERIFICATION_FAILED`, `key_status=not-yet-valid` |
| `wrong_expected_intent` | `VERIFICATION_FAILED` |

## VAR/1: not established offline

- `ACCOUNTABLE_OWNER_NOT_ESTABLISHED` - a pinned key is not a named, accountable legal entity or an authority scope.
- `CLOCK_ANCHOR_MISSING` - the check consults no clock; `issued_at` is chosen and signed by the issuer. A receipt dated 2027-01-01 verifies at a supplied verifier clock of 2026-06-01. Only an external append-only clock or witness turns "signed" into "existed before time T".
- `KEY_STATUS_FRESHNESS_NOT_ESTABLISHED` - trust and revocation are only as fresh as the keyring snapshot; a later revocation cannot be seen offline without a newer trusted statement.
- `POLICY_EFFECTIVENESS_NOT_ESTABLISHED` - the record does not prove a policy or control was effective at execution.
- `GLOBAL_SINGLE_USE_NOT_ESTABLISHED` - the receipt alone cannot show consumption outside the logs the verifier sees.
- `DELIVERY_AND_RAIL_SETTLEMENT_NOT_ESTABLISHED` - no delivery and no rail movement are proven.

## nachweis/v1: established offline

The resolver recomputes the named execution record, recomputes every record
reached through `refId`, derives `intentHash` from `decision.intent`, and runs
the optional drift layer. Baseline resolves cleanly: `ok=true`, `codes=[]`,
decision `allow`, reasons `[OK]`, intent `MATCH`, drift empty.

| Probe | Result |
|---|---|
| `baseline_resolution` | `ok=true codes=[]` |
| `edited_amount` | `ok=false codes=[HASH_MISMATCH, AMOUNT_DRIFT]` |
| `swapped_payee` | `ok=false codes=[HASH_MISMATCH, PAYEE_DRIFT]` |
| `tampered_decision` | `ok=false codes=[REF_HASH_MISMATCH]` |
| `unknown_receipt_id` | `ok=false codes=[RECORD_NOT_FOUND]` |

## nachweis/v1: not established offline

- `SIGNATURE_NOT_CHECKED_BY_RESOLVER` - recomputing hashes catches edits, not a rewritten record with a fresh hash; server signature and mandate credential proof need their own verifiers and a pinned key.
- `REVOCATION_STATUS_NOT_CHECKED` - the credential status list is not fetched or validated offline.
- `LOOKUP_ORIGIN_NOT_ESTABLISHED` - the holder supplies the export; completeness and issuer origin are not proven by the bytes alone.
- `CLOCK_ANCHOR_MISSING` - `createdAt` and `exportedAt` are issuer assertions; no inclusion proof exists in the reduced export.
- `ACCOUNTABLE_OWNER_NOT_ESTABLISHED` - DIDs and a mandate name keys; the accountable legal entity needs external corroboration.
- `POLICY_AND_DELIVERY_NOT_ESTABLISHED` - gate state is an issuer assertion; policy effectiveness, delivery and rail settlement sit in other systems.

## What the paid external layer adds

The gaps above are not a defect in either profile; they mark the line between
offline consistency and external assurance. Three things sit beyond that line:
an accountable third party to scope and sign the review under NDA, a clock or
witness the issuer does not control that bounds when the record existed, and
independent corroboration of key ownership, authority and revocation. That is
the work a specialist assurance provider sells, and this baseline does not
replicate it.

For context, two public Metrecept surfaces were run locally and passed on
their own artifacts: `metrecept-sdk` 0.3.0 `metrecept demo` followed by
`metrecept verify` printed `VERIFIED` on its synthetic demo bundle (three-way
key split, mandate, chain continuity, RFC 6962 proofs, witness stub), and the
public `metrecept-evidence-pack-sample` verifier exited 0 with Checks 1-5 OK
on its sample pack, whose own output lists four items as NOT ESTABLISHED
offline (accountable owner, delegated authority, inline prevention, out-of-band
proxy bypass). Those runs are observations of public artifacts, not an
engagement or endorsement.

## Reproduce

`node examples/var1-offline-assurance/run.mjs --write`, then
`node examples/var1-offline-assurance/run.mjs`, then
`node --test test/integrations/var1-offline-assurance.test.mjs`.
