// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/**
 * EvidenceRegistryV4 — planned successor to EvidenceRegistryV3 (SOURCE ONLY).
 *
 * STATUS: NOT_DEPLOYED / NOT_BROADCAST. This contract exists in source and
 * tests only. The live V1 and V2 registries on Core Mainnet are immutable and
 * untouched; no V4 address exists yet.
 *
 * V4 closes the zero-sentinel class found in the live V2 `anchorProof`:
 *   - singleton guards are keyed on dedicated mappings
 *     (`_intentCommitted` / `_proofAnchored`), independent of payload values;
 *   - `intentId`, `proofId`, `receiptId`, `intentCommitment` and
 *     `proofCommitment` must be non-zero (named errors), so a zero value can
 *     never create a "looks empty" slot;
 *   - its own EIP-712 domain (name CoreGuardRegistry, version "4",
 *     chainId, verifyingContract) prevents signatures from replaying across
 *     V2/V3/V4 or across chains;
 *   - V3 fee rules are kept: exact flat `feeWei` (including feeWei == 0 so
 *     stray value is refused), accounting-only treasury, operator-only
 *     withdrawal, zero-address withdrawal rejected;
 *   - immutable VERSION (EvidenceRegistryV4.0), no proxy, no state import.
 */

interface IERC1271 {
    function isValidSignature(bytes32 hash, bytes memory signature)
        external
        view
        returns (bytes4 magicValue);
}

