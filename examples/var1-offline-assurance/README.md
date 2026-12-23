# VAR/1 offline assurance baseline

A small, deterministic report that answers one question for two evidence
profiles: **what can a third party with no account, no network and no access to
either party's systems check offline from the supplied bytes, and what can it
not check?**

It covers the two profiles named in the agentic-commerce-protocol #329 thread:

- `VAR/1` (CoreGuard's approval receipt, via the committed `var1-pilot-kit` fixture)
- `nachweis/v1` (Prokura's public demo export, via CoreGuard's profile resolver)

The report names every gap. The important one is time: an offline check can
recompute a record and a signature, but a record dated 2027-01-01 still verifies
at a supplied verifier clock of 2026-06-01 because `issued_at` is the signer's
own claim. An external clock or witness is what bounds that claim. This tool
does not supply one, and says so.

## Run

```
node examples/var1-offline-assurance/run.mjs          # check committed baseline.json
node examples/var1-offline-assurance/run.mjs --write  # rewrite baseline.json
node --test test/integrations/var1-offline-assurance.test.mjs
```

No network. No wall clock. No keys beyond the synthetic public test key in the
committed fixture.

Current result: **12/12 probes as expected, 11 established-offline facts,
12 named gaps**, and `baseline.json` reproduces byte for byte (sha256
`4a022920004931e14a691cb2bbf93113ed70d43f09b33f90433e6da33145f727`).

## Files

- `assurance.mjs` - the report builder for both profiles and their gap lists.
- `run.mjs` - prints the probes and checks the committed baseline.
- `baseline.json` - the generated report (deterministic, ASCII).
- `fixtures/var1-intent.json`, `fixtures/var1-receipt.json` - synthetic VAR/1
  receipt built by the pilot-kit code from seed `1111...1111` at
  `2026-06-01T00:00:00Z`. The receipt id is `urn:sha256:5ef76492...65cdb00`.
- `README.md` - this file.

The nachweis/v1 input is `test/fixtures/nachweis/demo-allow-reduced.json`
(reduced copy of `prokura-network/prokura-verify` at commit
`eecab7b86ed5f1b66ed40837866602cc8537ed29`, Apache-2.0; values unchanged, no
signature or credential material).

## What VAR/1 establishes offline

| Fact | Evidence in the report |
|---|---|
| Receipt body has canonical bytes and its digest recomputes | `body_digest` |
| Ed25519 attestation signature verifies over canonical JSON and binds the body digest | `attestation.subject` |
| Issuer key id is pinned by the verifier and trusted at the signed `issued_at` | `key_id`, `key_status=trusted` |
| Approval intent digest recomputes and matches the verifier's own intent | `intent_digest` |
| Executed fields equal approved fields and total equals line sum | `drift=[]`, `total_minor=12900` |
| Content-addressed id equals SHA-256 of the canonical envelope | `receipt_id` |

Probes: unsigned tamper fails body binding; a valid signature over a surcharged
execution fails with `total_minor` named; an unpinned key returns `NOT_CHECKED`,
not forged; a pin that starts after `issued_at` returns `not-yet-valid`; a
different verifier-held intent fails; and the future-dated receipt verifies.

## What VAR/1 does not establish offline

`ACCOUNTABLE_OWNER_NOT_ESTABLISHED`, `CLOCK_ANCHOR_MISSING`,
`KEY_STATUS_FRESHNESS_NOT_ESTABLISHED`, `POLICY_EFFECTIVENESS_NOT_ESTABLISHED`,
`GLOBAL_SINGLE_USE_NOT_ESTABLISHED`, `DELIVERY_AND_RAIL_SETTLEMENT_NOT_ESTABLISHED`.

Each gap in `baseline.json` states what is missing and what external
corroboration would close it.

## What nachweis/v1 establishes offline

The resolver recomputes the execution record named by `receipt_id`, recomputes
every record reached through `refId`, derives `intentHash` from
`decision.intent`, and reports drift (amount, currency, rail, payee). Probes:
clean allow passes; edited amount gives `HASH_MISMATCH` + `AMOUNT_DRIFT`; swapped
payee gives `HASH_MISMATCH` + `PAYEE_DRIFT`; a rewritten decision gives
`REF_HASH_MISMATCH`; an unknown id gives `RECORD_NOT_FOUND`.

## What nachweis/v1 does not establish offline

`SIGNATURE_NOT_CHECKED_BY_RESOLVER`, `REVOCATION_STATUS_NOT_CHECKED`,
`LOOKUP_ORIGIN_NOT_ESTABLISHED`, `CLOCK_ANCHOR_MISSING`,
`ACCOUNTABLE_OWNER_NOT_ESTABLISHED`, `POLICY_AND_DELIVERY_NOT_ESTABLISHED`.

Recomputing hashes catches an edited record, not one rewritten with a fresh
hash. Signature, credential proof, revocation and freshness need their own
checks or an external anchor.

## Boundary

This is a free, public baseline. It is **not** a Metrecept report, not an
NDA-scoped engagement, not a certification, not a legal opinion, and not
evidence of delivery, authority or settlement. No payment, partnership,
endorsement or adoption by Metrecept, Prokura or anyone else is claimed or
implied. The fixture orders are synthetic.

It was built after the paid-assurance offer in
`agentic-commerce-protocol/agentic-commerce-protocol#329` (comment
`7964262394`), to make the free half of that work reusable by anyone.
