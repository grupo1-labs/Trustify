// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Script, console} from "forge-std/Script.sol";
import {IProofOfAid} from "../src/interfaces/IProofOfAid.sol";
import {ProofOfAid} from "../src/ProofOfAid.sol";

/// @notice Local demo on Anvil: two-leg route, an exception at the second handover, delivery and arbitration.
/// @dev Stage 1 `open()`: organizations, package, two auctions, bids.
///      Advance time past the bidding window (60 s), then stage 2 `finish()`: close auctions, three
///      signed handovers, dispute resolution. Every signature is a real EIP-712 signature from an
///      Anvil test key; the API, the app and the evidence store are not involved.
contract Demo is Script {
    string constant MNEMONIC = "test test test test test test test test test test test junk";
    bytes32 constant ORG_X = keccak256("demo org X");
    bytes32 constant ORG_Y = keccak256("demo org Y");
    bytes32 constant CONTENTS_5 = keccak256("demo: 5 food boxes");
    bytes32 constant CONTENTS_4 = keccak256("demo: 4 food boxes");

    ProofOfAid poa;
    bytes32 packageId;
    uint256 deployerKey; // acts as the relayer
    uint256 notaryKey;
    uint256 ngoKey;
    uint256 arbiterKey;
    uint256 attesterKey;
    uint256 warehouseKey;
    uint256 carrierXKey;
    uint256 carrierYKey;
    uint256 beneficiaryKey;

    function _load() internal {
        require(block.chainid == 31337, "the demo runs on Anvil only");
        string memory json = vm.readFile("deployments/31337.json");
        poa = ProofOfAid(vm.parseJsonAddress(json, ".proofOfAid"));
        deployerKey = vm.deriveKey(MNEMONIC, 0);
        notaryKey = vm.deriveKey(MNEMONIC, 1);
        ngoKey = vm.deriveKey(MNEMONIC, 2);
        arbiterKey = vm.deriveKey(MNEMONIC, 3);
        attesterKey = vm.deriveKey(MNEMONIC, 4);
        warehouseKey = vm.deriveKey(MNEMONIC, 5);
        carrierXKey = vm.deriveKey(MNEMONIC, 6);
        carrierYKey = vm.deriveKey(MNEMONIC, 7);
        beneficiaryKey = vm.deriveKey(MNEMONIC, 8);
        packageId = keccak256(abi.encode("demo package", vm.envOr("DEMO_ID", uint256(1))));
    }

    // ────────────────────────────────────────────────────────────── Stage 1

    function open() external {
        _load();
        uint64 eligibleUntil = uint64(block.timestamp + 365 days);
        vm.startBroadcast(attesterKey);
        poa.registerOrganization(ORG_X, vm.addr(carrierXKey), IProofOfAid.OrgKind.COMPANY, eligibleUntil);
        poa.registerOrganization(ORG_Y, vm.addr(carrierYKey), IProofOfAid.OrgKind.INDIVIDUAL, eligibleUntil);
        vm.stopBroadcast();

        uint64 biddingEnds = uint64(block.timestamp + 60);
        uint64 deadline = uint64(block.timestamp + 1 days);
        vm.startBroadcast(ngoKey);
        poa.registerPackage(packageId, CONTENTS_5, vm.addr(warehouseKey), vm.addr(beneficiaryKey), bytes32(0));
        bytes32 job1 = poa.createJob{value: 0.003 ether}(
            packageId, 1, keccak256("Warehouse A -> hub B"), 0.001 ether, biddingEnds, deadline
        );
        bytes32 job2 = poa.createJob{value: 0.003 ether}(
            packageId, 2, keccak256("Hub B -> distribution point C"), 0.001 ether, biddingEnds, deadline
        );
        vm.stopBroadcast();

        vm.broadcast(carrierXKey);
        poa.placeBid{value: 0.001 ether}(job1, 0.0025 ether);
        vm.broadcast(carrierYKey);
        poa.placeBid{value: 0.001 ether}(job2, 0.002 ether);

        console.log("Package id:");
        console.logBytes32(packageId);
        console.log("Leg 1 best bid: 0.0025 ETH by carrier X. Leg 2 best bid: 0.002 ETH by carrier Y.");
        console.log("Bidding ends at", biddingEnds);
    }

    // ────────────────────────────────────────────────────────────── Stage 2

    function finish() external {
        _load();
        bytes32 job1 = poa.jobOfLeg(packageId, 1);
        bytes32 job2 = poa.jobOfLeg(packageId, 2);

        vm.startBroadcast(deployerKey);
        poa.closeAuction(job1);
        poa.closeAuction(job2);
        vm.stopBroadcast();
        console.log("Auctions closed. Leg 1 state:", _state(job1), "Leg 2 state:", _state(job2));

        // Warehouse -> carrier X: clean pickup.
        _handover(warehouseKey, carrierXKey, job1, IProofOfAid.Outcome.ACCEPTED, CONTENTS_5, "pickup");
        console.log("1. Carrier X holds the package. Leg 1:", _state(job1));

        // Carrier X -> carrier Y: Y counts 4 of 5 boxes and records an exception.
        uint256 xBefore = vm.addr(carrierXKey).balance;
        _handover(carrierXKey, carrierYKey, job2, IProofOfAid.Outcome.ACCEPTED_WITH_EXCEPTION, CONTENTS_4, "exception");
        console.log("2. Exception: carrier Y holds 4 of 5 boxes. Leg 1:", _state(job1));
        console.log("   Frozen for the arbiter (wei):", poa.getJob(job1).frozenAmount);
        console.log("   Paid to carrier X (wei):", vm.addr(carrierXKey).balance - xBefore);

        // Carrier Y -> beneficiary: clean delivery of the 4 boxes pays leg 2.
        uint256 yBefore = vm.addr(carrierYKey).balance;
        _handover(carrierYKey, beneficiaryKey, bytes32(0), IProofOfAid.Outcome.ACCEPTED, CONTENTS_4, "delivery");
        console.log("3. Delivered. Leg 2:", _state(job2));
        console.log("   Paid to carrier Y (wei):", vm.addr(carrierYKey).balance - yBefore);

        // The arbiter returns the bid to carrier X and gives the stake to the NGO.
        vm.broadcast(arbiterKey);
        poa.resolveDispute(job1, 0.0025 ether);
        console.log("4. Arbiter decided. Leg 1:", _state(job1));

        IProofOfAid.PackageView memory p = poa.getPackage(packageId);
        console.log("Package state (2 = DELIVERED):", uint8(p.state), "links:", p.seq);
        console.log("Contract balance:", address(poa).balance, "obligations:", poa.totalObligations());
    }

    function _handover(
        uint256 fromKey,
        uint256 toKey,
        bytes32 jobId,
        IProofOfAid.Outcome outcome,
        bytes32 contentsRoot,
        string memory label
    ) internal {
        IProofOfAid.PackageView memory p = poa.getPackage(packageId);
        IProofOfAid.TransferRecord memory r = IProofOfAid.TransferRecord({
            packageId: packageId,
            seq: p.seq + 1,
            prevHead: p.head,
            from: vm.addr(fromKey),
            to: vm.addr(toKey),
            jobId: jobId,
            outcome: uint8(outcome),
            contentsRoot: contentsRoot,
            manifestHash: keccak256(abi.encode("demo manifest", label)),
            evidenceRoot: keccak256(abi.encode("demo evidence", label)),
            challenge: keccak256(abi.encode("demo challenge", packageId, p.seq + 1)),
            deadline: uint64(block.timestamp + 1 hours)
        });
        bytes32 digest = poa.hashTransferRecord(r);
        vm.broadcast(deployerKey);
        poa.recordTransfer(r, _sign(fromKey, digest), _sign(toKey, digest), _sign(notaryKey, digest));
    }

    function _sign(uint256 key, bytes32 digest) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, digest);
        return abi.encodePacked(r, s, v);
    }

    function _state(bytes32 jobId) internal view returns (string memory) {
        string[12] memory names = [
            "NONE",
            "OPEN",
            "CANCELLED",
            "EXPIRED",
            "AWARDED",
            "ABANDONED",
            "IN_PROGRESS",
            "AWAITING_VERIFICATION",
            "COMPLETED",
            "DISPUTED",
            "OVERDUE",
            "RESOLVED"
        ];
        return names[uint8(poa.getJob(jobId).state)];
    }
}
