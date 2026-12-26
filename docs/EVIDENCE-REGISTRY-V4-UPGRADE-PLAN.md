# EvidenceRegistry V2 zero-receiptId note and V4 upgrade plan

**Status:** NOTE + SOURCE_ONLY · **V4 source:** IMPLEMENTED (`contracts/EvidenceRegistryV4.sol`, `test/contract/EvidenceRegistryV4.t.sol`) · **V4 deploy script:** SOURCE_ONLY (`script/DeployEvidenceRegistryV4.s.sol`, NOT_EXECUTED) · **V4:** NOT_DEPLOYED · **broadcast:** NOT_PERFORMED · **deployment plan:** OWNER-GATED / NOT_EXECUTED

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

## Deployment and verification runbook (OWNER-GATED — NOT_EXECUTED)

**Current state: NOT_DEPLOYED / NOT_BROADCAST.** No review, testnet
deployment, mainnet deployment or address record has been performed. This
section is a checklist for a future owner-gated execution; it creates no
address and claims no transaction.

### 0. Owner gate and fixed inputs

- The owner records a dated approval that names the commit, the target network
  (Testnet2 chain ID `1114` or Mainnet chain ID `1116`), and the exact
  constructor arguments: `feeTreasury` (must be non-zero) and `commissionWei`
  (flat fee; `0` is allowed).
- No automated job may deploy. `script/Deploy.s.sol` deploys the V1
  `EvidenceRegistry` only. The V4 deploy script exists in source only at
  `script/DeployEvidenceRegistryV4.s.sol` (**NOT_EXECUTED / NOT_BROADCAST**);
  it reads `FEE_TREASURY` and `COMMISSION_WEI` from the environment, refuses
  any chain other than 1114 (Testnet2) or 1116 (Mainnet), and keeps the
  existing V1/V2 contracts untouched. It still requires independent review
  and explicit owner approval before any broadcast.
- Keep existing V1/V2 addresses untouched. This runbook never sends a
transaction to V1 or V2 and does not migrate their state.

### 1. Full test gate (before review and again before deployment)

Run on a clean checkout of the exact commit to deploy (no uncommitted files):

- `forge test --match-path "test/contract/*"`: expect **65/65 passed**
  (V2 14, V3 21, V4 21, invariant 1, fuzz 8).
- `npm test`: full suite green; current measured baseline is recorded in
  `docs/state-snapshot.json`.
- `node scripts/state-repin.mjs --check`: PASS (snapshot, public numbers, doc
  numbers, trust center).
- `npm run boundary:audit`: PASS with 0 violations.
- Record the commit hash and command outputs as pre-deployment evidence.

### 2. Independent review gate

- Select a reviewer who is not the author and not the deployer.
- Review scope: write-once `_intentCommitted` / `_proofAnchored` guards,
  rejection of zero `intentId` / `proofId` / `receiptId` / commitments, EIP-712
  domain separation across V1/V2/V3/V4, `chainId` and `verifyingContract`
  binding, EIP-1271 handling, exact-flat-fee rule, treasury accounting,
  operator-only withdrawal and zero-address rejection, constructor checks, no
  proxy and no state import.
- The reviewer re-runs the Foundry and full Node suites independently and
  records a dated review artifact with the reviewed commit hash and findings.
- Any unresolved finding blocks deployment. Independent review is currently
  **NOT PERFORMED** and must not be described as complete before that artifact
  exists.

### 3. Testnet2 deployment and verification (chain ID 1114)

After owner approval and a reviewed V4 deploy script, run a simulation first
(no broadcast), then perform the owner-authorized Testnet2 broadcast:

- Confirm chain ID `1114`, deployer address, nonce and constructor arguments
  before signing; record the predicted CREATE address (if any) and compare it
  with the receipt.
- Verify the deployed source on CoreScan with compiler `0.8.24` and the exact
  constructor arguments; record the explorer link, deploy tx hash, block
  number, gas used and code size.
- Read back through two independent RPC providers: `VERSION()` equals
  `VERSION_KECCAK` (`keccak256("EvidenceRegistryV4.0")`), `feeTo()` and
  `feeWei()` match the owner-approved arguments, `commissionRequired()`
  matches `feeWei`, and `domainSeparator()` differs from V3 and binds the
  Testnet2 chain ID and the new verifying contract.
