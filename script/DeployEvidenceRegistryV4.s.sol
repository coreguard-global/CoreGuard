// CoreGuard EvidenceRegistryV4 deployment script (SOURCE ONLY, NOT_EXECUTED).
//
// STATUS: NOT_DEPLOYED / NOT_BROADCAST. This script exists in source so the
// owner-gated deployment runbook can be reviewed before any transaction.
// Running it without --broadcast is a local/target simulation only.
//
// Required environment variables:
//   FEE_TREASURY    non-zero treasury/operator address
//   COMMISSION_WEI  flat commission in wei (0 is allowed)
//
// Allowed chain IDs: Core Testnet2 (1114) or Core Mainnet (1116). Any other
// chain is refused before the broadcast wrapper starts.
//
// Existing EvidenceRegistryV2 stays byte-identical and is never called or
// modified by this script. No state is imported from V1/V2/V3.

// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import { EvidenceRegistryV4 } from "../contracts/EvidenceRegistryV4.sol";

interface Vm {
    function envAddress(string calldata name) external returns (address);
    function envUint(string calldata name) external returns (uint256);
    function startBroadcast() external;
    function stopBroadcast() external;
}

contract DeployEvidenceRegistryV4 {
    Vm private constant VM = Vm(0x7109709ECfa91a80626fF3989D68f67F5b1DD12D);

    function deploy(address feeTreasury, uint256 commissionWei)
        public
        returns (EvidenceRegistryV4 registry)
    {
        registry = new EvidenceRegistryV4(feeTreasury, commissionWei);
    }

    function run() external returns (EvidenceRegistryV4 registry) {
        require(block.chainid == 1114 || block.chainid == 1116, "unexpected chain");
        address feeTreasury = VM.envAddress("FEE_TREASURY");
        uint256 commissionWei = VM.envUint("COMMISSION_WEI");
        require(feeTreasury != address(0), "feeTreasury zero");
        VM.startBroadcast();
        registry = deploy(feeTreasury, commissionWei);
        VM.stopBroadcast();
    }
}
