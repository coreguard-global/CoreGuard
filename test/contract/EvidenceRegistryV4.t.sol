// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/**
 * Foundry tests for EvidenceRegistryV4 (source only, NOT_DEPLOYED).
 *
 * Focus:
 *   - receiptId == 0, proofId == 0 and zero commitments are refused;
 *   - proofId/intentId write-once guards are payload-independent;
 *   - cross-version replay (V2/V3 signatures on V4, V4 signature on V3) and
 *     cross-instance replay are rejected by the EIP-712 domain;
 *   - V3 fee/treasury/withdrawal rules are kept.
 *
 * Run: forge test --match-path "test/contract/*".
 */

import { EvidenceRegistryV2 } from "../../contracts/EvidenceRegistryV2.sol";
import { EvidenceRegistryV3 } from "../../contracts/EvidenceRegistryV3.sol";
import { EvidenceRegistryV4 } from "../../contracts/EvidenceRegistryV4.sol";

interface Vm {
    function addr(uint256) external returns (address);
    function sign(uint256, bytes32) external returns (uint8, bytes32, bytes32);
    function warp(uint256) external;
    function expectRevert(bytes4) external;
    function expectRevert(bytes calldata) external;
    function deal(address, uint256) external;
    function expectEmit(bool, bool, bool, bool) external;
    function prank(address) external;
}

interface IERC1271 {
    function isValidSignature(bytes32 hash, bytes calldata signature) external view returns (bytes4);
}

contract Mock1271V4 is IERC1271 {
    bool private _valid;

    constructor(bool valid) {
        _valid = valid;
    }

    function setValid(bool valid) external {
        _valid = valid;
    }

    function isValidSignature(bytes32, bytes calldata) external view returns (bytes4) {
        return _valid ? bytes4(0x1626ba7e) : bytes4(0xffffffff);
    }
}

contract Reverting1271V4 is IERC1271 {
    function isValidSignature(bytes32, bytes calldata) external pure returns (bytes4) {
        revert("erc1271 reverted");
    }
}

