# CoreGuard audit log

Append-only record of security-relevant findings, source fixes and their honest
live status. An entry is a record, not a claim of an independent audit, a live
fix, or an on-chain change. `VERIFIED ≠ SAFE`.

| ID | Date (UTC) | Surface | Finding | Live status | Source / action | Evidence |
|---|---|---|---|---|---|---|
| AL-2026-12-25-002 | 2026-12-25 | `EvidenceRegistryV4` source (`contracts/EvidenceRegistryV4.sol`) | Source implementation of the V4 plan: dedicated write-once `_intentCommitted`/`_proofAnchored` maps, non-zero `intentId`/`proofId`/`receiptId`/intent+proof commitments, own EIP-712 domain (version 4), V3 flat-fee/treasury/withdraw rules; Foundry suite `EvidenceRegistryV4.t.sol` (21/21) covers receiptId=0, proofId=0, zero commitments and cross-version V2/V3/V4 replay. | **SOURCE_ONLY — NOT_DEPLOYED / NOT_BROADCAST.** No V4 address exists, no transaction was sent, and live V1/V2 stay untouched. | V4 can only fix the live V2 caveat after a new contract is deployed; deployment remains owner-gated with a fresh full Foundry run and independent review. | [V4 plan](EVIDENCE-REGISTRY-V4-UPGRADE-PLAN.md) · `contracts/EvidenceRegistryV4.sol` · `test/contract/EvidenceRegistryV4.t.sol` |
| AL-2026-12-25-001 | 2026-12-25 | `EvidenceRegistryV2` at `0x66268a47e81b8f657798d7b5bbedc956df7b13fd` (Core Mainnet, chainId 1116) | `anchorProof` guards `proofId` uniqueness through the stored `receiptId` (`receiptId != bytes32(0)`), so an anchor with `receiptId == 0` leaves the slot looking empty and allows a later overwrite of the same `proofId` by a caller with valid EIP-712/EIP-1271 authorization from the intent signer. `EvidenceRegistryV1` has the same zero-sentinel shape on `proofCommitments[proofId] != bytes32(0)` (permissionless by design). | **LIVE — IMMUTABLE.** The deployed V2 contract cannot be edited. No fix is claimed on the live address, and `contracts/EvidenceRegistryV2.sol` stays byte-identical to the live surface. | The fix lives only in `contracts/EvidenceRegistryV3.sol` (**NOT DEPLOYED**): signer-based singleton guard, exact flat-fee rule, zero-address withdrawal rejection. Fixing the live V2 gap requires deploying a **new contract** (V4 source: **IMPLEMENTED (source only) / NOT_DEPLOYED / NOT_BROADCAST**, owner-gated; no broadcast, no migration transaction implied). | [V4 upgrade plan](EVIDENCE-REGISTRY-V4-UPGRADE-PLAN.md) · [STATUS](STATUS.md) · `contracts/EvidenceRegistryV2.sol` · `contracts/EvidenceRegistryV3.sol` · `test/contract/EvidenceRegistryV3.t.sol` |

## AL-2026-12-25-001 — measured on-chain scan (2026-12-25)

Read-only scan of the deployed V2 contract (`0x66268a47e81b8f657798d7b5bbedc956df7b13fd`)
with `eth_getLogs` from deployment block `38,764,383` to latest block
`41,633,979` (timestamp `2026-12-25T16:53:00Z`) on `rpc.coredao.org`; the
existing proof receipt was cross-checked on `core.drpc.org`. Code size is
`3128` bytes (matches the frozen Phase-3 record) and `VERSION()` returns
`0x530b4f3426b40491a178b6ef6741c4b635b425ad71b295c3bd589f8b769fcd9e`
= `keccak256("EvidenceRegistryV2.1")`.

| Item | Measured value |
|---|---|
| All logs emitted by contract | **3** (2 `IntentCommitted`, 1 `ProofAnchored`) |
| `IntentCommitted` events | 2 — intent `0xe58574f4…` valid until `2026-09-17T01:05:28Z`; intent `0xc4799b1d…` valid until `2026-09-19T06:00:09Z`; both signed by `0xEa41BecDeb612d8625bF3060809964F1DAB43244`; **both expired** before the scan timestamp |
| `ProofAnchored` events | 1 — block `38,764,446`, tx `0x5b9e7d68…d3e478d2`, proofId `0x82f56aae…7650452`, **receiptId `0xfad802ae…4f57225` (non-zero)**, result `0`, signer `0xEa41Bec…43244` |
| `ProofAnchored` with `receiptId == 0` | **0** |
| Anchor slot for the one proof | `proofAnchors[0x82f56aae…]` reads back the same non-zero `receiptId` and commitment `0x781d55e7…773415` |
| Second intent | intent `0xc4799b1d…` has no `ProofAnchored` event and reads back `proofCommitment = 0`, `receiptId = 0` |

**Actual risk (current state): LOW / informational — no exposure observed.**
- No proof on the deployed V2 used `receiptId = 0`, so no slot is open to an
  overwrite today. The only proof's slot is protected by its non-zero
  `receiptId`.
- Both committed intents are expired (`block.timestamp > validUntil`), so
  `anchorProof` for them reverts with `Expired`; an overwrite cannot be added
  on-chain even with a signature.
- An overwrite still needs a valid EIP-712 or EIP-1271 authorization from the
  intent's recorded signer (`0xEa41Bec…43244`), so it is not a permissionless
  takeover.
- **Residual/latent risk:** any future intent that is anchored with
  `receiptId = 0` would reopen the slot, but only a fresh authorization from
  that intent's own signer could overwrite it. The clean fix needs a new
  contract (V4), because the deployed V2 bytecode cannot be edited.
- Not observed/checked: reverted `anchorProof` calls and off-chain
  authorizations leave no logs; this scan covers successful on-chain state
  and events only.


## Boundary

- This log records the finding and the source-only fix. It does not claim that
  V2 was changed, that V3/V4 was deployed, or that any transaction was
  broadcast.
- Off-chain readers of live V2 anchors should treat `receiptId == 0` anchors as
  non-standard and read the `ProofAnchored` events for full `proofId` history.
- Independent security review remains **NOT PERFORMED** (see
  [SECURITY-REVIEWS.md](SECURITY-REVIEWS.md)).
