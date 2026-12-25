# Metrecept Synthetic Fixture — Independent Verification Report

**Date:** 2026-12-25
**Subject:** Metrecept external leaf for the synthetic VAR/1 fixture; slot `20261224T02Z`
**Run by:** CoreGuard (independent verifier, no API flag trusted)
**Status:** `EXTERNALLY_ANCHORED_OTS_AND_BITCOIN_FIXTURE`

## Scope

This report covers one fixture body digest only:

```text
body_digest       sha256:ac271dbc5681d2a719f22fc248efe0df89fe8cfb86df526e35291b21ad4cef90
external leaf     d213051b20c129aa8a742719501adad349c30e5060ca736dfd047d8abd96c034
RFC 6962 leaf     efca21082edbe4474732dbfcfda595f75a3387253525cad80632e8e241513674
slot              20261224T02Z
Bitcoin block     981385
block hash        000000000000000000000f58b95908128ac8c439731ab41d56a4d461ba403d16
```

It closes `CLOCK_ANCHOR_MISSING` for this synthetic fixture only. The other five VAR/1 gaps remain open:

- `ACCOUNTABLE_OWNER_NOT_ESTABLISHED`
- `KEY_STATUS_FRESHNESS_NOT_ESTABLISHED`
- `POLICY_EFFECTIVENESS_NOT_ESTABLISHED`
- `GLOBAL_SINGLE_USE_NOT_ESTABLISHED`
- `DELIVERY_AND_RAIL_SETTLEMENT_NOT_ESTABLISHED`

## What the verifier checked

1. **External leaf encoding.** Recomputed `SHA-256("metrecept-clock-external-leaf/v1" || digest32)` and matched `d213051b...c034`.
2. **RFC 6962 inclusion.** Recomputed the leaf hash and checked the inclusion proof for index 0, tree size 1, root `efca2108...3674`.
3. **Detached OTS proof.** Parsed the 272-byte OpenTimestamps proof tree and verified its initial digest equals the slot root.
4. **Pending commitment.** Resolved the calendar pending attestation and used its derived commitment digest as the root of the calendar upgrade proof. The proof is not merely decoded as a base64 blob.
5. **Calendar upgrade proof.** Walked the full operation tree for alice (1000 bytes, 67 operations) and bob (1000 bytes, 67 operations). Both ended at Bitcoin block-header attestation height `981385` with digest:

   ```text
   af145b7ff1dacc2a9c3ebc1c81a89af6fea85f00dbe685cd519d1506c893d9a8
   ```

6. **Raw Bitcoin block header.** Verified the 80-byte header hashes to block hash `000000...d16`, its merkle root bytes at offsets 36..68 equal `af145b7f...d9a8` (display `a8d993c8...14af`), and its timestamp is `1798083608`.
7. **Finney proof.** Parsed the 1142-byte upgrade proof to Bitcoin attestation height `981394`. That attestation is for a later block and is not used to close the slot. It is kept as a pending/later attestation.
8. **Fresh Blockstream re-check.** Fetched the block header and both transaction statuses live from `blockstream.info`; both calendar transactions were confirmed in block `981385` under the same block hash.
9. **Negative controls.** Tampered the upgrade proof, detached proof digest, and block header. Each case failed closed with `CLOCK_ANCHOR_MISSING` still open.

## Live output summary (2026-12-25T11:50:08Z)

```json
{
  "ok": true,
  "issues": [],
  "clock_anchor_status": "EXTERNALLY_ANCHORED_OTS_AND_BITCOIN_FIXTURE",
  "ots_proof_chain_verified": true,
  "ots_bitcoin_chains_verified": 2,
  "live_recheck": {
    "ok": true,
    "block_height": 981385,
    "block_hash": "000000000000000000000f58b95908128ac8c439731ab41d56a4d461ba403d16",
    "header_merkle_root_display_hex": "a8d993c806159d51cd85e6db005fa8fef69aa8811cbc3e9c2accdaf17f5b14af",
    "api_merkle_root": "a8d993c806159d51cd85e6db005fa8fef69aa8811cbc3e9c2accdaf17f5b14af",
    "transactions": [
      {
        "txid": "85e5f1fe21b9062a60b24eb5e1d53b067f0da929a190de6b434bbbb452d0b121",
        "confirmed": true,
        "block_height": 981385,
        "ok": true
      },
      {
        "txid": "e24d10dc25dc9783b5fc00e8e9e7e4d9d05f53ea743022743ff63688ee92e33a",
        "confirmed": true,
        "block_height": 981385,
        "ok": true
      }
    ]
  }
}
```

## Reproduce

```text
node examples/var1-offline-assurance/clock-anchor.mjs --verify-fixture-anchor
node examples/var1-offline-assurance/clock-anchor.mjs --verify-fixture-anchor --live
node --test test/integrations/var1-fixture-anchor.test.mjs test/integrations/var1-jcs-ots-manifest.test.mjs
```

Offline command exit code: `0`. Live command exit code: `0`.

## Committed supporting evidence

| File | SHA-256 |
|---|---|
| `examples/var1-offline-assurance/clock-anchor-evidence-20261224T02Z.json` | `1243ced171b3511fcdcd17c4389887eadc5d59dcce20f7b1861bf76636b09151` |
| `examples/var1-offline-assurance/bitcoin-block-header-981385.json` | `4adf68fdce5bdb10ff1cdd958b7a8fb0189dcfb0fe02f9d7eae4dd50852e4ffe` |
| `examples/var1-offline-assurance/ots-proof.mjs` | `fac415d8f3624058f07899114db4e6d9262a71f7da3903fd134e5427745d3d28` |

## Boundary

The timestamp establishes that the fixture digest existed no later than the slot's Bitcoin commitment. It does not prove who authored the underlying record, that any policy was effective, that a delivery occurred, that settlement happened, or that the record is safe. `VERIFIED` is consistency, not truth. No partnership, endorsement, certification, or production adoption is claimed.
