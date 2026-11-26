// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {IProofOfAid} from "../src/interfaces/IProofOfAid.sol";
import {Base} from "./Base.t.sol";

contract AuctionsTest is Base {
    bytes32 job1;

    function setUp() public override {
        super.setUp();
        _registerPackage(true);
        job1 = _createJob(1);
    }

    function test_createJob_escrowsBudget() public view {
        IProofOfAid.JobView memory j = poa.getJob(job1);
        assertEq(j.packageId, PACKAGE);
        assertEq(uint8(j.kind), uint8(IProofOfAid.JobKind.CUSTODY));
        assertEq(uint8(j.state), uint8(IProofOfAid.JobState.OPEN));
        assertEq(j.leg, 1);
        assertEq(j.ngo, ngo);
        assertEq(j.budget, BUDGET);
        assertEq(j.requiredStake, STAKE);
        assertEq(poa.jobOfLeg(PACKAGE, 1), job1);
        assertEq(address(poa).balance, BUDGET);
        assertEq(poa.totalObligations(), BUDGET);
    }

    function test_createJob_idDerivation() public {
        bytes32 job2 = _createJob(2);
        assertEq(job2, keccak256(abi.encode(block.chainid, address(poa), uint256(2))));
    }

    function test_createJob_occupiedLegReverts() public {
        vm.expectRevert(abi.encodeWithSelector(IProofOfAid.InvalidJobState.selector, IProofOfAid.JobState.OPEN));
        _createJob(1);
    }

    function test_createJob_badWindowReverts() public {
        vm.startPrank(ngo);
        vm.expectRevert(IProofOfAid.BiddingClosed.selector);
        poa.createJob{value: BUDGET}(PACKAGE, 2, 0, STAKE, uint64(block.timestamp), uint64(block.timestamp + 1 days));
        vm.expectRevert(IProofOfAid.BiddingClosed.selector);
        poa.createJob{value: BUDGET}(
            PACKAGE, 2, 0, STAKE, uint64(block.timestamp + 1 hours), uint64(block.timestamp + 1 hours)
        );
        vm.expectRevert(IProofOfAid.ZeroAmount.selector);
        poa.createJob(PACKAGE, 2, 0, STAKE, uint64(block.timestamp + 1 hours), uint64(block.timestamp + 1 days));
        vm.stopPrank();
    }

    function test_createJob_otherNgoReverts() public {
        address otherNgo = makeAddr("otherNgo");
        poa.grantRole(poa.NGO_ROLE(), otherNgo);
        vm.deal(otherNgo, 1 ether);
        vm.expectRevert(IProofOfAid.NotAuthorized.selector);
        vm.prank(otherNgo);
        poa.createJob{value: BUDGET}(
            PACKAGE, 2, 0, STAKE, uint64(block.timestamp + 1 hours), uint64(block.timestamp + 1 days)
        );
    }

    // ───────────────────────────────────────────────────────────── Bids

    function test_bid_recordsBestBid() public {
        vm.expectEmit(address(poa));
        emit IProofOfAid.BidPlaced(job1, carrierX, ORG_X, 0.0025 ether);
        _bid(job1, carrierX, 0.0025 ether);
        IProofOfAid.JobView memory j = poa.getJob(job1);
        assertEq(j.taker, carrierX);
        assertEq(j.takerOrg, ORG_X);
        assertEq(j.reward, 0.0025 ether);
        assertEq(poa.totalObligations(), BUDGET + STAKE);
    }

    function test_bid_aboveBudgetReverts() public {
        vm.expectRevert(IProofOfAid.BidAboveBudget.selector);
        _bid(job1, carrierX, BUDGET + 1);
    }

    function test_bid_zeroReverts() public {
        vm.expectRevert(IProofOfAid.ZeroAmount.selector);
        _bid(job1, carrierX, 0);
    }

    function test_bid_notLowerReverts() public {
        _bid(job1, carrierX, 0.0025 ether);
        vm.expectRevert(IProofOfAid.BidNotLower.selector);
        _bid(job1, carrierY, 0.0025 ether);
    }

    function test_bid_wrongStakeReverts() public {
        vm.expectRevert(abi.encodeWithSelector(IProofOfAid.WrongStake.selector, STAKE));
        vm.prank(carrierX);
        poa.placeBid{value: STAKE - 1}(job1, 0.002 ether);
    }

    function test_bid_lateReverts() public {
        vm.warp(poa.getJob(job1).biddingEnds);
        vm.expectRevert(IProofOfAid.BiddingClosed.selector);
        _bid(job1, carrierX, 0.002 ether);
    }

    function test_bid_unregisteredBidderReverts() public {
        address stranger = makeAddr("stranger");
        vm.deal(stranger, 1 ether);
        vm.expectRevert(IProofOfAid.UnknownOrganization.selector);
        _bid(job1, stranger, 0.002 ether);
    }

    function test_bid_ineligibleBidderReverts() public {
        vm.prank(attester);
        poa.registerOrganization(ORG_X, carrierX, IProofOfAid.OrgKind.COMPANY, uint64(block.timestamp));
        vm.expectRevert(IProofOfAid.NotEligible.selector);
        _bid(job1, carrierX, 0.002 ether);
    }

    function test_bid_adjacentLegOfBestBidReverts() public {
        bytes32 job2 = _createJob(2);
        _bid(job1, carrierX, 0.0025 ether);
        vm.expectRevert(IProofOfAid.AdjacentLegConflict.selector);
        _bid(job2, driverX, 0.0025 ether); // same organization, other member
    }

    function test_bid_adjacentLegOfWinnerReverts() public {
        _bid(job1, carrierX, 0.0025 ether);
        _closeAfterBidding(job1);
        bytes32 job2 = _createJob(2);
        vm.expectRevert(IProofOfAid.AdjacentLegConflict.selector);
        _bid(job2, carrierX, 0.0025 ether);
    }

    function test_bid_nonAdjacentLegAllowed() public {
        _bid(job1, carrierX, 0.0025 ether);
        bytes32 job3 = _createJob(3);
        _bid(job3, carrierX, 0.0025 ether);
        assertEq(poa.getJob(job3).taker, carrierX);
    }

    function test_bid_outbidAdjacentOrgCanThenBid() public {
        bytes32 job2 = _createJob(2);
        _bid(job1, carrierX, 0.0025 ether);
        _bid(job1, carrierY, 0.002 ether); // X no longer holds leg 1
        _bid(job2, carrierX, 0.0025 ether);
        assertEq(poa.getJob(job2).takerOrg, ORG_X);
    }

    function test_bid_lowerBidRefundsOutbidStake() public {
        _bid(job1, carrierX, 0.0025 ether);
        uint256 before = carrierX.balance;
        _bid(job1, carrierY, 0.002 ether);
        assertEq(carrierX.balance - before, STAKE);
        assertEq(poa.getJob(job1).taker, carrierY);
        assertEq(poa.totalObligations(), BUDGET + STAKE);
        _assertSolvent();
    }

    // ────────────────────────────────────────────────────────── Closing

    function test_close_earlyReverts() public {
        vm.expectRevert(IProofOfAid.BiddingOpen.selector);
        poa.closeAuction(job1);
    }

    function test_close_withoutBidsExpiresAndRefunds() public {
        uint256 before = ngo.balance;
        vm.expectEmit(address(poa));
        emit IProofOfAid.AuctionClosed(job1, address(0), 0, BUDGET);
        _closeAfterBidding(job1);
        assertEq(uint8(_jobState(job1)), uint8(IProofOfAid.JobState.EXPIRED));
        assertEq(ngo.balance - before, BUDGET);
        assertEq(poa.jobOfLeg(PACKAGE, 1), bytes32(0), "leg freed for a new auction");
        assertEq(poa.totalObligations(), 0);
    }

    function test_close_withBidsAwardsAndRefundsUnusedBudget() public {
        _bid(job1, carrierX, 0.0025 ether);
        _bid(job1, carrierY, 0.002 ether);
        uint256 before = ngo.balance;
        vm.warp(poa.getJob(job1).biddingEnds);
        vm.prank(makeAddr("anyone"));
        poa.closeAuction(job1);

        IProofOfAid.JobView memory j = poa.getJob(job1);
        assertEq(uint8(j.state), uint8(IProofOfAid.JobState.AWARDED));
        assertEq(j.taker, carrierY);
        assertEq(j.reward, 0.002 ether);
        assertEq(ngo.balance - before, BUDGET - 0.002 ether);
        assertEq(poa.totalObligations(), 0.002 ether + STAKE);
        _assertSolvent();
    }

    function test_close_twiceReverts() public {
        _closeAfterBidding(job1);
        vm.expectRevert(abi.encodeWithSelector(IProofOfAid.InvalidJobState.selector, IProofOfAid.JobState.EXPIRED));
        poa.closeAuction(job1);
    }

    // ─────────────────────────────────────────────────────── Cancelling

    function test_cancel_withoutBidsRefunds() public {
        uint256 before = ngo.balance;
        vm.prank(ngo);
        poa.cancelJob(job1);
        assertEq(uint8(_jobState(job1)), uint8(IProofOfAid.JobState.CANCELLED));
        assertEq(ngo.balance - before, BUDGET);
        assertEq(poa.jobOfLeg(PACKAGE, 1), bytes32(0));
    }

    function test_cancel_withBidsReverts() public {
        _bid(job1, carrierX, 0.0025 ether);
        vm.expectRevert(IProofOfAid.JobHasBids.selector);
        vm.prank(ngo);
        poa.cancelJob(job1);
    }

    function test_cancel_byOtherReverts() public {
        vm.expectRevert(IProofOfAid.NotAuthorized.selector);
        vm.prank(carrierX);
        poa.cancelJob(job1);
    }

    function test_cancel_thenLegCanBeAuctionedAgain() public {
        vm.prank(ngo);
        poa.cancelJob(job1);
        bytes32 again = _createJob(1);
        assertEq(poa.jobOfLeg(PACKAGE, 1), again);
    }

    // ─────────────────────────────────────────────────────── Renouncing

    function test_renounce_refundsRewardAndFreezesStake() public {
        _bid(job1, carrierX, 0.0025 ether);
        _closeAfterBidding(job1);
        uint256 before = ngo.balance;
        vm.expectEmit(address(poa));
        emit IProofOfAid.JobAbandoned(job1, carrierX, STAKE);
        vm.prank(carrierX);
        poa.renounceJob(job1);

        IProofOfAid.JobView memory j = poa.getJob(job1);
        assertEq(uint8(j.state), uint8(IProofOfAid.JobState.ABANDONED));
        assertEq(j.frozenAmount, STAKE);
        assertEq(ngo.balance - before, 0.0025 ether);
        assertEq(poa.totalObligations(), STAKE);
        assertEq(poa.jobOfLeg(PACKAGE, 1), bytes32(0));
        _assertSolvent();
    }

    function test_renounce_byNonWinnerReverts() public {
        _bid(job1, carrierX, 0.0025 ether);
        _closeAfterBidding(job1);
        vm.expectRevert(IProofOfAid.NotAuthorized.selector);
        vm.prank(carrierY);
        poa.renounceJob(job1);
    }

    function test_renounce_afterPickupReverts() public {
        _bid(job1, carrierX, 0.0025 ether);
        _closeAfterBidding(job1);
        _submit(_accepted(carrierX, job1));
        vm.expectRevert(abi.encodeWithSelector(IProofOfAid.InvalidJobState.selector, IProofOfAid.JobState.IN_PROGRESS));
        vm.prank(carrierX);
        poa.renounceJob(job1);
    }

    function test_renounce_thenArbiterResolvesStake() public {
        _bid(job1, carrierX, 0.0025 ether);
        _closeAfterBidding(job1);
        vm.prank(carrierX);
        poa.renounceJob(job1);

        uint256 ngoBefore = ngo.balance;
        uint256 takerBefore = carrierX.balance;
        vm.prank(arbiter);
        poa.resolveDispute(job1, 0.0004 ether);
        assertEq(carrierX.balance - takerBefore, 0.0004 ether);
        assertEq(ngo.balance - ngoBefore, STAKE - 0.0004 ether);
        assertEq(uint8(_jobState(job1)), uint8(IProofOfAid.JobState.RESOLVED));
        assertEq(poa.totalObligations(), 0);
    }
}
