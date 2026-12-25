# CoreGuard audit log

Append-only record of security-relevant findings, source fixes and their honest
live status. An entry is a record, not a claim of an independent audit, a live
fix, or an on-chain change. `VERIFIED ≠ SAFE`.

| ID | Date (UTC) | Surface | Finding | Live status | Source / action | Evidence |
|---|---|---|---|---|---|---|
| AL-2026-12-25-001 | 2026-12-25 | `EvidenceRegistryV2` at `0x66268a47e81b8f657798d7b5bbedc956df7b13fd` (Core Mainnet, chainId 1116) | `anchorProof` guards `proofId` uniqueness through the stored `receiptId` (`receiptId != bytes32(0)`), so an anchor with `receiptId == 0` leaves the slot looking empty and allows a later overwrite of the same `proofId` by a caller with valid EIP-712/EIP-1271 authorization from the intent signer. `EvidenceRegistryV1` has the same zero-sentinel shape on `proofCommitments[proofId] != bytes32(0)` (permissionless by design). | **LIVE — IMMUTABLE.** The deployed V2 contract cannot be edited. No fix is claimed on the live address, and `contracts/EvidenceRegistryV2.sol` stays byte-identical to the live surface. | The fix lives only in `contracts/EvidenceRegistryV3.sol` (**NOT DEPLOYED**): signer-based singleton guard, exact flat-fee rule, zero-address withdrawal rejection. Fixing the live V2 gap requires deploying a **new contract** (V4 plan: **NOT_IMPLEMENTED / NOT_DEPLOYED**, owner-gated; no broadcast, no migration transaction implied). | [V4 upgrade plan](EVIDENCE-REGISTRY-V4-UPGRADE-PLAN.md) · [STATUS](STATUS.md) · `contracts/EvidenceRegistryV2.sol` · `contracts/EvidenceRegistryV3.sol` · `test/contract/EvidenceRegistryV3.t.sol` |

## Boundary

- This log records the finding and the source-only fix. It does not claim that
  V2 was changed, that V3/V4 was deployed, or that any transaction was
  broadcast.
- Off-chain readers of live V2 anchors should treat `receiptId == 0` anchors as
  non-standard and read the `ProofAnchored` events for full `proofId` history.
- Independent security review remains **NOT PERFORMED** (see
  [SECURITY-REVIEWS.md](SECURITY-REVIEWS.md)).
