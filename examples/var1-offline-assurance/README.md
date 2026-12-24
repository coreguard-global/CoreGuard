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

## What VERIFIED means here

`VERIFIED` means **offline consistency only**: the supplied bytes, pinned key
and verifier's intent agree. It is not verified existence. The report prints
`offline_consistency: VERIFIED` beside `verified_existence:
NOT_ESTABLISHED_OFFLINE`, and names two headline risks:

- `OFFLINE_VERIFIED_IS_NOT_TIME_PROOF` - a receipt dated 2027-01-01 returns
  `VERIFIED` at a supplied clock of 2026-06-01 because `issued_at` is the
  signer's own claim and an offline check has no independent now.
- `PIN_VALIDITY_EVALUATED_AT_SIGNED_ISSUED_AT` - issuer key validity is judged
  against that signed `issued_at`, not an independent current time. A changed
  keyring window changes the verdict, and revocation is only as fresh as the
  supplied snapshot.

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
`3e7703b88b96d9b3c6c1043d6ce82f50b4d8e5abaaa40ced53b97115f8ccfcdf`).

## Files

- `assurance.mjs` - the report builder for both profiles and their gap lists.
- `run.mjs` - prints the probes and checks the committed baseline.
- `baseline.json` - the generated report (deterministic, ASCII).
- `fixtures/var1-intent.json`, `fixtures/var1-receipt.json` - synthetic VAR/1
  receipt built by the pilot-kit code from seed `1111...1111` at
  `2026-06-01T00:00:00Z`. The receipt id is `urn:sha256:5ef76492...65cdb00`.
- `handoff.mjs` - deterministic ZIP builder and verifier for external intake.
- `var1-assurance-handoff.zip` - the committed handoff archive (23,709 bytes,
  sha256 `895db6deba90d7bf07f98255bbbbee7d74ceefe0d31d88f5eb03073dc6415ab0`).
- `clock-anchor.mjs`, `clock-anchor-request.json` - external Merkle clock leaf
  request and offline RFC 6962 inclusion-proof verifier.
- `README.md` - this file.

`.gitattributes` pins `examples/var1-offline-assurance/** -text` so a Windows
checkout cannot turn LF fixtures or the archive bytes into CRLF.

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
The last probe is labelled `VERIFIED` for offline consistency only, never as
proof of existence.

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

## Handoff archive

Metrecept's sign-off in `agentic-commerce-protocol#329` (comment `7982392026`)
allows this sentence, without any wider partnership or endorsement claim:

> The free baseline covers what a stranger can check offline from the supplied bytes. Where a live dispute or a counterparty needs more — an existence time bound, or a signed report — that step is an external-assurance engagement; Metrecept's £250 evidence pack is one such layer.

The archive follows the intake shape proposed in that comment: VAR/1 receipt
and intent JSON, `baseline.json`, a pins file (issuer `key_id`, public key,
validity window) and a SHA-256 manifest naming each file and its source pin.

```text
node examples/var1-offline-assurance/handoff.mjs            # check committed ZIP
node examples/var1-offline-assurance/handoff.mjs --write    # rewrite committed ZIP
node examples/var1-offline-assurance/handoff.mjs --verify examples/var1-offline-assurance/var1-assurance-handoff.zip
```

The ZIP is STORE-only with fixed 2001-01-01 member timestamps, so two builds
are byte-identical. `manifest.json` does not hash itself; quote the archive
sha256 printed by the tool. The receipt fixture, intent, baseline and pins are
all pinned inside `manifest.json`. It contains no network call and no wall
clock.

## Clock anchor request and proof verifier

`clock-anchor-request.json` names the exact leaf for the synthetic fixture:
the raw 32 bytes of `body_digest=sha256:ac271dbc...4cef90`, with its RFC 6962
leaf hash. `clock-anchor.mjs` verifies a returned slot reference and inclusion
proof against that digest and, when a pinned provider root hash is supplied,
closes `CLOCK_ANCHOR_MISSING` for this record only. The other five VAR/1 gaps
stay open. Without a pinned root the proof is consistent but the root is not
trusted; the tool says so. No credential is stored in this repository.

```text
node examples/var1-offline-assurance/clock-anchor.mjs --request
node examples/var1-offline-assurance/clock-anchor.mjs --verify-evidence <evidence.json> --root <hex>
```

## External assurance

As agreed with Metrecept in the thread, with no broader claim: the free baseline
covers what a stranger can check offline from the supplied bytes. Where a live
dispute or a counterparty needs more — an existence time bound, or a signed
report — that step is an external-assurance engagement; Metrecept's £250
evidence pack is one such layer. No partnership, endorsement, adoption,
referral or revenue is claimed, and the boundary above stays as written.

## Boundary

This is a free, public baseline. It is **not** a Metrecept report, not an
NDA-scoped engagement, not a certification, not a legal opinion, and not
evidence of delivery, authority or settlement. No payment, partnership,
endorsement or adoption by Metrecept, Prokura or anyone else is claimed or
implied. The fixture orders are synthetic.

It was built after the paid-assurance offer in
`agentic-commerce-protocol/agentic-commerce-protocol#329` (comment
`7964262394`), to make the free half of that work reusable by anyone.
The intake ZIP follows the handoff shape proposed in comment `7982392026`;
the external naming sentence is used under the sign-off given in that comment.
