// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Test} from "forge-std/Test.sol";
import {IProofOfAid} from "../src/interfaces/IProofOfAid.sol";
import {ProofOfAid} from "../src/ProofOfAid.sol";
import {HostileBidder} from "./Payments.t.sol";

/// @dev Drives one package through random auctions, handovers, incidents, disputes and payouts.
///      Keeps a ghost copy of the custodian that changes only on successful ACCEPTED or
///      ACCEPTED_WITH_EXCEPTION records signed by the right keys.
contract Handler is Test {
    ProofOfAid immutable poa;
    bytes32 constant PACKAGE = keccak256("package");
    address immutable ngo;
    address immutable arbiter;
    uint256 immutable notaryKey;

    address[] public bidders; // carrierX, carrierY, carrierZ, hostile
    mapping(address => uint256) public keyOf;
    bytes32[] public jobs;

    address public ghostCustodian;
    uint256 public forgedSuccesses;
    uint256 public handovers;
    uint256 nonce;

    constructor(
        ProofOfAid poa_,
        address ngo_,
        address arbiter_,
        uint256 notaryKey_,
        address[] memory bidders_,
        uint256[] memory keys_,
        address custodian
    ) {
        poa = poa_;
        ngo = ngo_;
        arbiter = arbiter_;
        notaryKey = notaryKey_;
        for (uint256 i; i < bidders_.length; ++i) {
            bidders.push(bidders_[i]);
            keyOf[bidders_[i]] = keys_[i];
        }
        ghostCustodian = custodian;
    }

    function addKey(address account, uint256 key) external {
        keyOf[account] = key;
    }

    function _job(uint256 seed) internal view returns (bytes32) {
        if (jobs.length == 0) return bytes32(0);
        return jobs[seed % jobs.length];
    }

    // ─────────────────────────────────────────────────────────── Actions

    function createJob(uint256 legSeed, uint256 budgetSeed, uint256 stakeSeed) external {
        uint16 leg = uint16(bound(legSeed, 1, 4));
        uint256 budget = bound(budgetSeed, 1, 1 ether);
        uint256 stake = bound(stakeSeed, 0, 0.5 ether);
        vm.prank(ngo);
        try poa.createJob{value: budget}(
            PACKAGE, leg, 0, stake, uint64(block.timestamp + 1 hours), uint64(block.timestamp + 1 days)
        ) returns (
            bytes32 id
        ) {
            jobs.push(id);
        } catch {}
    }

    function bid(uint256 jobSeed, uint256 bidderSeed, uint256 amountSeed) external {
        bytes32 id = _job(jobSeed);
        if (id == bytes32(0)) return;
        IProofOfAid.JobView memory j = poa.getJob(id);
        address bidder = bidders[bidderSeed % bidders.length];
        uint256 amount = bound(amountSeed, 1, j.budget == 0 ? 1 : j.budget);
        vm.deal(bidder, bidder.balance + j.requiredStake);
        vm.prank(bidder);
        try poa.placeBid{value: j.requiredStake}(id, amount) {} catch {}
    }

    function warp(uint256 secondsSeed) external {
        vm.warp(block.timestamp + bound(secondsSeed, 1, 2 hours));
    }

    function close(uint256 jobSeed) external {
        bytes32 id = _job(jobSeed);
        if (id == bytes32(0)) return;
        try poa.closeAuction(id) {} catch {}
    }

    function cancel(uint256 jobSeed) external {
        bytes32 id = _job(jobSeed);
        if (id == bytes32(0)) return;
        vm.prank(ngo);
        try poa.cancelJob(id) {} catch {}
    }

    function renounce(uint256 jobSeed, uint256 bidderSeed) external {
        bytes32 id = _job(jobSeed);
        if (id == bytes32(0)) return;
        vm.prank(bidders[bidderSeed % bidders.length]);
        try poa.renounceJob(id) {} catch {}
    }

    function resolve(uint256 jobSeed, uint256 splitSeed) external {
        bytes32 id = _job(jobSeed);
        if (id == bytes32(0)) return;
        uint256 frozen = poa.getJob(id).frozenAmount;
        vm.prank(arbiter);
        try poa.resolveDispute(id, bound(splitSeed, 0, frozen)) {} catch {}
    }

    function withdraw(uint256 bidderSeed, bool hostileAccepts) external {
        address account = bidders[bidderSeed % bidders.length];
        if (account.code.length > 0) {
            HostileBidder(payable(account))
                .setMode(hostileAccepts ? HostileBidder.Mode.REENTER : HostileBidder.Mode.REJECT);
            try HostileBidder(payable(account)).withdraw() {} catch {}
            return;
        }
        vm.prank(account);
        try poa.withdraw() {} catch {}
    }

    /// @dev Guided path: makes sure the next leg has an awarded job, so that handovers happen often.
    function prepareNextLeg(uint256 bidderSeed, uint256 amountSeed) external {
        IProofOfAid.PackageView memory p = poa.getPackage(PACKAGE);
        if (p.state != IProofOfAid.PackageState.IN_CUSTODY) return;
        uint16 nextLeg = p.activeJobId == bytes32(0) ? 1 : poa.getJob(p.activeJobId).leg + 1;
        bytes32 id = poa.jobOfLeg(PACKAGE, nextLeg);
        if (id == bytes32(0)) {
            vm.prank(ngo);
            id = poa.createJob{value: 0.01 ether}(
                PACKAGE, nextLeg, 0, 0.001 ether, uint64(block.timestamp + 1 hours), uint64(block.timestamp + 1 days)
            );
            jobs.push(id);
        }
        IProofOfAid.JobView memory j = poa.getJob(id);
        if (j.state != IProofOfAid.JobState.OPEN) return;
        if (block.timestamp < j.biddingEnds) {
            address bidder = bidders[bidderSeed % 3]; // an EOA that can sign the handover
            vm.deal(bidder, bidder.balance + j.requiredStake);
            vm.prank(bidder);
            try poa.placeBid{value: j.requiredStake}(id, bound(amountSeed, 1, j.budget)) {} catch {}
            vm.warp(j.biddingEnds);
        }
        poa.closeAuction(id);
    }

    /// @dev A correctly signed link to a member of the winner of `jobSeed` (or the beneficiary).
    function handover(uint256 jobSeed, uint256 outcomeSeed, uint256 receiverSeed) external {
        IProofOfAid.PackageView memory p = poa.getPackage(PACKAGE);
        if (p.state != IProofOfAid.PackageState.IN_CUSTODY) return;
        IProofOfAid.Outcome outcome = IProofOfAid.Outcome(outcomeSeed % 4 + 1);

        IProofOfAid.TransferRecord memory r;
        r.packageId = PACKAGE;
        r.seq = p.seq + 1;
        r.prevHead = p.head;
        r.from = p.custodian;
        r.outcome = uint8(outcome);
        r.contentsRoot = outcome == IProofOfAid.Outcome.ACCEPTED || outcome == IProofOfAid.Outcome.REJECTED
            ? p.contentsRoot
            : keccak256(abi.encode("contents", nonce));
        r.challenge = keccak256(abi.encode("challenge", ++nonce));
        r.deadline = uint64(block.timestamp + 1 hours);
        if (outcome == IProofOfAid.Outcome.INCIDENT_REPORTED) {
            r.to = r.from;
        } else if (receiverSeed % 20 == 7) {
            r.to = p.beneficiary;
        } else {
            // Mostly the job of the next leg, sometimes any job, to also try out-of-order legs.
            uint16 nextLeg = p.activeJobId == bytes32(0) ? 1 : poa.getJob(p.activeJobId).leg + 1;
            r.jobId = jobSeed % 4 == 3 ? _job(jobSeed) : poa.jobOfLeg(PACKAGE, nextLeg);
            if (r.jobId == bytes32(0)) return;
            r.to = poa.getJob(r.jobId).taker;
        }
        if (keyOf[r.to] == 0 || keyOf[r.from] == 0) return;

        bytes32 digest = poa.hashTransferRecord(r);
        try poa.recordTransfer(r, _sign(keyOf[r.from], digest), _sign(keyOf[r.to], digest), _sign(notaryKey, digest)) {
            if (outcome == IProofOfAid.Outcome.ACCEPTED || outcome == IProofOfAid.Outcome.ACCEPTED_WITH_EXCEPTION) {
                ghostCustodian = r.to;
                handovers++;
            }
        } catch {}
    }

    /// @dev A link signed with a wrong key in one of the three positions. It must never succeed.
    function forgedHandover(uint256 jobSeed, uint256 position, uint256 wrongKeySeed) external {
        IProofOfAid.PackageView memory p = poa.getPackage(PACKAGE);
        bytes32 id = _job(jobSeed);
        if (id == bytes32(0)) return;
        IProofOfAid.TransferRecord memory r;
        r.packageId = PACKAGE;
        r.seq = p.seq + 1;
        r.prevHead = p.head;
        r.from = p.custodian;
        r.to = poa.getJob(id).taker;
        r.jobId = id;
        r.outcome = uint8(IProofOfAid.Outcome.ACCEPTED);
        r.contentsRoot = p.contentsRoot;
        r.challenge = keccak256(abi.encode("challenge", ++nonce));
        r.deadline = uint64(block.timestamp + 1 hours);

        bytes32 digest = poa.hashTransferRecord(r);
        uint256 wrongKey = bound(wrongKeySeed, 1, 1e30);
        uint256[3] memory keys = [keyOf[r.from], keyOf[r.to], notaryKey];
        position = position % 3;
        if (wrongKey == keys[position] || keys[0] == 0 || keys[1] == 0) return;
        keys[position] = wrongKey;
        try poa.recordTransfer(r, _sign(keys[0], digest), _sign(keys[1], digest), _sign(keys[2], digest)) {
            forgedSuccesses++;
        } catch {}
    }

    function _sign(uint256 key, bytes32 digest) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, digest);
        return abi.encodePacked(r, s, v);
    }
}

