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
  request and offline RFC 6962 inclusion-proof verifier. The request now uses
  Metrecept's published external-leaf encoding (sha256 `30cd6d9a...`).
- `metrecept-exhibit.mjs`, `metrecept-clock-exhibit.json` - offline verifier and
  captured evidence for Metrecept's live slot `20261222T23Z` exhibit (capture
  sha256 `ce650c297175f0aef632a6a957c4caf2c6094f246ff2fc35fc4590fc082bb8cc`).
- `clock-anchor-evidence-20261224T02Z.json` - captured Metrecept anchor for the
  synthetic VAR/1 fixture; slot `20261224T02Z`, external leaf index 0, root
  `efca2108...3674`, capture sha256
  `1243ced171b3511fcdcd17c4389887eadc5d59dcce20f7b1861bf76636b09151`. Verified
  by `node examples/var1-offline-assurance/clock-anchor.mjs --verify-fixture-anchor`.
- `bitcoin-block-header-981385.json` - raw 80-byte Bitcoin block header for the
  fixture anchor (merkle root, proof-of-work block hash and timestamp check).
- `ots-proof.mjs` - independent OpenTimestamps proof parser, pending/upgrade
  chain walker, and Bitcoin block-header verifier. No API flag is trusted.
- `rfc8785-jcs.mjs` - strict JSON parser and RFC 8785 JCS canonicalizer used by
  the JWKS snapshot manifest.
- `metrecept-jwks-snapshot-manifest-exercise.json` - local dual-digest (raw +
  JCS) JWKS manifest exercise with two same-slot leaves. Not a Metrecept seal.
- `README.md` - this file.
- Digest mapping note for ACP #340: `docs/ACP-340-EVIDENCE-DIGEST-MAPPING.md`.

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

`clock-anchor-request.json` names the exact leaf for the synthetic fixture
`body_digest=sha256:ac271dbc...4cef90` using Metrecept's published external-leaf
encoding: `leaf = SHA-256('metrecept-clock-external-leaf/v1' || digest32)`
(`d213051b20c129aa8a742719501adad349c30e5060ca736dfd047d8abd96c034`), then the
RFC 6962 tree leaf hash `SHA-256(0x00 || leaf)`
(`efca21082edbe4474732dbfcfda595f75a3387253525cad80632e8e241513674`). The request
sha256 is `30cd6d9a6d4eb554d35677a9a2c1b2520c63e85ced2be37382b0e693fbc9c3dc`.
`clock-anchor.mjs` verifies a returned slot reference and inclusion proof
against that digest and, when a pinned provider root hash is supplied, closes
`CLOCK_ANCHOR_MISSING` for this record only. The other five VAR/1 gaps stay
open. Without a pinned root the proof is consistent but the root is not
trusted; the tool says so. No credential is stored in this repository.

```text
node examples/var1-offline-assurance/clock-anchor.mjs --request
node examples/var1-offline-assurance/clock-anchor.mjs --verify-evidence <evidence.json> --root <hex>
```

## Metrecept live clock exhibit

Metrecept's follow-up on `agentic-commerce-protocol#340` (comment
`7974162014`) points at slot `20261222T23Z`. The capture
`metrecept-clock-exhibit.json` records the public responses and the verifier
`metrecept-exhibit.mjs` checks them offline:

- the EdDSA receipt JWS from `/v1/public/demo/receipts` hashes to
  `a23783e0c7f8ff3cd1ccc85e33d69c212152f9c0ea6c816a72e48e46f35ff152` and its
  signature verifies under the active JWKS key `M-PUkB...VrM` (SPKI sha256
  `ffcb07e1...`); the payload is `cache_miss`, `synthetic=true`,
  `mock_provider`, so this is provider-owned demo evidence, not a production
  payment;
- the leaf is `f09d9916...89d26`, the single-leaf RFC 6962 root is
  `78a57f49...4975f`, and the empty proof with `leaf_count: 1` verifies;
- all three OTS attestation headers carry root `78a57f49...4975f`; alice and
  bob attest block `981250`; the captured Blockstream statuses report both
  calendar transactions (`c56006cb...75b0a`, `dc49ea8c...53b355`) confirmed in
  block `981250` under one block hash. OTS block-header validation itself needs
  an OTS/Bitcoin verifier, which this offline tool is not.