contract EvidenceRegistryV4Test {
    Vm constant vm = Vm(address(0x7109709ECfa91a80626fF3989D68f67F5b1DD12D));

    EvidenceRegistryV4 internal registry;
    EvidenceRegistryV4 internal freeRegistry;
    EvidenceRegistryV3 internal v3;
    EvidenceRegistryV2 internal v2;
    address internal alice;
    address internal bob;
    address internal treasury;
    address internal rand;

    uint256 internal constant ALICE_KEY = 0x20;
    uint256 internal constant BOB_KEY = 0x21;
    uint256 internal constant WALLET_KEY = 0x22;
    uint256 internal constant FEE = 0.1 ether;

    bytes32 internal constant INTENT_ID = keccak256("v4-intent-1");
    bytes32 internal constant INTENT_COMMITMENT = keccak256("v4-intent-commitment-1");
    bytes32 internal constant PROOF_ID = keccak256("v4-proof-1");
    bytes32 internal constant RECEIPT_ID = keccak256("v4-receipt-1");
    bytes32 internal constant PROOF_COMMITMENT = keccak256("v4-proof-commitment-1");
    bytes32 internal constant VERIFIER_V1 = keccak256("cg-verifier/0.1.0");

    uint256 internal constant NOW = 1000;
    uint256 internal constant VALID_UNTIL = 5000;

    event CommissionForwarded(address indexed payer, uint256 amount, uint256 timestamp);
    event TreasuryWithdrawn(address indexed to, uint256 amount, uint256 timestamp);

    function setUp() public {
        treasury = makeAddr("treasury");
        registry = new EvidenceRegistryV4(treasury, FEE);
        freeRegistry = new EvidenceRegistryV4(treasury, 0);
        v3 = new EvidenceRegistryV3(treasury, FEE);
        v2 = new EvidenceRegistryV2();
        alice = vm.addr(ALICE_KEY);
        bob = vm.addr(BOB_KEY);
        rand = makeAddr("rand");
        vm.deal(address(this), 100 ether);
        vm.warp(NOW);
    }

    function makeAddr(string memory name) internal pure returns (address) {
        return address(uint160(uint256(keccak256(abi.encodePacked(name)))));
    }

    function _sign(bytes32 digest, uint256 key) internal returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, digest);
        return abi.encodePacked(r, s, v);
    }

    function _commitSign(
        EvidenceRegistryV4 reg,
        bytes32 intentId,
        bytes32 commitment,
        address signer,
        uint256 validUntil,
        uint256 key
    ) internal returns (bytes memory) {
        return _sign(reg.commitIntentDigest(intentId, commitment, validUntil, signer), key);
    }

    function _anchorSign(
        EvidenceRegistryV4 reg,
        bytes32 proofId,
        bytes32 intentId,
        bytes32 receiptId,
        bytes32 commitment,
        uint8 result,
        bytes32 verifierVersion,
        uint256 key
    ) internal returns (bytes memory) {
        return _sign(reg.anchorProofDigest(proofId, intentId, receiptId, commitment, result, verifierVersion), key);
    }

    function _commit(
        EvidenceRegistryV4 reg,
        bytes32 intentId,
        bytes32 commitment,
        address signer,
        uint256 validUntil,
        uint256 key
    ) internal {
        reg.commitIntent(
            intentId,
            commitment,
            signer,
            validUntil,
            _commitSign(reg, intentId, commitment, signer, validUntil, key)
        );
    }

    function _anchor(
        EvidenceRegistryV4 reg,
        bytes32 proofId,
        bytes32 intentId,
        bytes32 receiptId,
        bytes32 commitment,
        uint8 result,
        uint256 key,
        uint256 value
    ) internal {
        bytes memory sig = _anchorSign(reg, proofId, intentId, receiptId, commitment, result, VERIFIER_V1, key);
        reg.anchorProof{ value: value }(
            proofId,
            intentId,
            receiptId,
            commitment,
            result,
            VERIFIER_V1,
            sig
        );
    }

    function testVERSIONAndDomainArePinned() public view {
        require(registry.VERSION() == registry.VERSION_KECCAK(), "VERSION not pinned");
        require(registry.domainSeparator() != v3.domainSeparator(), "V4 domain must differ from V3");
        require(registry.commissionRequired() == FEE, "fee not exposed");
        require(freeRegistry.commissionRequired() == 0, "free registry exposes zero fee");
    }

    function testCommitAcceptedFree() public {
        _commit(freeRegistry, INTENT_ID, INTENT_COMMITMENT, alice, VALID_UNTIL, ALICE_KEY);
        (bytes32 storedCommitment, , , uint256 validUntil, address signer) = freeRegistry.intentCommits(INTENT_ID);
        require(storedCommitment == INTENT_COMMITMENT, "commitment not stored");
        require(validUntil == VALID_UNTIL, "validUntil not stored");
        require(signer == alice, "signer not stored");
    }

    function testPaidAnchorAcceptedAndCommissioned() public {
        _commit(registry, INTENT_ID, INTENT_COMMITMENT, alice, VALID_UNTIL, ALICE_KEY);
        _anchor(registry, PROOF_ID, INTENT_ID, RECEIPT_ID, PROOF_COMMITMENT, uint8(EvidenceRegistryV4.ProofResult.VALID), ALICE_KEY, FEE);
        (
            bytes32 receiptId,
            ,
            bytes32 storedProofCommitment,
            ,
            ,
            uint8 result,
            address signer,
            uint256 commissionPaid
        ) = registry.proofAnchors(PROOF_ID);
        require(receiptId == RECEIPT_ID, "receiptId not bound");
        require(storedProofCommitment == PROOF_COMMITMENT, "proofCommitment not bound");
        require(result == uint8(EvidenceRegistryV4.ProofResult.VALID), "result not bound");
        require(signer == alice, "signer not bound");
        require(commissionPaid == FEE, "commission not recorded");
        require(registry.treasuryBalance() == FEE, "treasury did not collect fee");
    }

    function testFreeRegistryStrayValueRejected() public {
        _commit(freeRegistry, INTENT_ID, INTENT_COMMITMENT, alice, VALID_UNTIL, ALICE_KEY);
        bytes memory sig = _anchorSign(freeRegistry, PROOF_ID, INTENT_ID, RECEIPT_ID, PROOF_COMMITMENT, uint8(EvidenceRegistryV4.ProofResult.VALID), VERIFIER_V1, ALICE_KEY);
        vm.expectRevert(abi.encodeWithSelector(EvidenceRegistryV4.CommissionMismatch.selector, 0, 1));
        freeRegistry.anchorProof{ value: 1 }(
            PROOF_ID,
            INTENT_ID,
            RECEIPT_ID,
            PROOF_COMMITMENT,
            uint8(EvidenceRegistryV4.ProofResult.VALID),
            VERIFIER_V1,
            sig
        );
        require(freeRegistry.treasuryBalance() == 0, "stray value parked");
    }

    function testUnderpayReverts() public {
        _commit(registry, INTENT_ID, INTENT_COMMITMENT, alice, VALID_UNTIL, ALICE_KEY);
        bytes memory sig = _anchorSign(registry, PROOF_ID, INTENT_ID, RECEIPT_ID, PROOF_COMMITMENT, uint8(EvidenceRegistryV4.ProofResult.VALID), VERIFIER_V1, ALICE_KEY);
        vm.expectRevert(abi.encodeWithSelector(EvidenceRegistryV4.CommissionMismatch.selector, FEE, FEE / 2));
        registry.anchorProof{ value: FEE / 2 }(
            PROOF_ID,
            INTENT_ID,
            RECEIPT_ID,
            PROOF_COMMITMENT,
            uint8(EvidenceRegistryV4.ProofResult.VALID),
            VERIFIER_V1,
            sig
        );
    }

    function testOverpayReverts() public {
        _commit(registry, INTENT_ID, INTENT_COMMITMENT, alice, VALID_UNTIL, ALICE_KEY);
        bytes memory sig = _anchorSign(registry, PROOF_ID, INTENT_ID, RECEIPT_ID, PROOF_COMMITMENT, uint8(EvidenceRegistryV4.ProofResult.VALID), VERIFIER_V1, ALICE_KEY);
        vm.expectRevert(abi.encodeWithSelector(EvidenceRegistryV4.CommissionMismatch.selector, FEE, FEE + 1));
        registry.anchorProof{ value: FEE + 1 }(
            PROOF_ID,
            INTENT_ID,
            RECEIPT_ID,
            PROOF_COMMITMENT,
            uint8(EvidenceRegistryV4.ProofResult.VALID),
            VERIFIER_V1,
            sig
        );
    }

    function testReceiptIdZeroRejected() public {
        _commit(registry, INTENT_ID, INTENT_COMMITMENT, alice, VALID_UNTIL, ALICE_KEY);
        bytes memory sig = _anchorSign(registry, PROOF_ID, INTENT_ID, bytes32(0), PROOF_COMMITMENT, uint8(EvidenceRegistryV4.ProofResult.VALID), VERIFIER_V1, ALICE_KEY);
        vm.expectRevert(EvidenceRegistryV4.InvalidReceiptId.selector);
        registry.anchorProof{ value: FEE }(
            PROOF_ID,
            INTENT_ID,
            bytes32(0),
            PROOF_COMMITMENT,
            uint8(EvidenceRegistryV4.ProofResult.VALID),
            VERIFIER_V1,
            sig
        );
        (, , , , , , address signer, ) = registry.proofAnchors(PROOF_ID);
        require(signer == address(0), "zero receiptId must not write a slot");
        require(registry.treasuryBalance() == 0, "zero receiptId must not charge");
    }

    function testProofIdZeroRejected() public {
        _commit(registry, INTENT_ID, INTENT_COMMITMENT, alice, VALID_UNTIL, ALICE_KEY);
        bytes memory sig = _anchorSign(registry, bytes32(0), INTENT_ID, RECEIPT_ID, PROOF_COMMITMENT, uint8(EvidenceRegistryV4.ProofResult.VALID), VERIFIER_V1, ALICE_KEY);
        vm.expectRevert(EvidenceRegistryV4.InvalidProofId.selector);
        registry.anchorProof{ value: FEE }(
            bytes32(0),
            INTENT_ID,
            RECEIPT_ID,
            PROOF_COMMITMENT,
            uint8(EvidenceRegistryV4.ProofResult.VALID),
            VERIFIER_V1,
            sig
        );
        require(registry.treasuryBalance() == 0, "zero proofId must not charge");
    }

    function testZeroProofCommitmentRejected() public {
        _commit(registry, INTENT_ID, INTENT_COMMITMENT, alice, VALID_UNTIL, ALICE_KEY);
        bytes memory sig = _anchorSign(registry, PROOF_ID, INTENT_ID, RECEIPT_ID, bytes32(0), uint8(EvidenceRegistryV4.ProofResult.VALID), VERIFIER_V1, ALICE_KEY);
        vm.expectRevert(EvidenceRegistryV4.InvalidCommitment.selector);
        registry.anchorProof{ value: FEE }(
            PROOF_ID,
            INTENT_ID,
            RECEIPT_ID,
            bytes32(0),
            uint8(EvidenceRegistryV4.ProofResult.VALID),
            VERIFIER_V1,
            sig
        );
        (, , , , , , address signer, ) = registry.proofAnchors(PROOF_ID);
        require(signer == address(0), "zero commitment must not write a slot");
    }

    function testZeroIntentIdRejected() public {
        bytes memory sig = _sign(registry.commitIntentDigest(bytes32(0), INTENT_COMMITMENT, VALID_UNTIL, alice), ALICE_KEY);
        vm.expectRevert(EvidenceRegistryV4.InvalidIntentId.selector);
        registry.commitIntent(bytes32(0), INTENT_COMMITMENT, alice, VALID_UNTIL, sig);
    }

    function testZeroIntentCommitmentRejected() public {
        bytes memory sig = _sign(registry.commitIntentDigest(INTENT_ID, bytes32(0), VALID_UNTIL, alice), ALICE_KEY);
        vm.expectRevert(EvidenceRegistryV4.InvalidCommitment.selector);
        registry.commitIntent(INTENT_ID, bytes32(0), alice, VALID_UNTIL, sig);
    }

    function testProofIdReuseRevertsAfterFirstAnchor() public {
        _commit(registry, INTENT_ID, INTENT_COMMITMENT, alice, VALID_UNTIL, ALICE_KEY);
        _anchor(registry, PROOF_ID, INTENT_ID, RECEIPT_ID, PROOF_COMMITMENT, uint8(EvidenceRegistryV4.ProofResult.VALID), ALICE_KEY, FEE);
        // Any second use of the same proofId is refused by the dedicated map,
        // regardless of payload values or of the stored receiptId.
        bytes32 otherReceipt = keccak256("v4-receipt-2");
        bytes memory secondSig = _anchorSign(registry, PROOF_ID, INTENT_ID, otherReceipt, PROOF_COMMITMENT, uint8(EvidenceRegistryV4.ProofResult.INVALID), VERIFIER_V1, ALICE_KEY);
        vm.expectRevert(abi.encodeWithSelector(EvidenceRegistryV4.AlreadyCommitted.selector, PROOF_ID));
        registry.anchorProof{ value: FEE }(
            PROOF_ID,
            INTENT_ID,
            otherReceipt,
            PROOF_COMMITMENT,
            uint8(EvidenceRegistryV4.ProofResult.INVALID),
            VERIFIER_V1,
            secondSig
        );
        require(registry.treasuryBalance() == FEE, "treasury changed on refused re-anchor");
    }

    function testIntentIdReuseReverts() public {
        _commit(registry, INTENT_ID, INTENT_COMMITMENT, alice, VALID_UNTIL, ALICE_KEY);
        bytes memory sig = _commitSign(registry, INTENT_ID, INTENT_COMMITMENT, alice, VALID_UNTIL, ALICE_KEY);
        vm.expectRevert(abi.encodeWithSelector(EvidenceRegistryV4.AlreadyCommitted.selector, INTENT_ID));
        registry.commitIntent(INTENT_ID, INTENT_COMMITMENT, alice, VALID_UNTIL, sig);
    }

    function testExpiredAnchorReverts() public {
        _commit(registry, INTENT_ID, INTENT_COMMITMENT, alice, VALID_UNTIL, ALICE_KEY);
        vm.warp(VALID_UNTIL + 1);
        bytes memory sig = _anchorSign(registry, PROOF_ID, INTENT_ID, RECEIPT_ID, PROOF_COMMITMENT, uint8(EvidenceRegistryV4.ProofResult.VALID), VERIFIER_V1, ALICE_KEY);
        vm.expectRevert(abi.encodeWithSelector(EvidenceRegistryV4.Expired.selector, VALID_UNTIL + 1, VALID_UNTIL));
        registry.anchorProof{ value: FEE }(
            PROOF_ID,
            INTENT_ID,
            RECEIPT_ID,
            PROOF_COMMITMENT,
            uint8(EvidenceRegistryV4.ProofResult.VALID),
            VERIFIER_V1,
            sig
        );
    }

    function testResultCodeOutOfRangeReverts() public {
        _commit(registry, INTENT_ID, INTENT_COMMITMENT, alice, VALID_UNTIL, ALICE_KEY);
        bytes memory sig = _anchorSign(registry, PROOF_ID, INTENT_ID, RECEIPT_ID, PROOF_COMMITMENT, 3, VERIFIER_V1, ALICE_KEY);
        vm.expectRevert(abi.encodeWithSelector(EvidenceRegistryV4.InvalidResultCode.selector, 3));
        registry.anchorProof{ value: FEE }(
            PROOF_ID,
            INTENT_ID,
            RECEIPT_ID,
            PROOF_COMMITMENT,
            3,
            VERIFIER_V1,
            sig
        );
    }

    function testWithdrawOnlyFeeToAndZeroAddressRejected() public {
        _commit(registry, INTENT_ID, INTENT_COMMITMENT, alice, VALID_UNTIL, ALICE_KEY);
        _anchor(registry, PROOF_ID, INTENT_ID, RECEIPT_ID, PROOF_COMMITMENT, uint8(EvidenceRegistryV4.ProofResult.VALID), ALICE_KEY, FEE);

        vm.expectRevert(EvidenceRegistryV4.InvalidAuthority.selector);
        registry.withdrawTreasury(rand);

        vm.prank(treasury);
        vm.expectRevert(EvidenceRegistryV4.InvalidAuthority.selector);
        registry.withdrawTreasury(address(0));

        vm.expectEmit(true, true, true, true);
        emit TreasuryWithdrawn(rand, FEE, block.timestamp);
        vm.prank(treasury);
        registry.withdrawTreasury(rand);
        require(registry.treasuryBalance() == 0, "treasury not emptied");
    }

    function testCrossVersionReplayFromV2RejectedOnV4() public {
        bytes memory v2CommitSig = _sign(v2.commitIntentDigest(INTENT_ID, INTENT_COMMITMENT, VALID_UNTIL, alice), ALICE_KEY);
        v2.commitIntent(INTENT_ID, INTENT_COMMITMENT, alice, VALID_UNTIL, v2CommitSig);
        _commit(registry, INTENT_ID, INTENT_COMMITMENT, alice, VALID_UNTIL, ALICE_KEY);
        bytes memory v2Sig = _sign(v2.anchorProofDigest(PROOF_ID, INTENT_ID, RECEIPT_ID, PROOF_COMMITMENT, uint8(EvidenceRegistryV4.ProofResult.VALID), VERIFIER_V1), ALICE_KEY);
        vm.expectRevert(EvidenceRegistryV4.InvalidAuthority.selector);
        registry.anchorProof{ value: FEE }(
            PROOF_ID,
            INTENT_ID,
            RECEIPT_ID,
            PROOF_COMMITMENT,
            uint8(EvidenceRegistryV4.ProofResult.VALID),
            VERIFIER_V1,
            v2Sig
        );
    }

    function testCrossVersionReplayFromV3RejectedOnV4() public {
        bytes memory v3CommitSig = _sign(v3.commitIntentDigest(INTENT_ID, INTENT_COMMITMENT, VALID_UNTIL, alice), ALICE_KEY);
        v3.commitIntent(INTENT_ID, INTENT_COMMITMENT, alice, VALID_UNTIL, v3CommitSig);
        _commit(registry, INTENT_ID, INTENT_COMMITMENT, alice, VALID_UNTIL, ALICE_KEY);
        bytes memory v3Sig = _sign(v3.anchorProofDigest(PROOF_ID, INTENT_ID, RECEIPT_ID, PROOF_COMMITMENT, uint8(EvidenceRegistryV4.ProofResult.VALID), VERIFIER_V1), ALICE_KEY);
        vm.expectRevert(EvidenceRegistryV4.InvalidAuthority.selector);
        registry.anchorProof{ value: FEE }(
            PROOF_ID,
            INTENT_ID,
            RECEIPT_ID,
            PROOF_COMMITMENT,
            uint8(EvidenceRegistryV4.ProofResult.VALID),
            VERIFIER_V1,
            v3Sig
        );
    }

    function testV4SignatureRejectedOnV3() public {
        bytes memory v3CommitSig = _sign(v3.commitIntentDigest(INTENT_ID, INTENT_COMMITMENT, VALID_UNTIL, alice), ALICE_KEY);
        v3.commitIntent(INTENT_ID, INTENT_COMMITMENT, alice, VALID_UNTIL, v3CommitSig);
        _commit(registry, INTENT_ID, INTENT_COMMITMENT, alice, VALID_UNTIL, ALICE_KEY);
        bytes memory v4Sig = _anchorSign(registry, PROOF_ID, INTENT_ID, RECEIPT_ID, PROOF_COMMITMENT, uint8(EvidenceRegistryV4.ProofResult.VALID), VERIFIER_V1, ALICE_KEY);
        vm.expectRevert(EvidenceRegistryV3.InvalidAuthority.selector);
        v3.anchorProof{ value: FEE }(
            PROOF_ID,
            INTENT_ID,
            RECEIPT_ID,
            PROOF_COMMITMENT,
            uint8(EvidenceRegistryV4.ProofResult.VALID),
            VERIFIER_V1,
            v4Sig
        );
    }

    function testEIP1271AcceptedPaid() public {
        Mock1271V4 wallet = new Mock1271V4(true);
        bytes32 walletIntentId = keccak256("v4-intent-wallet");
        _commit(registry, walletIntentId, INTENT_COMMITMENT, address(wallet), VALID_UNTIL, WALLET_KEY);
        bytes32 walletProofId = keccak256("v4-proof-wallet");
        registry.anchorProof{ value: FEE }(
            walletProofId,
            walletIntentId,
            RECEIPT_ID,
            PROOF_COMMITMENT,
            uint8(EvidenceRegistryV4.ProofResult.VALID),
            VERIFIER_V1,
            hex"deadbeef"
        );
        (bytes32 storedReceiptId, , , , , , address storedSigner, ) = registry.proofAnchors(walletProofId);
        require(storedReceiptId == RECEIPT_ID, "1271 anchor not stored");
        require(storedSigner == address(wallet), "1271 signer not stored");
        require(registry.treasuryBalance() == FEE, "1271 anchor did not commission");
    }

    function testEIP1271Rejected() public {
        Mock1271V4 wallet = new Mock1271V4(true);
        bytes32 walletIntentId = keccak256("v4-intent-wallet-bad");
        _commit(registry, walletIntentId, INTENT_COMMITMENT, address(wallet), VALID_UNTIL, WALLET_KEY);
        wallet.setValid(false);
        vm.expectRevert(EvidenceRegistryV4.InvalidAuthority.selector);
        registry.anchorProof{ value: FEE }(
            keccak256("v4-proof-wallet-bad"),
            walletIntentId,
            RECEIPT_ID,
            PROOF_COMMITMENT,
            uint8(EvidenceRegistryV4.ProofResult.VALID),
            VERIFIER_V1,
            hex"deadbeef"
        );
    }

    function testEIP1271RevertRejected() public {
        Reverting1271V4 wallet = new Reverting1271V4();
        bytes32 walletIntentId = keccak256("v4-intent-wallet-revert");
        bytes memory dummy = _sign(
            registry.commitIntentDigest(walletIntentId, INTENT_COMMITMENT, VALID_UNTIL, address(wallet)),
            WALLET_KEY
        );
        vm.expectRevert(EvidenceRegistryV4.InvalidAuthority.selector);
        registry.commitIntent(walletIntentId, INTENT_COMMITMENT, address(wallet), VALID_UNTIL, dummy);
    }

    function testMalformedSignatureLengthsRejected() public {
        bytes32 digest = registry.commitIntentDigest(INTENT_ID, INTENT_COMMITMENT, VALID_UNTIL, alice);
        bytes memory shortSig = abi.encodePacked(bytes32(uint256(1)), bytes32(uint256(2)));
        vm.expectRevert(EvidenceRegistryV4.InvalidAuthority.selector);
        registry.commitIntent(INTENT_ID, INTENT_COMMITMENT, alice, VALID_UNTIL, shortSig);

        bytes memory longSig = abi.encodePacked(bytes32(uint256(1)), bytes32(uint256(2)), uint8(27), uint8(0));
        vm.expectRevert(EvidenceRegistryV4.InvalidAuthority.selector);
        registry.commitIntent(INTENT_ID, INTENT_COMMITMENT, alice, VALID_UNTIL, longSig);
        require(digest != bytes32(0), "digest must be non-zero");
    }

    function testZeroSignerRejected() public {
        bytes memory sig = _sign(
            registry.commitIntentDigest(INTENT_ID, INTENT_COMMITMENT, VALID_UNTIL, address(0)),
            ALICE_KEY
        );
        vm.expectRevert(EvidenceRegistryV4.InvalidSigner.selector);
        registry.commitIntent(INTENT_ID, INTENT_COMMITMENT, address(0), VALID_UNTIL, sig);
    }

    function testAnchorUnknownIntentRejected() public {
        bytes memory sig = _anchorSign(
            registry,
            PROOF_ID,
            INTENT_ID,
            RECEIPT_ID,
            PROOF_COMMITMENT,
            uint8(EvidenceRegistryV4.ProofResult.VALID),
            VERIFIER_V1,
            ALICE_KEY
        );
        vm.expectRevert(abi.encodeWithSelector(EvidenceRegistryV4.UnauthorizedIntention.selector, INTENT_ID));
        registry.anchorProof{ value: FEE }(
            PROOF_ID,
            INTENT_ID,
            RECEIPT_ID,
            PROOF_COMMITMENT,
            uint8(EvidenceRegistryV4.ProofResult.VALID),
            VERIFIER_V1,
            sig
        );
    }

    function testCrossInstanceReplayRejected() public {
        EvidenceRegistryV4 other = new EvidenceRegistryV4(treasury, FEE);
        _commit(registry, INTENT_ID, INTENT_COMMITMENT, alice, VALID_UNTIL, ALICE_KEY);
        _commit(other, INTENT_ID, INTENT_COMMITMENT, alice, VALID_UNTIL, ALICE_KEY);
        bytes memory sig = _anchorSign(
            registry,
            PROOF_ID,
            INTENT_ID,
            RECEIPT_ID,
            PROOF_COMMITMENT,
            uint8(EvidenceRegistryV4.ProofResult.VALID),
            VERIFIER_V1,
            ALICE_KEY
        );
        vm.expectRevert(EvidenceRegistryV4.InvalidAuthority.selector);
        other.anchorProof{ value: FEE }(
            PROOF_ID,
            INTENT_ID,
            RECEIPT_ID,
            PROOF_COMMITMENT,
            uint8(EvidenceRegistryV4.ProofResult.VALID),
            VERIFIER_V1,
            sig
        );
    }
}
