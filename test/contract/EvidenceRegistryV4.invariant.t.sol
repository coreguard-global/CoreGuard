// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/**
 * EvidenceRegistryV4 - fuzz and stateful invariant tests (SOURCE ONLY).
 *
 * These tests exercise the V4 guards, exact-fee rule and replay resistance
 * over input ranges and call sequences. They do not deploy or broadcast
 * anything; V4 remains NOT_DEPLOYED / NOT_BROADCAST.
 *
 * Run: forge test --match-path "test/contract/*"
 * Invariants/fuzz only: forge test --match-path "test/contract/*invariant*"
 */

import { EvidenceRegistryV4 } from "../../contracts/EvidenceRegistryV4.sol";

interface Vm {
    function addr(uint256) external returns (address);
    function sign(uint256, bytes32) external returns (uint8, bytes32, bytes32);
    function warp(uint256) external;
    function chainId(uint256) external;
    function deal(address, uint256) external;
    function expectRevert(bytes4) external;
    function expectRevert(bytes calldata) external;
    function prank(address) external;
}

/* ------------------------------------------------------------------------- */
/* Stateful invariants - the test contract IS the handler                    */
/* ------------------------------------------------------------------------- */

contract EvidenceRegistryV4InvariantTest {
    Vm internal constant vm = Vm(address(0x7109709ECfa91a80626fF3989D68f67F5b1DD12D));

    bytes32 internal constant VERIFIER_V1 = keccak256("cg-verifier/0.1.0");
    uint256 internal constant WINDOW = 20;

    EvidenceRegistryV4 public registry;
    uint256 public fee;

    address[3] public actors;
    uint256[3] public keys;

    // Ghost ledger of writes this handler believes succeeded.
    uint256 public commits;
    uint256 public anchors;
    uint256 public collected;
    bytes32[] public intentIds;
    bytes32[] public proofIds;

    mapping(bytes32 => bytes32) public ghostCommitment;
    mapping(bytes32 => address) public ghostSigner;
    mapping(bytes32 => uint256) public ghostKey;
    mapping(bytes32 => uint256) public ghostValidUntil;
    mapping(bytes32 => bytes32) public ghostProofReceipt;
    mapping(bytes32 => bytes32) public ghostProofCommitment;
    mapping(bytes32 => uint8) public ghostProofResult;
    mapping(bytes32 => bytes32) public ghostProofIntent;
    mapping(bytes32 => address) public ghostProofSigner;

    function setUp() public {
        uint256[3] memory k;
        address[3] memory a;
        k[0] = 0x30;
        k[1] = 0x31;
        k[2] = 0x32;
        a[0] = vm.addr(k[0]);
        a[1] = vm.addr(k[1]);
        a[2] = vm.addr(k[2]);

        keys = k;
        actors = a;
        fee = 0.1 ether;
        registry = new EvidenceRegistryV4(address(this), fee);
        vm.deal(address(this), 10_000 ether);
    }

    /// @dev Restrict the invariant fuzzer to this handler contract, not the
    ///      deployed registry artifact, so the action wrappers are exercised.
    function targetContracts() public view returns (address[] memory targets) {
        targets = new address[](1);
        targets[0] = address(this);
    }

    receive() external payable {}

    function _sign(bytes32 digest, uint256 key) internal returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, digest);
        return abi.encodePacked(r, s, v);
    }

    /* ----------------------------- actions ------------------------------ */

    /// @dev Commit an intent for a fuzzed actor / id / window. Reverts are
    ///      ignored by the invariant runner (fail_on_revert = false).
    function commit(uint256 actorSeed, bytes32 intentSeed, uint256 ttlSeed) external {
        uint256 i = actorSeed % 3;
        bytes32 intentId = intentSeed;
        uint256 validUntil = block.timestamp + (ttlSeed % 10_000) + 1;
        address signer = actors[i];
        bytes32 commitment = keccak256(abi.encodePacked(intentId, i, commits));
        bytes memory sig = _sign(
            registry.commitIntentDigest(intentId, commitment, validUntil, signer),
            keys[i]
        );

        (bool ok, ) = address(registry).call(
            abi.encodeWithSelector(
                EvidenceRegistryV4.commitIntent.selector,
                intentId,
                commitment,
                signer,
                validUntil,
                sig
            )
        );
        if (!ok) return;

        commits += 1;
        intentIds.push(intentId);
        ghostCommitment[intentId] = commitment;
        ghostSigner[intentId] = signer;
        ghostKey[intentId] = keys[i];
        ghostValidUntil[intentId] = validUntil;
    }

    /// @dev Anchor a proof against an intent this run actually committed,
    ///      paying the exact flat fee.
    function anchor(
        uint256 proofSeed,
        uint256 intentSeed,
        uint256 receiptSeed,
        uint8 resultSeed
    ) external {
        bytes32 intentId = bytes32(intentSeed);
        address signer = ghostSigner[intentId];
        if (signer == address(0)) return;

        bytes32 proofId = bytes32(proofSeed);
        bytes32 receiptId = keccak256(abi.encodePacked("inv-receipt", receiptSeed));
        uint8 result = resultSeed % 3;
        bytes32 commitment = keccak256(
            abi.encodePacked("inv-proof", proofId, intentId, receiptSeed, result)
        );
        bytes memory sig = _sign(
            registry.anchorProofDigest(
                proofId,
                intentId,
                receiptId,
                commitment,
                result,
                VERIFIER_V1
            ),
            ghostKey[intentId]
        );

        (bool ok, ) = address(registry).call{ value: fee }(
            abi.encodeWithSelector(
                EvidenceRegistryV4.anchorProof.selector,
                proofId,
                intentId,
                receiptId,
                commitment,
                result,
                VERIFIER_V1,
                sig
            )
        );
        if (!ok) return;

        anchors += 1;
        collected += fee;
        proofIds.push(proofId);
        ghostProofReceipt[proofId] = receiptId;
        ghostProofCommitment[proofId] = commitment;
        ghostProofResult[proofId] = result;
        ghostProofIntent[proofId] = intentId;
        ghostProofSigner[proofId] = signer;
    }

    /// @dev Attempt to rewrite an already committed intent with a new payload.
    ///      The guard must reject it; if it did not, the ghost check below fails.
    function replayIntent(uint256 seed, uint256 ttlSeed) external {
        if (intentIds.length == 0) return;
        bytes32 intentId = intentIds[seed % intentIds.length];
        address signer = ghostSigner[intentId];
        bytes32 newCommitment = keccak256(abi.encodePacked("inv-replay-intent", intentId, seed));
        uint256 newValidUntil = ghostValidUntil[intentId] + 1 + (ttlSeed % 1_000);
        bytes memory sig = _sign(
            registry.commitIntentDigest(intentId, newCommitment, newValidUntil, signer),
            ghostKey[intentId]
        );

        (bool ok, ) = address(registry).call(
            abi.encodeWithSelector(
                EvidenceRegistryV4.commitIntent.selector,
                intentId,
                newCommitment,
                signer,
                newValidUntil,
                sig
            )
        );
        ok;
    }

    /// @dev Attempt to rewrite an already anchored proof with a new payload.
    ///      The guard must reject it; if it did not, the ghost check below fails.
    function replayProof(uint256 seed) external {
        if (proofIds.length == 0) return;
        bytes32 proofId = proofIds[seed % proofIds.length];
        bytes32 intentId = ghostProofIntent[proofId];
        bytes32 receiptId = keccak256(abi.encodePacked("inv-replay-receipt", proofId, seed));
        bytes32 commitment = keccak256(abi.encodePacked("inv-replay-proof", proofId, seed));
        uint8 result = uint8(seed % 3);
        bytes memory sig = _sign(
            registry.anchorProofDigest(
                proofId,
                intentId,
                receiptId,
                commitment,
                result,
                VERIFIER_V1
            ),
            ghostKey[intentId]
        );

        (bool ok, ) = address(registry).call{ value: fee }(
            abi.encodeWithSelector(
                EvidenceRegistryV4.anchorProof.selector,
                proofId,
                intentId,
                receiptId,
                commitment,
                result,
                VERIFIER_V1,
                sig
            )
        );
        ok;
    }

    /// @dev Withdraw collected commissions. This contract is `feeTo`.
    function withdraw(uint256 toSeed) external {
        address to = address(
            uint160(uint256(keccak256(abi.encodePacked("inv-withdraw", toSeed))))
        );
        (bool ok, ) = address(registry).call(
            abi.encodeWithSelector(EvidenceRegistryV4.withdrawTreasury.selector, to)
        );
        if (!ok) return;
        collected = 0;
    }

    /* ---------------------------- invariants ---------------------------- */

    /// @dev Accounting: treasuryBalance is exactly the sum of collected fees,
    ///      and the contract always holds at least its withdrawable balance.
    function invariant_treasuryMatchesCollectedFees() public view {
        require(registry.treasuryBalance() == collected, "treasury ledger != collected fees");
        require(
            address(registry).balance >= registry.treasuryBalance(),
            "contract balance is below its own ledger"
        );
        require(commits == intentIds.length, "commit count mismatch");
        require(anchors == proofIds.length, "anchor count mismatch");
    }

    /// @dev No zero-sentinel slot can ever be created by a successful write.
    function invariant_zeroSentinelsNeverCreateASlot() public view {
        uint256 ni = intentIds.length;
        uint256 si = ni > WINDOW ? ni - WINDOW : 0;
        for (uint256 i = si; i < ni; i++) {
            bytes32 intentId = intentIds[i];
            require(intentId != bytes32(0), "zero intent id stored");
            (bytes32 commitment, , , , address signer) = registry.intentCommits(intentId);
            require(commitment != bytes32(0), "zero intent commitment stored");
            require(signer != address(0), "zero intent signer stored");
        }

        uint256 np = proofIds.length;
        uint256 sp = np > WINDOW ? np - WINDOW : 0;
        for (uint256 i = sp; i < np; i++) {
            bytes32 proofId = proofIds[i];
            (
                bytes32 receiptId,
                bytes32 intentCommitment,
                bytes32 proofCommitment,
                ,
                ,
                ,
                address signer,
            ) = registry.proofAnchors(proofId);
            require(receiptId != bytes32(0), "zero receipt id stored");
            require(intentCommitment != bytes32(0), "zero intent commitment in proof");
            require(proofCommitment != bytes32(0), "zero proof commitment stored");
            require(signer != address(0), "zero proof signer stored");
        }
    }

    /// @dev Write-once: committed intents never change commitment, signer or window.
    function invariant_intentGuardsStayWriteOnce() public view {
        uint256 n = intentIds.length;
        uint256 start = n > WINDOW ? n - WINDOW : 0;
        for (uint256 i = start; i < n; i++) {
            bytes32 id = intentIds[i];
            (bytes32 commitment, , , uint256 validUntil, address signer) = registry.intentCommits(id);
            require(commitment == ghostCommitment[id], "intent commitment was rewritten");
            require(signer == ghostSigner[id], "intent signer was rewritten");
            require(validUntil == ghostValidUntil[id], "intent window was rewritten");
        }
    }

    /// @dev Proofs stay bound to their intent, receipt, result and exact fee.
    function invariant_proofGuardsStayWriteOnce() public view {
        uint256 n = proofIds.length;
        uint256 start = n > WINDOW ? n - WINDOW : 0;
        for (uint256 i = start; i < n; i++) {
            bytes32 proofId = proofIds[i];
            (
                bytes32 receiptId,
                bytes32 intentCommitment,
                bytes32 proofCommitment,
                ,
                uint256 anchoredAt,
                uint8 result,
                address signer,
                uint256 commissionPaid
            ) = registry.proofAnchors(proofId);

            require(receiptId == ghostProofReceipt[proofId], "proof receipt was rewritten");
            require(proofCommitment == ghostProofCommitment[proofId], "proof commitment was rewritten");
            require(result == ghostProofResult[proofId], "proof result was rewritten");
            require(signer == ghostProofSigner[proofId], "proof signer was rewritten");
            require(
                intentCommitment == ghostCommitment[ghostProofIntent[proofId]],
                "proof is no longer bound to its intent commitment"
            );
            require(commissionPaid == fee, "commission not recorded exactly");
            require(anchoredAt <= block.timestamp, "anchor timestamp is in the future");
        }
    }
}