contract EvidenceRegistryV4 {
    bytes32 public immutable VERSION;
    bytes32 public constant VERSION_KECCAK = keccak256("EvidenceRegistryV4.0");

    bytes32 private constant _EIP712_DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 private constant _NAME_HASH = keccak256("CoreGuardRegistry");
    bytes32 private constant _DOMAIN_VERSION_HASH = keccak256("4");
    bytes32 private constant _COMMIT_INTENT_TYPEHASH =
        keccak256(
            "CommitIntent(bytes32 intentId,bytes32 intentCommitment,uint256 validUntil,address signer,uint256 chainId,address verifyingContract)"
        );
    bytes32 private constant _ANCHOR_PROOF_TYPEHASH =
        keccak256(
            "AnchorProof(bytes32 proofId,bytes32 intentId,bytes32 receiptId,bytes32 proofCommitment,uint8 result,bytes32 verifierVersion,uint256 chainId,address verifyingContract)"
        );
    bytes4 private constant _ERC1271_MAGIC = 0x1626ba7e;

    error AlreadyCommitted(bytes32 id);
    error Expired(uint256 nowTimestamp, uint256 validUntil);
    error UnauthorizedIntention(bytes32 intentId);
    error InvalidSigner();
    error InvalidAuthority();
    error InvalidResultCode(uint8 result);
    error CommissionMismatch(uint256 required, uint256 provided);
    error InvalidIntentId();
    error InvalidProofId();
    error InvalidReceiptId();
    error InvalidCommitment();

    enum ProofResult { VALID, INVALID, UNVERIFIED }

    struct IntentCommit {
        bytes32 intentCommitment;
        bytes32 proofCommitment;
        bytes32 receiptId;
        uint256 validUntil;
        address signer;
    }

    struct ProofAnchor {
        bytes32 receiptId;
        bytes32 intentCommitment;
        bytes32 proofCommitment;
        bytes32 verifierVersion;
        uint256 anchoredAt;
        uint8 result;
        address signer;
        uint256 commissionPaid;
    }

    mapping(bytes32 => IntentCommit) public intentCommits;
    mapping(bytes32 => ProofAnchor) public proofAnchors;

    // Payload-independent singleton guards (never rely on a stored value that
    // could legitimately be zero).
    mapping(bytes32 => bool) private _intentCommitted;
    mapping(bytes32 => bool) private _proofAnchored;

    address public immutable feeTo;
    uint256 public immutable feeWei;
    uint256 public treasuryBalance;

    event IntentCommitted(
        bytes32 indexed intentId,
        bytes32 indexed intentCommitment,
        address indexed signer,
        uint256 validUntil,
        uint256 chainId,
        uint256 timestamp
    );

    event ProofAnchored(
        bytes32 indexed proofId,
        bytes32 indexed receiptId,
        address indexed signer,
        uint8 result,
        bytes32 verifierVersion,
        uint256 chainId,
        uint256 timestamp,
        uint256 commissionPaid
    );

    event CommissionForwarded(address indexed payer, uint256 amount, uint256 timestamp);
    event TreasuryWithdrawn(address indexed to, uint256 amount, uint256 timestamp);

    constructor(address feeTreasury, uint256 commissionWei) {
        VERSION = VERSION_KECCAK;
        require(feeTreasury != address(0), "feeTreasury zero");
        feeTo = feeTreasury;
        feeWei = commissionWei;
    }

    function domainSeparator() public view returns (bytes32) {
        return keccak256(
            abi.encode(_EIP712_DOMAIN_TYPEHASH, _NAME_HASH, _DOMAIN_VERSION_HASH, block.chainid, address(this))
        );
    }

    function commitIntentDigest(
        bytes32 intentId,
        bytes32 intentCommitment,
        uint256 validUntil,
        address signer
    ) public view returns (bytes32) {
        return keccak256(
            abi.encodePacked(
                "\x19\x01",
                domainSeparator(),
                keccak256(
                    abi.encode(
                        _COMMIT_INTENT_TYPEHASH,
                        intentId,
                        intentCommitment,
                        validUntil,
                        signer,
                        block.chainid,
                        address(this)
                    )
                )
            )
        );
    }

    function anchorProofDigest(
        bytes32 proofId,
        bytes32 intentId,
        bytes32 receiptId,
        bytes32 proofCommitment,
        uint8 result,
        bytes32 verifierVersion
    ) public view returns (bytes32) {
        return keccak256(
            abi.encodePacked(
                "\x19\x01",
                domainSeparator(),
                keccak256(
                    abi.encode(
                        _ANCHOR_PROOF_TYPEHASH,
                        proofId,
                        intentId,
                        receiptId,
                        proofCommitment,
                        result,
                        verifierVersion,
                        block.chainid,
                        address(this)
                    )
                )
            )
        );
    }

    function _authorize(bytes32 digest, address signer, bytes calldata authorization)
        private
        view
    {
        if (signer == address(0)) revert InvalidSigner();

        uint256 codeSize;
        assembly {
            codeSize := extcodesize(signer)
        }

        if (codeSize > 0) {
            IERC1271 wallet = IERC1271(signer);
            try wallet.isValidSignature(digest, authorization) returns (bytes4 magic) {
                if (magic != _ERC1271_MAGIC) revert InvalidAuthority();
            } catch {
                revert InvalidAuthority();
            }
        } else {
            if (authorization.length != 65) revert InvalidAuthority();
            bytes32 r;
            bytes32 s;
            uint8 v;
            assembly {
                r := calldataload(authorization.offset)
                s := calldataload(add(authorization.offset, 0x20))
                v := byte(0, calldataload(add(authorization.offset, 0x40)))
            }
            address recovered = ecrecover(digest, v, r, s);
            if (recovered != signer) revert InvalidAuthority();
        }
    }

    /**
     * Commit an intent. Zero ids/commitments are rejected; the singleton guard
     * is a dedicated mapping, so a zero stored value cannot reopen a slot.
     */
    function commitIntent(
        bytes32 intentId,
        bytes32 intentCommitment,
        address signer,
        uint256 validUntil,
        bytes calldata authorization
    ) external {
        if (intentId == bytes32(0)) revert InvalidIntentId();
        if (intentCommitment == bytes32(0)) revert InvalidCommitment();
        if (_intentCommitted[intentId] || intentCommits[intentId].signer != address(0)) {
            revert AlreadyCommitted(intentId);
        }
        if (block.timestamp > validUntil) revert Expired(block.timestamp, validUntil);

        _authorize(
            commitIntentDigest(intentId, intentCommitment, validUntil, signer),
            signer,
            authorization
        );

        _intentCommitted[intentId] = true;
        intentCommits[intentId] = IntentCommit({
            intentCommitment: intentCommitment,
            proofCommitment: bytes32(0),
            receiptId: bytes32(0),
            validUntil: validUntil,
            signer: signer
        });

        emit IntentCommitted(intentId, intentCommitment, signer, validUntil, block.chainid, block.timestamp);
    }

    /**
     * Anchor a proof with a flat exact commission. `proofId`, `receiptId` and
     * `proofCommitment` must be non-zero; proofId uniqueness is tracked in the
     * dedicated `_proofAnchored` mapping, not inferred from stored payload.
     */
    function anchorProof(
        bytes32 proofId,
        bytes32 intentId,
        bytes32 receiptId,
        bytes32 proofCommitment,
        uint8 result,
        bytes32 verifierVersion,
        bytes calldata authorization
    ) external payable {
        if (proofId == bytes32(0)) revert InvalidProofId();
        if (receiptId == bytes32(0)) revert InvalidReceiptId();
        if (proofCommitment == bytes32(0)) revert InvalidCommitment();
        if (_proofAnchored[proofId] || proofAnchors[proofId].signer != address(0)) {
            revert AlreadyCommitted(proofId);
        }
        if (result > uint8(ProofResult.UNVERIFIED)) revert InvalidResultCode(result);

        IntentCommit storage intent = intentCommits[intentId];
        if (intent.signer == address(0)) revert UnauthorizedIntention(intentId);
        if (block.timestamp > intent.validUntil) revert Expired(block.timestamp, intent.validUntil);

        address signer = intent.signer;
        _authorize(
            anchorProofDigest(proofId, intentId, receiptId, proofCommitment, result, verifierVersion),
            signer,
            authorization
        );

        // Exact-value rule also covers feeWei == 0: a free anchor never parks
        // stray value in the treasury.
        if (msg.value != feeWei) revert CommissionMismatch(feeWei, msg.value);

        _proofAnchored[proofId] = true;
        proofAnchors[proofId] = ProofAnchor({
            receiptId: receiptId,
            intentCommitment: intent.intentCommitment,
            proofCommitment: proofCommitment,
            verifierVersion: verifierVersion,
            anchoredAt: block.timestamp,
            result: result,
            signer: signer,
            commissionPaid: msg.value
        });

        emit ProofAnchored(proofId, receiptId, signer, result, verifierVersion, block.chainid, block.timestamp, msg.value);

        treasuryBalance += msg.value;
        emit CommissionForwarded(msg.sender, msg.value, block.timestamp);
    }

    /**
     * The DApp operator (immutable feeTo) collects commissions. Zero-address
     * withdrawal is refused; balance is zeroed before the external call.
     */
    function withdrawTreasury(address to) external {
        if (msg.sender != feeTo) revert InvalidAuthority();
        if (to == address(0)) revert InvalidAuthority();
        uint256 amount = treasuryBalance;
        treasuryBalance = 0;
        (bool ok, ) = to.call{ value: amount }("");
        require(ok, "withdraw failed");
        emit TreasuryWithdrawn(to, amount, block.timestamp);
    }

    function commissionRequired() external view returns (uint256) {
        return feeWei;
    }
}
