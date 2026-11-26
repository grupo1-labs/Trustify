// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Script, console} from "forge-std/Script.sol";
import {IProofOfAid} from "../src/interfaces/IProofOfAid.sol";
import {ProofOfAid} from "../src/ProofOfAid.sol";

/// @notice Smoke test on a deployed contract (Sepolia): one leg, NGO -> deliverer -> beneficiary.
/// @dev Keys: NGO_PRIVATE_KEY (NGO, initial custodian, relayer), NOTARY_PRIVATE_KEY,
///      IDENTITY_ATTESTER_PRIVATE_KEY, DELIVERER_PRIVATE_KEY, BENEFICIARY_PRIVATE_KEY.
///      Stage 1 `open()`, wait until the bidding window closes (3 minutes), then stage 2 `finish()`.
///      SMOKE_ID selects the package; use a new value for each run. Amounts are a few microether.
contract Smoke is Script {
    uint256 constant BUDGET = 0.00002 ether;
    uint256 constant BID = 0.000015 ether;
    uint256 constant STAKE = 0.00001 ether;
    bytes32 constant CONTENTS = keccak256("smoke: 1 food box");

    ProofOfAid poa;
    bytes32 packageId;
    bytes32 orgId;
    uint256 ngoKey;
    uint256 notaryKey;
    uint256 attesterKey;
    uint256 delivererKey;
    uint256 beneficiaryKey;

    function _load() internal {
        string memory json = vm.readFile(string.concat("deployments/", vm.toString(block.chainid), ".json"));
        poa = ProofOfAid(vm.parseJsonAddress(json, ".proofOfAid"));
        ngoKey = vm.envUint("NGO_PRIVATE_KEY");
        notaryKey = vm.envUint("NOTARY_PRIVATE_KEY");
        attesterKey = vm.envUint("IDENTITY_ATTESTER_PRIVATE_KEY");
        delivererKey = vm.envUint("DELIVERER_PRIVATE_KEY");
        beneficiaryKey = vm.envUint("BENEFICIARY_PRIVATE_KEY");
        packageId = keccak256(abi.encode("smoke package", vm.envOr("SMOKE_ID", uint256(1))));
        orgId = keccak256(abi.encode("smoke deliverer org", vm.addr(delivererKey)));
    }

    function open() external {
        _load();
        address deliverer = vm.addr(delivererKey);
        if (poa.orgOf(deliverer) == bytes32(0)) {
            vm.broadcast(attesterKey);
            poa.registerOrganization(
                orgId, deliverer, IProofOfAid.OrgKind.INDIVIDUAL, uint64(block.timestamp + 365 days)
            );
        }

        uint64 biddingEnds = uint64(block.timestamp + 3 minutes);
        vm.startBroadcast(ngoKey);
        poa.registerPackage(packageId, CONTENTS, vm.addr(ngoKey), vm.addr(beneficiaryKey), bytes32(0));
        bytes32 jobId = poa.createJob{value: BUDGET}(
            packageId, 1, keccak256("smoke: NGO -> beneficiary"), STAKE, biddingEnds, uint64(block.timestamp + 1 days)
        );
        vm.stopBroadcast();

        vm.broadcast(delivererKey);
        poa.placeBid{value: STAKE}(jobId, BID);

        console.log("Package id:");
        console.logBytes32(packageId);
        console.log("Job id:");
        console.logBytes32(jobId);
        console.log("Bidding ends at (unix):", biddingEnds);
    }

    function finish() external {
        _load();
        bytes32 jobId = poa.jobOfLeg(packageId, 1);
        vm.broadcast(ngoKey);
        poa.closeAuction(jobId);

        _handover(ngoKey, delivererKey, jobId, "pickup");
        _handover(delivererKey, beneficiaryKey, bytes32(0), "delivery");

        IProofOfAid.PackageView memory p = poa.getPackage(packageId);
        console.log("Package state (2 = DELIVERED):", uint8(p.state), "links:", p.seq);
        console.log("Job state (8 = COMPLETED):", uint8(poa.getJob(jobId).state));
    }

    function _handover(uint256 fromKey, uint256 toKey, bytes32 jobId, string memory label) internal {
        IProofOfAid.PackageView memory p = poa.getPackage(packageId);
        IProofOfAid.TransferRecord memory r = IProofOfAid.TransferRecord({
            packageId: packageId,
            seq: p.seq + 1,
            prevHead: p.head,
            from: vm.addr(fromKey),
            to: vm.addr(toKey),
            jobId: jobId,
            outcome: uint8(IProofOfAid.Outcome.ACCEPTED),
            contentsRoot: CONTENTS,
            manifestHash: keccak256(abi.encode("smoke manifest", packageId, label)),
            evidenceRoot: keccak256(abi.encode("smoke evidence", packageId, label)),
            challenge: keccak256(abi.encode("smoke challenge", packageId, p.seq + 1)),
            deadline: uint64(block.timestamp + 1 hours)
        });
        bytes32 digest = poa.hashTransferRecord(r);
        vm.broadcast(ngoKey); // relayer
        poa.recordTransfer(r, _sign(fromKey, digest), _sign(toKey, digest), _sign(notaryKey, digest));
    }

    function _sign(uint256 key, bytes32 digest) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, digest);
        return abi.encodePacked(r, s, v);
    }
}