```text
node examples/var1-offline-assurance/metrecept-exhibit.mjs
node examples/var1-offline-assurance/metrecept-exhibit.mjs --verify-exhibit <capture.json>
```

This closes `CLOCK_ANCHOR_MISSING` for that exhibit only. The other five gaps
stay open; in particular the JWKS is a live snapshot, not a time-anchored key
status statement. See `docs/ACP-340-EVIDENCE-DIGEST-MAPPING.md` for the carried
`evidence.record_digest` versus profile-internal digest mapping.

## Synthetic fixture anchor (slot 20261224T02Z)

Metrecept sealed the synthetic VAR/1 fixture body digest
`sha256:ac271dbc...4cef90` as leaf `d213051b...c034` at index 0 in slot
`20261224T02Z`. The capture `clock-anchor-evidence-20261224T02Z.json` was taken
after the slot committed:

```text
node examples/var1-offline-assurance/clock-anchor.mjs --verify-fixture-anchor
```

The verifier recomputes the leaf with Metrecept's published encoding, checks
the single-leaf RFC 6962 root `efca2108...3674`, parses each detached OTS proof
tree, follows the pending calendar commitment into the calendar upgrade proof,
and checks that alice and bob reach Bitcoin block-header attestations at height
`981385` with the merkle root of the raw 80-byte block header
(`af145b7f...d9a8` internal, `a8d993c8...14af` display). It also checks the
block hash, timestamp, and the captured Blockstream statuses for the alice and
bob calendar transactions (`85e5f1fe...b121`, `e24d10dc...e33a`). It returns
`EXTERNALLY_ANCHORED_OTS_AND_BITCOIN_FIXTURE` and closes
`CLOCK_ANCHOR_MISSING` for the synthetic fixture only; the other five gaps stay
open. The finney upgrade proof reaches height `981394` and is still a later
attestation, so it is not used to close the slot. No credential is stored in
the repository; the scoped design-partner key stays in an environment variable
outside the repo and public thread.

To re-fetch the block header and both transaction statuses from Blockstream at
verification time instead of relying only on the committed capture:

```text
node examples/var1-offline-assurance/clock-anchor.mjs --verify-fixture-anchor --live
```

The full independent report is `docs/METRECEPT-INDEPENDENT-VERIFICATION-REPORT.md`.

For the three-way comparison workspace (CoreGuard, Prokura, Correctover, with
Metrecept as the external clock), see in-repo
`docs/THREE-WAY-BOUNDARY-MATRIX.md` and `spec/three-way-boundary-matrix-v0.1.json`;
run `node examples/three-way-boundary/run.mjs`.

## JWKS snapshot and key-status freshness

`clock-anchor.mjs` supports both the earlier single-digest exercise and the
dual-digest manifest (`CG-VAR1-JWKS-SNAPSHOT-ANCHOR/2`):

- `raw_digest` = domain-separated SHA-256 of the exact HTTP response bytes;
- `jcs_digest` = domain-separated SHA-256 of the RFC 8785 JCS UTF-8 form;
- both leaves are anchored in the same slot under one pinned root;
- both digests, the active key id, and the key value are pinned by the verifier.

Run the legacy exercise:

```text
node examples/var1-offline-assurance/clock-anchor.mjs --verify-jwks-snapshot metrecept-jwks-snapshot-exercise.json [--root <hex>] [--digest <hex>] [--slot <slot>] [--same-slot <slot>] [--kid <kid>] [--key-x <x>]
```

Run the dual-digest manifest exercise:

```text
node examples/var1-offline-assurance/clock-anchor.mjs --verify-jwks-manifest metrecept-jwks-snapshot-manifest-exercise.json [--root <hex>] [--raw-digest <hex>] [--jcs-digest <hex>] [--slot <slot>] [--same-slot <slot>] [--kid <kid>] [--key-x <x>]
```

This bounds key status for that pinned snapshot only. It does not prove
absence of silent compromise before revocation is published, identity or
authority, later rotation, or detect split-view equivocation. The committed
manifest is a local exercise, not a live Metrecept seal. Design and boundary:
`docs/JWKS-SNAPSHOT-KEY-FRESHNESS.md` and `spec/jwks-snapshot-anchor-v0.2.json`.
The earlier `spec/jwks-snapshot-anchor-v0.1.json` remains as history.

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
