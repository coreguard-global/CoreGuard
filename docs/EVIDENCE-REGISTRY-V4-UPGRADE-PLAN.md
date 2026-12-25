# EvidenceRegistry V2 zero-receiptId note and V4 upgrade plan

**Status:** NOTE + SOURCE_ONLY · **V4 source:** IMPLEMENTED (`contracts/EvidenceRegistryV4.sol`, `test/contract/EvidenceRegistryV4.t.sol`) · **V4:** NOT_DEPLOYED · **broadcast:** NOT_PERFORMED

**Audit log:** [AUDIT-LOG.md](AUDIT-LOG.md) entry `AL-2026-12-25-001`.

This note records one finding in the live, immutable `EvidenceRegistryV2`
contract, why its repository source is left unchanged, the status of the fix
in `EvidenceRegistryV3` (source only, not deployed), and the source implementation
of the planned V4 registry (`contracts/EvidenceRegistryV4.sol`, 21 Foundry tests,
**NOT_DEPLOYED / NOT_BROADCAST**). Nothing here claims a change to any deployed
contract.

## The finding

`EvidenceRegistryV2.anchorProof` guarded proofId uniqueness through the stored
receiptId:

```solidity
if (proofAnchors[proofId].receiptId != bytes32(0)) revert AlreadyCommitted(proofId);
```

When a caller anchors with `receiptId == bytes32(0)`, the stored `receiptId`
stays zero after the first anchor. A later call for the same `proofId` then
does not see an occupied slot and can overwrite the stored anchor
(`receiptId`, `proofCommitment`, `verifierVersion`, `anchoredAt`, `result`).

**What still holds:** the intent must exist, be inside its validity window, and
the overwrite still requires a valid EIP-712 or EIP-1271 authorization from the
intent's recorded signer. So this is an anchor-integrity / replay-slot issue,
not an open takeover by an arbitrary caller.

**Same zero-sentinel class:** `EvidenceRegistryV1` checks
`proofCommitments[proofId] != bytes32(0)`, where the value is the caller's
commitment. A zero commitment has the same "slot looks empty" shape. V1 is
permissionless by design and is also immutable on Core Mainnet.

**Live exposure:** EvidenceRegistry V2 is deployed on Core Mainnet
(`0x66268a47e81b8f657798d7b5bbedc956df7b13fd` per `docs/STATUS.md`) and V1 is
deployed at `0x037dF08F2d43c5D03759279Fe35664f6AFf9EA6E`. A deployed contract
cannot be edited, so this repository keeps `contracts/EvidenceRegistryV2.sol`
byte-identical to the live surface and makes no claim that the live V2 carries
a fix.

**Off-chain reading guidance:** consumers reading live V2 anchors should treat
a `receiptId == 0` anchor as non-standard, and should read the `ProofAnchored`
events (not only current storage) when they need the full history of a
`proofId`.

## Fix status in V3 (source only)

`contracts/EvidenceRegistryV3.sol` is **not deployed** and carries the fix in
source:

- singleton guard keyed on the always-non-zero signer
  (`proofAnchors[proofId].signer != address(0)`), so a zero `receiptId` cannot
  reopen the slot;
- exact flat-fee rule covers `feeWei == 0` too (`msg.value != feeWei`), so
  stray value is never parked in the treasury;
- `withdrawTreasury` rejects `address(0)`.

Foundry coverage includes
`testZeroReceiptIdAnchorCannotBeReanchoredOrRecharged`, the zero-fee stray-value
assertion, and the zero-address withdrawal assertion.

## Measured live-chain state (2026-12-25, read-only)

- Full `eth_getLogs` scan of V2 from deployment block `38,764,383` to latest
  block `41,633,979`: **3 events total** — 2 `IntentCommitted` and 1
  `ProofAnchored`.
- The single proof (proofId `0x82f56aae…7650452`, block `38,764,446`) used
  **non-zero `receiptId` `0xfad802ae…4f57225`**. **Zero `ProofAnchored` events
  used `receiptId == 0`.**
- Both committed intents are expired (`validUntil` 2026-09-17 and 2026-09-19);
  the second intent has no proof. The deployed code size (`3128` bytes) and
  `VERSION()` hash match the frozen Phase-3 record.
- **Conclusion:** no live exposure observed; the defect is latent and only
  reachable through a future zero-receipt anchor authorized by the intent
  signer. This is why V4 is a hardening step, not an emergency migration. Full
  evidence: [AUDIT-LOG.md](AUDIT-LOG.md) `AL-2026-12-25-001`.

## V4 upgrade plan (source implemented, NOT_DEPLOYED)

The V4 source is implemented in `contracts/EvidenceRegistryV4.sol` and tested in
`test/contract/EvidenceRegistryV4.t.sol` (21 Foundry tests, all passing locally:
zero `receiptId`, zero `proofId`, zero intent/proof commitments, cross-version
V2/V3/V4 replay, fee/treasury/withdraw rules and EIP-1271). It is **NOT_DEPLOYED
and NOT_BROADCAST**. The implemented contract follows this plan:

1. **New contract, no proxy.** Add `EvidenceRegistryV4` with its own immutable
   `VERSION` (`EvidenceRegistryV4.0`) and its own EIP-712 domain
   (`verifyingContract` differs by construction), so V1/V2/V3 authorizations
   cannot replay against V4 or the reverse.
2. **Write-once id guard independent of payload values.** Implemented with
   dedicated `_intentCommitted` / `_proofAnchored` mappings (plus the non-zero
   signer check). `intentId`, `proofId`, `receiptId`, `intentCommitment` and
   `proofCommitment` are rejected when zero with named errors (`InvalidIntentId`,
   `InvalidProofId`, `InvalidReceiptId`, `InvalidCommitment`), so a zero value
   can never create a "looks empty" slot.
3. **Keep the V3 safety rules.** Exact flat fee (`msg.value == feeWei`,
   including zero), accounting-only treasury, operator-only withdrawal, and a
   zero-address withdrawal check. Reject `receiptId == bytes32(0)`
   (`InvalidReceiptId`) in addition to the value-independent singleton guard,
   so the zero sentinel cannot exist in the first place.
4. **No state import.** Existing V1/V2 records stay where they are and remain
   readable at their addresses. Off-chain verifiers pin the registry address
   and version they trust; no migration transaction is implied.
5. **Evidence before deployment.** The implemented Foundry suite covers:
   zero `receiptId`, zero `proofId`, zero intent/proof commitments, cross-version
   replay (V2/V3 signatures on V4 and V4 signature on V3), zero-fee stray value,
   zero-address withdrawal and repeated `anchorProof` for one `proofId`. Any
   deployment still needs a fresh full `forge test` run, independent review and
   explicit owner approval.
6. **Owner-only decision.** Deployment, broadcast, verification on an explorer
   and any announcement remain owner-gated and are not performed or claimed by
   this repository change.

## Boundary

This page is a security note, a source-only implementation record and a plan,
not an audit, not a disclosure of an exploited incident, and not a claim that
any contract was deployed or upgraded. `VERIFIED ≠
SAFE`. No funds moved and no network call was made for this note.