/* ------------------------------------------------------------------------- */
/* Fuzz tests - guards, exact fees and replay resistance                     */
/* ------------------------------------------------------------------------- */

contract EvidenceRegistryV4FuzzTest {
    Vm internal constant vm = Vm(address(0x7109709ECfa91a80626fF3989D68f67F5b1DD12D));

    address internal treasury;
    address internal alice;
    address internal bob;

    uint256 internal constant ALICE_KEY = 0x40;
    uint256 internal constant BOB_KEY = 0x41;
    uint256 internal constant FEE = 0.1 ether;
    bytes32 internal constant VERIFIER_V1 = keccak256("cg-verifier/0.1.0");

    receive() external payable {}

    function setUp() public {
        treasury = address(uint160(uint256(keccak256("v4-fuzz-treasury"))));
        alice = vm.addr(ALICE_KEY);
        bob = vm.addr(BOB_KEY);
        vm.deal(address(this), 10_000 ether);
        vm.chainId(1116);
        vm.warp(1000);
    }

    function _newRegistry(uint256 fee) internal returns (EvidenceRegistryV4) {
        return new EvidenceRegistryV4(treasury, fee);
    }

    function _sign(bytes32 digest, uint256 key) internal returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, digest);
        return abi.encodePacked(r, s, v);
    }

    function _commit(
        EvidenceRegistryV4 reg,
        bytes32 intentId,
        bytes32 commitment,
        uint256 validUntil,
        uint256 key
    ) internal {
        address signer = vm.addr(key);
        bytes memory sig = _sign(
            reg.commitIntentDigest(intentId, commitment, validUntil, signer),
            key
        );
        reg.commitIntent(intentId, commitment, signer, validUntil, sig);
    }

    function _anchorSig(
        EvidenceRegistryV4 reg,
        bytes32 proofId,
        bytes32 intentId,
        bytes32 receiptId,
        bytes32 commitment,
        uint8 result,
        uint256 key
    ) internal returns (bytes memory) {
        return _sign(
            reg.anchorProofDigest(proofId, intentId, receiptId, commitment, result, VERIFIER_V1),
            key
        );
    }

    function _nonZero(bytes32 value, bytes32 fallbackValue) internal pure returns (bytes32) {
        return value == bytes32(0) ? fallbackValue : value;
    }

    function _commitAndAnchor(
        EvidenceRegistryV4 reg,
        bytes32 intentId,
        bytes32 proofId,
        bytes32 receiptId,
        bytes32 commitment,
        uint8 result
    ) internal {
        _commit(
            reg,
            intentId,
            keccak256(abi.encodePacked("v4-fuzz-proof-intent", intentId)),
            block.timestamp + 1000,
            ALICE_KEY
        );
        bytes memory sig = _anchorSig(
            reg,
            proofId,
            intentId,
            receiptId,
            commitment,
            result,
            ALICE_KEY
        );
        reg.anchorProof{ value: FEE }(
            proofId,
            intentId,
            receiptId,
            commitment,
            result,
            VERIFIER_V1,
            sig
        );
    }

    function _assertProofStored(
        EvidenceRegistryV4 reg,
        bytes32 proofId,
        bytes32 receiptId,
        bytes32 commitment,
        uint8 result
    ) internal {
        (
            bytes32 storedReceipt,
            ,
            bytes32 storedCommitment,
            ,
            ,
            uint8 storedResult,
            address storedSigner,
            uint256 commissionPaid
        ) = reg.proofAnchors(proofId);
        require(storedReceipt == receiptId, "replay changed proof receipt");
        require(storedCommitment == commitment, "replay changed proof commitment");
        require(storedResult == result, "replay changed proof result");
        require(storedSigner == vm.addr(ALICE_KEY), "replay changed proof signer");
        require(commissionPaid == FEE, "replay changed commission");
    }

    /// @dev Guard writes are keyed on intentId, not on the stored payload:
    ///      replaying the same intentId with a different commitment/window fails.
    function testFuzz_intentGuardRejectsReplayWithDifferentCommitment(
        bytes32 intentSeed,
        uint32 ttl
    ) public {
        bytes32 intentId = _nonZero(intentSeed, keccak256("v4-fuzz-intent-zero"));
        bytes32 firstCommitment = keccak256(abi.encodePacked("v4-fuzz-intent-first", intentId));
        bytes32 secondCommitment = keccak256(abi.encodePacked("v4-fuzz-intent-second", intentId));
        uint256 validUntil = block.timestamp + (uint256(ttl) % 100_000) + 1;
        EvidenceRegistryV4 reg = _newRegistry(FEE);

        _commit(reg, intentId, firstCommitment, validUntil, ALICE_KEY);

        bytes32 secondDigest = reg.commitIntentDigest(
            intentId,
            secondCommitment,
            validUntil + 1,
            alice
        );
        bytes memory replaySig = _sign(secondDigest, ALICE_KEY);
        vm.expectRevert(
            abi.encodeWithSelector(EvidenceRegistryV4.AlreadyCommitted.selector, intentId)
        );
        reg.commitIntent(intentId, secondCommitment, alice, validUntil + 1, replaySig);

        (bytes32 storedCommitment, , , uint256 storedValidUntil, address signer) = reg.intentCommits(
            intentId
        );
        require(storedCommitment == firstCommitment, "replay changed intent commitment");
        require(storedValidUntil == validUntil, "replay changed intent window");
        require(signer == alice, "replay changed intent signer");
    }

    /// @dev Proof guards are independent of receipt/commitment/result payloads.
    function testFuzz_proofGuardRejectsReplayWithDifferentPayload(
        bytes32 intentSeed,
        bytes32 proofSeed,
        bytes32 receiptSeed,
        uint8 resultSeed
    ) public {
        bytes32 intentId = _nonZero(intentSeed, keccak256("v4-fuzz-proof-intent-zero"));
        bytes32 proofId = _nonZero(proofSeed, keccak256("v4-fuzz-proof-zero"));
        bytes32 receiptId = _nonZero(receiptSeed, keccak256("v4-fuzz-receipt-zero"));
        bytes32 commitment = keccak256(abi.encodePacked("v4-fuzz-proof-first", proofId, receiptId));
        uint8 result = resultSeed % 3;
        EvidenceRegistryV4 reg = _newRegistry(FEE);

        _commitAndAnchor(reg, intentId, proofId, receiptId, commitment, result);

        bytes32 secondReceipt = keccak256(abi.encodePacked("v4-fuzz-replay-receipt", receiptId));
        bytes32 secondCommitment = keccak256(abi.encodePacked("v4-fuzz-replay-proof", proofId));
        bytes memory replaySig = _anchorSig(
            reg,
            proofId,
            intentId,
            secondReceipt,
            secondCommitment,
            result,
            ALICE_KEY
        );
        vm.expectRevert(
            abi.encodeWithSelector(EvidenceRegistryV4.AlreadyCommitted.selector, proofId)
        );
        reg.anchorProof{ value: FEE }(
            proofId,
            intentId,
            secondReceipt,
            secondCommitment,
            result,
            VERIFIER_V1,
            replaySig
        );

        _assertProofStored(reg, proofId, receiptId, commitment, result);
        require(reg.treasuryBalance() == FEE, "replay double-charged or refunded");
    }

    /// @dev The fee must equal feeWei exactly: underpay and overpay both revert.
    function testFuzz_exactFeeRule(uint96 feeSeed, uint96 valueSeed) public {
        uint256 fee = uint256(feeSeed) % 5 ether;
        uint256 value = uint256(valueSeed) % 5 ether;
        EvidenceRegistryV4 reg = _newRegistry(fee);

        bytes32 intentId = keccak256(abi.encodePacked("v4-fuzz-fee-intent", feeSeed, valueSeed));
        bytes32 commitment = keccak256(abi.encodePacked("v4-fuzz-fee-commitment", intentId));
        uint256 validUntil = block.timestamp + 1000;
        _commit(reg, intentId, commitment, validUntil, ALICE_KEY);

        bytes32 proofId = keccak256(abi.encodePacked("v4-fuzz-fee-proof", intentId));
        bytes32 receiptId = keccak256(abi.encodePacked("v4-fuzz-fee-receipt", intentId));
        bytes32 proofCommitment = keccak256(abi.encodePacked("v4-fuzz-fee-proof-commit", intentId));
        bytes memory sig = _anchorSig(
            reg,
            proofId,
            intentId,
            receiptId,
            proofCommitment,
            0,
            ALICE_KEY
        );

        if (value != fee) {
            vm.expectRevert(
                abi.encodeWithSelector(
                    EvidenceRegistryV4.CommissionMismatch.selector,
                    fee,
                    value
                )
            );
            reg.anchorProof{ value: value }(
                proofId,
                intentId,
                receiptId,
                proofCommitment,
                0,
                VERIFIER_V1,
                sig
            );
            require(reg.treasuryBalance() == 0, "wrong fee was accepted");
        } else {
            reg.anchorProof{ value: value }(
                proofId,
                intentId,
                receiptId,
                proofCommitment,
                0,
                VERIFIER_V1,
                sig
            );
            require(reg.treasuryBalance() == fee, "exact fee was not collected");
            (, , , , , , , uint256 paid) = reg.proofAnchors(proofId);
            require(paid == fee, "recorded fee differs from feeWei");
        }
    }

    /// @dev feeWei == 0 must still reject any stray value.
    function testFuzz_zeroFeeRejectsAnyStrayValue(uint96 valueSeed) public {
        uint256 value = (uint256(valueSeed) % 1 ether) + 1;
        EvidenceRegistryV4 reg = _newRegistry(0);

        bytes32 intentId = keccak256(abi.encodePacked("v4-fuzz-free-intent", valueSeed));
        bytes32 commitment = keccak256(abi.encodePacked("v4-fuzz-free-commitment", intentId));
        _commit(reg, intentId, commitment, block.timestamp + 1000, ALICE_KEY);

        bytes32 proofId = keccak256(abi.encodePacked("v4-fuzz-free-proof", intentId));
        bytes32 receiptId = keccak256(abi.encodePacked("v4-fuzz-free-receipt", intentId));
        bytes32 proofCommitment = keccak256(abi.encodePacked("v4-fuzz-free-proof-commit", intentId));
        bytes memory sig = _anchorSig(
            reg,
            proofId,
            intentId,
            receiptId,
            proofCommitment,
            0,
            ALICE_KEY
        );

        vm.expectRevert(
            abi.encodeWithSelector(
                EvidenceRegistryV4.CommissionMismatch.selector,
                0,
                value
            )
        );
        reg.anchorProof{ value: value }(
            proofId,
            intentId,
            receiptId,
            proofCommitment,
            0,
            VERIFIER_V1,
            sig
        );
        require(reg.treasuryBalance() == 0, "free registry parked stray value");
        (, , , , , , address signer, ) = reg.proofAnchors(proofId);
        require(signer == address(0), "stray-value anchor wrote a slot");
    }

    /// @dev Withdraw is operator-only, rejects address(0), and empties the ledger.
    function testFuzz_withdrawTreasuryGuards(uint256 toSeed) public {
        EvidenceRegistryV4 reg = new EvidenceRegistryV4(address(this), FEE);
        bytes32 intentId = keccak256(abi.encodePacked("v4-fuzz-withdraw-intent", toSeed));
        bytes32 commitment = keccak256(abi.encodePacked("v4-fuzz-withdraw-commitment", intentId));
        _commit(reg, intentId, commitment, block.timestamp + 1000, ALICE_KEY);

        bytes32 proofId = keccak256(abi.encodePacked("v4-fuzz-withdraw-proof", intentId));
        bytes32 receiptId = keccak256(abi.encodePacked("v4-fuzz-withdraw-receipt", intentId));
        bytes32 proofCommitment = keccak256(abi.encodePacked("v4-fuzz-withdraw-proof-commit", intentId));
        bytes memory sig = _anchorSig(
            reg,
            proofId,
            intentId,
            receiptId,
            proofCommitment,
            0,
            ALICE_KEY
        );
        reg.anchorProof{ value: FEE }(
            proofId,
            intentId,
            receiptId,
            proofCommitment,
            0,
            VERIFIER_V1,
            sig
        );
        require(reg.treasuryBalance() == FEE, "setup fee missing");

        vm.prank(bob);
        vm.expectRevert(EvidenceRegistryV4.InvalidAuthority.selector);
        reg.withdrawTreasury(bob);

        vm.expectRevert(EvidenceRegistryV4.InvalidAuthority.selector);
        reg.withdrawTreasury(address(0));

        address to = address(
            uint160(uint256(keccak256(abi.encodePacked("v4-fuzz-withdraw-to", toSeed))))
        );
        if (to == address(0) || to == address(reg)) to = address(0xBEEF);
        uint256 beforeBalance = to.balance;
        reg.withdrawTreasury(to);
        require(reg.treasuryBalance() == 0, "withdraw did not zero ledger");
        require(to.balance == beforeBalance + FEE, "withdraw did not pay the exact fee");
    }

    /// @dev A signature made for one chainId cannot be replayed on another chainId.
    function testFuzz_signatureCannotReplayAcrossChainId(uint64 chainSeed) public {
        uint256 chain1 = (uint256(chainSeed) % 1_000_000) + 1;
        uint256 chain2 = chain1 + 1;
        vm.chainId(chain1);

        EvidenceRegistryV4 reg = _newRegistry(FEE);
        bytes32 intentId = keccak256(abi.encodePacked("v4-fuzz-chain-intent", chainSeed));
        bytes32 commitment = keccak256(abi.encodePacked("v4-fuzz-chain-commitment", intentId));
        _commit(reg, intentId, commitment, block.timestamp + 1000, ALICE_KEY);

        bytes32 proofId = keccak256(abi.encodePacked("v4-fuzz-chain-proof", intentId));
        bytes32 receiptId = keccak256(abi.encodePacked("v4-fuzz-chain-receipt", intentId));
        bytes32 proofCommitment = keccak256(abi.encodePacked("v4-fuzz-chain-proof-commit", intentId));
        bytes memory sig = _anchorSig(
            reg,
            proofId,
            intentId,
            receiptId,
            proofCommitment,
            0,
            ALICE_KEY
        );

        vm.chainId(chain2);
        vm.expectRevert(EvidenceRegistryV4.InvalidAuthority.selector);
        reg.anchorProof{ value: FEE }(
            proofId,
            intentId,
            receiptId,
            proofCommitment,
            0,
            VERIFIER_V1,
            sig
        );
        require(reg.treasuryBalance() == 0, "cross-chain replay charged a fee");
        (, , , , , , address signer, ) = reg.proofAnchors(proofId);
        require(signer == address(0), "cross-chain replay wrote a slot");
    }

    /// @dev Only VALID / INVALID / UNVERIFIED result codes are storable.
    function testFuzz_resultCodeIsBounded(uint8 result) public {
        EvidenceRegistryV4 reg = _newRegistry(FEE);
        bytes32 intentId = keccak256(abi.encodePacked("v4-fuzz-result-intent", result));
        bytes32 commitment = keccak256(abi.encodePacked("v4-fuzz-result-commitment", intentId));
        _commit(reg, intentId, commitment, block.timestamp + 1000, ALICE_KEY);

        bytes32 proofId = keccak256(abi.encodePacked("v4-fuzz-result-proof", intentId));
        bytes32 receiptId = keccak256(abi.encodePacked("v4-fuzz-result-receipt", intentId));
        bytes32 proofCommitment = keccak256(abi.encodePacked("v4-fuzz-result-proof-commit", intentId));
        bytes memory sig = _anchorSig(
            reg,
            proofId,
            intentId,
            receiptId,
            proofCommitment,
            result,
            ALICE_KEY
        );

        if (result > uint8(EvidenceRegistryV4.ProofResult.UNVERIFIED)) {
            vm.expectRevert(
                abi.encodeWithSelector(EvidenceRegistryV4.InvalidResultCode.selector, result)
            );
            reg.anchorProof{ value: FEE }(
                proofId,
                intentId,
                receiptId,
                proofCommitment,
                result,
                VERIFIER_V1,
                sig
            );
            require(reg.treasuryBalance() == 0, "invalid result charged a fee");
        } else {
            reg.anchorProof{ value: FEE }(
                proofId,
                intentId,
                receiptId,
                proofCommitment,
                result,
                VERIFIER_V1,
                sig
            );
            (, , , , , uint8 stored, , ) = reg.proofAnchors(proofId);
            require(stored == result, "result not stored verbatim");
        }
    }
}
