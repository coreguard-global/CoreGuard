# JWKS Snapshot and Key-Status Freshness

**Status:** design note, not a live integration. No network call is made by the verifier.

## Problem

`KEY_STATUS_FRESHNESS_NOT_ESTABLISHED` exists because a keyring snapshot is trusted
as supplied. A key revoked after the snapshot still looks trusted until a newer
revocation statement is supplied. An external clock can bound that snapshot: if the
digest of the JWKS response is sealed in the same slot as the record, the verifier
knows the key set existed at a time the issuer does not control.

## Canonical input

`verifyJwksSnapshotAnchor(input, options)` accepts one input shape:

- `input.jwks`: the JWKS response.
- `input.jwks_digest`: its pinned digest (optional; computed from `jwks` when absent).
- `input.clock_anchor_evidence`: the clock-anchor evidence for that digest.
- `input.active_kid`: the active key id (optional).
- `options.pinnedDigest`, `options.pinnedRootHash`, `options.sameSlotAs`,
  `options.expectedSlot`, `options.pinnedKid`, `options.pinnedKeyX`,
  `options.receiptId`: the pinned values.

Run:

```text
node examples/var1-offline-assurance/clock-anchor.mjs --verify-jwks-snapshot <snapshot.json> [--root <hex>] [--digest <hex>] [--slot <slot>] [--same-slot <slot>] [--kid <kid>] [--key-x <x>]
```

## Design

1. Canonicalize the JWKS response with sorted keys and hash it:
   `jwks_digest = sha256(canonicalJson(jwks))`.
2. Pin the digest, the active key id and key value in the verifier.
3. Seal `jwks_digest` as a Metrecept external leaf in the same slot as the
   record body digest. Both leaves share the slot reference and the pinned root,
   but have their own leaf index and inclusion proof.
4. Verify offline:
   - JWKS digest matches the pinned digest.
   - active key id and key value match the pinned key.
   - the clock-anchor evidence for `jwks_digest` verifies under the pinned root.
   - the slot reference matches the body slot when both are supplied.
5. If all checks pass, `KEY_STATUS_FRESHNESS_NOT_ESTABLISHED` closes for that
   pinned snapshot only.

## What still stays open

- Revocation or key rotation after the snapshot.
- The identity or authority behind the key.
- Policy effectiveness, delivery, settlement, and single use.

## Boundary

The digest proves the snapshot bytes. It does not prove the key holder's
identity, authority, or that the key was not later revoked. `VERIFIED` remains
consistency, not truth.