contract InvariantTest is Test {
    ProofOfAid poa;
    Handler handler;

    function setUp() public {
        vm.warp(1_790_000_000);
        poa = new ProofOfAid(address(this));
        address ngo = makeAddr("ngo");
        address arbiter = makeAddr("arbiter");
        address attester = makeAddr("attester");
        (address notary, uint256 notaryKey) = makeAddrAndKey("notary");
        (address warehouse, uint256 warehouseKey) = makeAddrAndKey("warehouse");
        (address beneficiary, uint256 beneficiaryKey) = makeAddrAndKey("beneficiary");
        poa.grantRole(poa.NGO_ROLE(), ngo);
        poa.grantRole(poa.ARBITER_ROLE(), arbiter);
        poa.grantRole(poa.NOTARY_ROLE(), notary);
        poa.grantRole(poa.IDENTITY_ATTESTER_ROLE(), attester);

        address[] memory bidders = new address[](4);
        uint256[] memory keys = new uint256[](4);
        (bidders[0], keys[0]) = makeAddrAndKey("carrierX");
        (bidders[1], keys[1]) = makeAddrAndKey("carrierY");
        (bidders[2], keys[2]) = makeAddrAndKey("carrierZ");
        HostileBidder hostile = new HostileBidder(poa);
        bidders[3] = address(hostile);
        keys[3] = 0; // a contract cannot sign: it can bid and be paid, never receive custody

        vm.startPrank(attester);
        for (uint256 i; i < 4; ++i) {
            poa.registerOrganization(
                keccak256(abi.encode("org", i)),
                bidders[i],
                IProofOfAid.OrgKind.COMPANY,
                uint64(block.timestamp + 3650 days)
            );
        }
        vm.stopPrank();

        vm.deal(ngo, 1_000_000 ether);
        vm.prank(ngo);
        poa.registerPackage(keccak256("package"), keccak256("contents"), warehouse, beneficiary, bytes32(0));

        handler = new Handler(poa, ngo, arbiter, notaryKey, bidders, keys, warehouse);
        handler.addKey(warehouse, warehouseKey);
        handler.addKey(beneficiary, beneficiaryKey);
        hostile.setMode(HostileBidder.Mode.REJECT);
        targetContract(address(handler));
    }

    /// forge-config: default.invariant.depth = 200
    function invariant_balanceCoversObligations() public view {
        assertGe(address(poa).balance, poa.totalObligations());
    }

    /// forge-config: default.invariant.depth = 200
    function invariant_custodyMovesOnlyThroughValidAcceptance() public view {
        assertEq(poa.getPackage(keccak256("package")).custodian, handler.ghostCustodian());
    }

    /// forge-config: default.invariant.depth = 200
    function invariant_forgedLinksNeverSucceed() public view {
        assertEq(handler.forgedSuccesses(), 0);
    }
}