- Smoke-test with synthetic data only: a valid `commitIntent` and `anchorProof`
  with non-zero ids and the exact fee; then confirm `InvalidReceiptId`,
  `InvalidProofId`, `InvalidIntentId`, `InvalidCommitment` reject zero values
  without writing state or charging fees, repeated `proofId` / `intentId`
  reverts with `AlreadyCommitted`, a V2/V3-domain signature is rejected on V4,
  and `withdrawTreasury` rejects non-`feeTo` callers and `address(0)` while
  `feeTo` can withdraw the exact recorded balance.
- Re-read the old V2 address (`0x66268a47e81b8f657798d7b5bbedc956df7b13fd`) to
  confirm it is unchanged (same code size and `VERSION()`), and confirm no
  transaction was sent to V1/V2.
- Save the Testnet evidence artifact under `evidence/` (for example
  `evidence/evidence-registry-v4-testnet-<date>.json`) with RPC responses,
  tx hashes and the confirmed contract address.

### 4. Mainnet deployment and verification (chain ID 1116)

Proceed only after the Testnet2 evidence is recorded, the V4 deploy script is
reviewed, the owner records the mainnet go decision, and the full test gate is
re-run green on the exact release commit:

- Repeat the pre-signature simulation, then broadcast only from the
  owner-approved deployment environment and nonce; never reuse a Testnet2 key
  or address as proof of mainnet deployment.
- Verify source on CoreScan with compiler `0.8.24` and the exact constructor
  arguments; record the new address, deploy tx hash, block, gas used, nonce,
  code size and explorer link.
- Cross-check the new address with two independent RPC providers: non-empty
  code, `VERSION()` equals `VERSION_KECCAK`, `feeTo()` / `feeWei()` match the
  approved arguments, and `domainSeparator()` binds chain ID `1116` and the
  new verifying contract.
- Run the same read-only and fail-closed smoke checks as Testnet2. Use only the
  owner-approved fee value and never claim a deployment from a simulated run.
- Re-confirm the old V2 address is unchanged and record both the old (V2) and
  new (V4) addresses in the mainnet evidence artifact.

### 5. Address and record verification after confirmation

Only after an on-chain transaction is confirmed may the repository records be
updated. Verify the same values everywhere before committing:

- **Old address (immutable V2):** `0x66268a47e81b8f657798d7b5bbedc956df7b13fd`
  stays byte-identical and unchanged; its existing code size `3128` and
  `VERSION()` hash must still read back from two RPC providers.
- **New address (V4):** the address from the transaction receipt must equal the
  explorer address and both RPC code readbacks; record it with the deploy tx
  hash, block, chain ID, constructor arguments (`feeTreasury`, `commissionWei`)
  and `VERSION()` hash.
- **`docs/STATUS.md`:** add a new row under `On-chain truth (Core Mainnet,
  chainId 1116)` for the confirmed V4 address, with the deploy tx hash, block,
  constructor arguments and explorer link. Keep the V2 row and its immutability
  note unchanged. Do not hand-edit generated snapshot numbers; use
  `scripts/state-repin.mjs` when a measured count changes.
- **`docs/AUDIT-LOG.md`:** append a new dated entry with the new address, live
  status (`TESTNET_DEPLOYED` or `DEPLOYED` only when true), tx/block evidence
  links and the owner decision reference. Do not rewrite prior entries; keep
  `AL-2026-12-25-001` and `AL-2026-12-25-002` as historical source-only records.
- **`docs/EVIDENCE-REGISTRY-V4-UPGRADE-PLAN.md`:** change the status line from
  `SOURCE_ONLY / NOT_DEPLOYED` to the confirmed deployment status only after the
  evidence file and tx exist, and link the evidence artifact.
- Save the confirmed evidence file (address, tx hashes, block numbers, RPC
  readbacks, explorer links, constructor arguments) and run
  `node scripts/state-repin.mjs --check`, `npm run boundary:audit` and the
  affected tests (`test/ci/audit-log.test.js`, full `npm test`) before opening a
  follow-up PR that records the deployment. Until then all records stay
  NOT_DEPLOYED / NOT_BROADCAST.

## Boundary

This page is a security note, a source-only implementation record and a plan,
not an audit, not a disclosure of an exploited incident, and not a claim that
any contract was deployed or upgraded. `VERIFIED ≠
SAFE`. No funds moved and no network call was made for this note.
