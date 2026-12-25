# JWKS Snapshot Anchoring and Key-Status Freshness

**Status:** locally implemented and tested; **not** a live Metrecept seal. The committed exercise uses a synthetic slot. No credential is stored in the repository, and no network call is required for the offline verifier.

**Spec:** `CG-VAR1-JWKS-SNAPSHOT-ANCHOR/2` (machine-readable: `spec/jwks-snapshot-anchor-v0.2.json`).

## Problem

`KEY_STATUS_FRESHNESS_NOT_ESTABLISHED` exists because a keyring snapshot is trusted as supplied. A key revoked after the snapshot still looks trusted until a newer revocation statement is supplied. An external clock can bound that snapshot: if a digest of the published JWKS response is sealed in the same slot as the record, the verifier knows that snapshot existed no later than slot T, using a time the issuer does not control.

## Decision: two domain-separated digests, one slot

The protocol uses both representations. Neither can replace the other.

| Digest | Input | Purpose |
|---|---|---|
| `raw_digest` | `SHA-256("CG-VAR1:JWKS-SNAPSHOT:RAW:V1\0" \|\| exact HTTP response body bytes)` | Preserves the exact representation the endpoint returned. |
| `jcs_digest` | `SHA-256("CG-VAR1:JWKS-SNAPSHOT:JCS:V1\0" \|\| RFC 8785 JCS UTF-8)` | Gives independent implementations one deterministic representation. |

The plain body hash (`raw_http_body_sha256`) and the plain JCS hash (`jcs_canonical_sha256`) are reported for diagnostics. They are not the values submitted for anchoring. Metrecept's leaf encoding then applies to each domain-separated digest:

```text
leaf = SHA-256("metrecept-clock-external-leaf/v1" || digest32)
rfc6962_leaf_hash = SHA-256(0x00 || leaf)
```

Both leaves are anchored under one root in the same clock slot. If the provider can only anchor one value in the slot, the JCS digest is the preferred external commitment and the raw digest stays in the manifest; that state does **not** close `KEY_STATUS_FRESHNESS_NOT_ESTABLISHED` under this spec.

## RFC 8785 implementation notes

The old `stableStringify` helper only sorted keys. It was never a conformant JCS implementation and is retained only for old callers. The new module `examples/var1-offline-assurance/rfc8785-jcs.mjs` implements the rules the verifier depends on:

- strict JSON parsing with **duplicate-key rejection** (`JCS_DUPLICATE_KEY`);
- rejection of lone UTF-16 surrogates and non-finite numbers;
- UTF-16 code-unit key ordering, not locale ordering;
- array order preserved;
- ECMAScript number serialization, with `-0` serialized as `0`;
- minimal JSON string escaping and literal UTF-8 for other scalar values;
- rejection of values outside the JSON data model (`undefined`, functions, symbols, BigInt, non-plain objects).

The test suite covers key-ordering, number, and string-escape vectors plus duplicate-key, surrogate, number-range, domain-separation, tamper, and CLI negative cases. Tests do not prove universal RFC 8785 conformance for every possible input; they pin the rules used by this verifier and invite the same vectors to be run on the other side before freezing the format.

## Manifest

`buildJwksSnapshotManifest(rawBody, { activeKid })` returns:

- `spec`, `rfc`, `domain_prefixes`;
- `raw_http_body_b64`, `raw_http_body_bytes`, `raw_http_body_sha256`;
- `jcs_canonical_utf8_b64`, `jcs_canonical_bytes`;
- `raw_digest`, `jcs_digest`;
- `active_kid`.

The raw body is carried as base64 so exact bytes survive any transport. The canonical JCS bytes are carried separately so the verifier can detect a forged canonical representation rather than silently recomputing its own.

## Verify offline

```text
node examples/var1-offline-assurance/clock-anchor.mjs --verify-jwks-manifest \
  examples/var1-offline-assurance/metrecept-jwks-snapshot-manifest-exercise.json \
  --root <root> --raw-digest <sha256:...> --jcs-digest <sha256:...> \
  --slot <slot> --same-slot <slot> --kid <kid> --key-x <x>
```

`verifyJwksSnapshotManifest(manifest, options)` checks:

1. Raw bytes decode strictly and are valid UTF-8.
2. The raw body parses with duplicate-key rejection and contains a `keys` array.
3. Rebuilt JCS bytes match the bytes carried in the manifest.
4. Rebuilt plain and domain-separated digests match the manifest.
5. `raw_digest` and `jcs_digest` are different and use the fixed domain prefixes.
6. Both clock-anchor evidence entries verify under one externally pinned root.
7. Both leaves share one slot, have different leaf bytes and different leaf indexes, and share one root.
8. Both digests are pinned; the active key id and public key value match the verifier's pins.
9. `KEY_STATUS_FRESHNESS_NOT_ESTABLISHED` closes for that pinned snapshot **only** when all checks pass.

The exercise file includes `pinned` values for convenience. Those values are not trusted automatically; the caller must pass them as verifier pins.

## What still stays open

- **Silent compromise before revocation is published.** A timestamp proves the published bytes existed by slot T; it does not prove the key was uncompromised at T.
- **Revocation or key rotation after the snapshot.** A fresh snapshot and a fresh anchor are required.
- **Split-view equivocation.** Detecting two different roots shown to different parties needs an independent party holding the root, or a gossip/monitoring mechanism.
- **Identity and authority.** A digest proves bytes, not who published them or whether that party was authorised.
- **The other VAR/1 gaps.** `CLOCK_ANCHOR_MISSING`, `ACCOUNTABLE_OWNER_NOT_ESTABLISHED`, `POLICY_EFFECTIVENESS_NOT_ESTABLISHED`, `GLOBAL_SINGLE_USE_NOT_ESTABLISHED`, and `DELIVERY_AND_RAIL_SETTLEMENT_NOT_ESTABLISHED` remain open.

## Boundary

The manifest proves which published JWKS bytes existed no later than slot T when both pinned digests are anchored under the pinned root. It does not prove the absence of an earlier silent compromise, does not establish authority, and does not detect split-view equivocation. `VERIFIED` remains consistency, not truth.
