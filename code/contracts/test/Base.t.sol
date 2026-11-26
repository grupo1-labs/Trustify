// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Test} from "forge-std/Test.sol";
import {IProofOfAid} from "../src/interfaces/IProofOfAid.sol";
import {ProofOfAid} from "../src/ProofOfAid.sol";

/// @notice Shared fixture: roles, organizations, a package and helpers to sign transfer records.
abstract contract Base is Test {
    ProofOfAid poa;

    address ngo = makeAddr("ngo");
    address attester = makeAddr("attester");
    address arbiter = makeAddr("arbiter");
    address notary;
    uint256 notaryKey;
    address warehouse; // NGO account that holds the package at registration
    uint256 warehouseKey;
    address carrierX;
    uint256 carrierXKey;
    address driverX; // second member of organization X
    uint256 driverXKey;
    address carrierY;
    uint256 carrierYKey;
    address carrierZ;
    uint256 carrierZKey;
    address beneficiary;
    uint256 beneficiaryKey;

    bytes32 constant ORG_X = keccak256("org X");
    bytes32 constant ORG_Y = keccak256("org Y");
    bytes32 constant ORG_Z = keccak256("org Z");
    bytes32 constant PACKAGE = keccak256("package");
    bytes32 constant CONTENTS = keccak256("5 food boxes");
    bytes32 constant CONTENTS_4 = keccak256("4 food boxes");
    bytes32 constant RECEIPT = keccak256("receipt commitment");

    uint256 constant BUDGET = 0.003 ether;
    uint256 constant STAKE = 0.001 ether;

    mapping(address => uint256) keyOf;
    uint256 challengeNonce;

    function setUp() public virtual {
        vm.warp(1_790_000_000);
        (notary, notaryKey) = _account("notary");
        (warehouse, warehouseKey) = _account("warehouse");
        (carrierX, carrierXKey) = _account("carrierX");
        (driverX, driverXKey) = _account("driverX");
        (carrierY, carrierYKey) = _account("carrierY");
        (carrierZ, carrierZKey) = _account("carrierZ");
        (beneficiary, beneficiaryKey) = _account("beneficiary");

        poa = new ProofOfAid(address(this));
        poa.grantRole(poa.NGO_ROLE(), ngo);
        poa.grantRole(poa.NOTARY_ROLE(), notary);
        poa.grantRole(poa.IDENTITY_ATTESTER_ROLE(), attester);
        poa.grantRole(poa.ARBITER_ROLE(), arbiter);

        uint64 eligibleUntil = uint64(block.timestamp + 365 days);
        vm.startPrank(attester);
        poa.registerOrganization(ORG_X, carrierX, IProofOfAid.OrgKind.COMPANY, eligibleUntil);
        poa.registerOrganization(ORG_Y, carrierY, IProofOfAid.OrgKind.INDIVIDUAL, eligibleUntil);
        poa.registerOrganization(ORG_Z, carrierZ, IProofOfAid.OrgKind.COMPANY, eligibleUntil);
        vm.stopPrank();
        vm.prank(carrierX);
        poa.setMember(driverX, true);

        vm.deal(ngo, 100 ether);
        vm.deal(carrierX, 10 ether);
        vm.deal(driverX, 10 ether);
        vm.deal(carrierY, 10 ether);
        vm.deal(carrierZ, 10 ether);
    }

    function _account(string memory name) internal returns (address account, uint256 key) {
        (account, key) = makeAddrAndKey(name);
        keyOf[account] = key;
    }

    // ─────────────────────────────────────────────────────────── Packages and jobs

    function _registerPackage(bool withPhone) internal returns (bytes32) {
        vm.prank(ngo);
        if (withPhone) poa.registerPackage(PACKAGE, CONTENTS, warehouse, beneficiary, bytes32(0));
        else poa.registerPackage(PACKAGE, CONTENTS, warehouse, address(0), RECEIPT);
        return PACKAGE;
    }

    function _createJob(uint16 leg) internal returns (bytes32) {
        vm.prank(ngo);
        return poa.createJob{value: BUDGET}(
            PACKAGE,
            leg,
            keccak256(abi.encode("terms", leg)),
            STAKE,
            uint64(block.timestamp + 2 hours),
            uint64(block.timestamp + 2 days)
        );
    }

    function _bid(bytes32 jobId, address bidder, uint256 amount) internal {
        vm.prank(bidder);
        poa.placeBid{value: STAKE}(jobId, amount);
    }

    function _closeAfterBidding(bytes32 jobId) internal {
        vm.warp(poa.getJob(jobId).biddingEnds);
        poa.closeAuction(jobId);
    }

    /// @dev Creates, bids and closes one leg. Leaves time at the end of the bidding window.
    function _awardLeg(uint16 leg, address winner, uint256 amount) internal returns (bytes32 jobId) {
        jobId = _createJob(leg);
        _bid(jobId, winner, amount);
        _closeAfterBidding(jobId);
    }

    // ─────────────────────────────────────────────────────────── Transfer records

    function _record(address to, bytes32 jobId, IProofOfAid.Outcome outcome, bytes32 contentsRoot)
        internal
        returns (IProofOfAid.TransferRecord memory r)
    {
        IProofOfAid.PackageView memory p = poa.getPackage(PACKAGE);
        r.packageId = PACKAGE;
        r.seq = p.seq + 1;
        r.prevHead = p.head;
        r.from = p.custodian;
        r.to = to;
        r.jobId = jobId;
        r.outcome = uint8(outcome);
        r.contentsRoot = contentsRoot;
        r.manifestHash = keccak256(abi.encode("manifest", r.seq));
        r.evidenceRoot = keccak256(abi.encode("evidence", r.seq));
        r.challenge = keccak256(abi.encode("challenge", ++challengeNonce));
        r.deadline = uint64(block.timestamp + 1 hours);
    }

    function _accepted(address to, bytes32 jobId) internal returns (IProofOfAid.TransferRecord memory) {
        return _record(to, jobId, IProofOfAid.Outcome.ACCEPTED, poa.getPackage(PACKAGE).contentsRoot);
    }

    function _sign(uint256 key, IProofOfAid.TransferRecord memory r) internal view returns (bytes memory) {
        (uint8 v, bytes32 rr, bytes32 s) = vm.sign(key, poa.hashTransferRecord(r));
        return abi.encodePacked(rr, s, v);
    }

    /// @dev Signs with the keys of `from` and `to` (when they have one) and the notary.
    function _submit(IProofOfAid.TransferRecord memory r) internal {
        (bytes memory fromSig, bytes memory toSig, bytes memory notarySig) = _signatures(r);
        poa.recordTransfer(r, fromSig, toSig, notarySig);
    }

    function _signatures(IProofOfAid.TransferRecord memory r)
        internal
        view
        returns (bytes memory fromSig, bytes memory toSig, bytes memory notarySig)
    {
        fromSig = _sign(keyOf[r.from], r);
        if (keyOf[r.to] != 0 && r.outcome != uint8(IProofOfAid.Outcome.INCIDENT_REPORTED)) {
            toSig = _sign(keyOf[r.to], r);
        }
        notarySig = _sign(notaryKey, r);
    }

    function _expectRevertSubmit(IProofOfAid.TransferRecord memory r, bytes memory err) internal {
        (bytes memory fromSig, bytes memory toSig, bytes memory notarySig) = _signatures(r);
        vm.expectRevert(err);
        poa.recordTransfer(r, fromSig, toSig, notarySig);
    }

    function _jobState(bytes32 jobId) internal view returns (IProofOfAid.JobState) {
        return poa.getJob(jobId).state;
    }

    function _assertSolvent() internal view {
        assertGe(address(poa).balance, poa.totalObligations(), "balance below obligations");
    }
}
