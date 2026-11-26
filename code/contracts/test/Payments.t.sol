// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {IProofOfAid} from "../src/interfaces/IProofOfAid.sol";
import {Base} from "./Base.t.sol";

/// @dev A bidder contract whose reaction to incoming ETH is configurable.
contract HostileBidder {
    enum Mode {
        ACCEPT,
        REJECT,
        REENTER
    }

    IProofOfAid immutable poa;
    Mode public mode;
    uint256 public received;
    uint256 public reentrySucceeded;

    constructor(IProofOfAid poa_) {
        poa = poa_;
    }

    function setMode(Mode m) external {
        mode = m;
    }

    function bid(bytes32 jobId, uint256 amount) external payable {
        poa.placeBid{value: msg.value}(jobId, amount);
    }

    function withdraw() external {
        poa.withdraw();
    }

    receive() external payable {
        if (mode == Mode.REJECT) revert("no ETH");
        received += msg.value;
        if (mode == Mode.REENTER) {
            try poa.withdraw() {
                reentrySucceeded++;
            } catch {}
        }
    }
}

contract PaymentsTest is Base {
    HostileBidder hostile;
    bytes32 job1;

    function setUp() public override {
        super.setUp();
        hostile = new HostileBidder(poa);
        vm.prank(carrierZ);
        poa.setMember(address(hostile), true);
        vm.deal(address(this), 10 ether);

        _registerPackage(true);
        job1 = _createJob(1);
    }

    function _hostileBid(uint256 amount) internal {
        hostile.bid{value: STAKE}(job1, amount);
    }

    function test_rejectingReceiverGetsClaimable() public {
        hostile.setMode(HostileBidder.Mode.REJECT);
        _hostileBid(0.0025 ether);

        vm.expectEmit(address(poa));
        emit IProofOfAid.PayoutDeferred(address(hostile), STAKE);
        _bid(job1, carrierX, 0.002 ether); // the outbid refund fails, the bid still succeeds

        assertEq(poa.claimable(address(hostile)), STAKE);
        assertEq(poa.getJob(job1).taker, carrierX);
        assertEq(poa.totalObligations(), BUDGET + STAKE + STAKE);
        _assertSolvent();

        hostile.setMode(HostileBidder.Mode.ACCEPT);
        hostile.withdraw();
        assertEq(hostile.received(), STAKE);
        assertEq(poa.claimable(address(hostile)), 0);
        assertEq(poa.totalObligations(), BUDGET + STAKE);
        _assertSolvent();
    }

    function test_withdrawWithNothingReverts() public {
        vm.expectRevert(IProofOfAid.NothingToWithdraw.selector);
        vm.prank(carrierX);
        poa.withdraw();
    }

    function test_reentrantReceiverCannotCollectTwice() public {
        // First, a deferred payout makes the hostile contract claimable.
        hostile.setMode(HostileBidder.Mode.REJECT);
        _hostileBid(0.0025 ether);
        _bid(job1, carrierX, 0.002 ether);
        assertEq(poa.claimable(address(hostile)), STAKE);

        // Then it withdraws and tries to withdraw again from inside receive().
        hostile.setMode(HostileBidder.Mode.REENTER);
        hostile.withdraw();
        assertEq(hostile.received(), STAKE, "paid exactly once");
        assertEq(hostile.reentrySucceeded(), 0);
        assertEq(poa.claimable(address(hostile)), 0);
        _assertSolvent();
    }

    function test_reentrantWinnerIsPaidOnceAtHandover() public {
        hostile.setMode(HostileBidder.Mode.REENTER);
        _hostileBid(0.0025 ether);
        _closeAfterBidding(job1);

        // A member of organization Z receives the package; the payout goes to the hostile winner.
        _submit(_accepted(carrierZ, job1));
        _submit(_accepted(beneficiary, 0));

        assertEq(hostile.received(), 0.0025 ether + STAKE);
        assertEq(hostile.reentrySucceeded(), 0);
        assertEq(poa.totalObligations(), 0);
        _assertSolvent();
    }

    function test_rejectingNgoRefundBecomesClaimable() public {
        // The NGO account is a contract that rejects ETH.
        RejectingNgo badNgo = new RejectingNgo();
        poa.grantRole(poa.NGO_ROLE(), address(badNgo));
        bytes32 pkg = keccak256("package 2");
        badNgo.register(poa, pkg, warehouse, beneficiary);
        bytes32 job = badNgo.createJob{value: BUDGET}(poa, pkg);

        vm.warp(block.timestamp + 2 hours);
        poa.closeAuction(job); // no bids: full refund fails
        assertEq(poa.claimable(address(badNgo)), BUDGET);
        assertEq(poa.totalObligations(), BUDGET + BUDGET, "job1 escrow plus the claimable refund");
        _assertSolvent();
    }
}

contract RejectingNgo {
    function register(IProofOfAid poa, bytes32 pkg, address custodian, address beneficiary) external {
        poa.registerPackage(pkg, keccak256("contents"), custodian, beneficiary, bytes32(0));
    }

    function createJob(IProofOfAid poa, bytes32 pkg) external payable returns (bytes32) {
        return poa.createJob{value: msg.value}(
            pkg, 1, 0, 0, uint64(block.timestamp + 1 hours), uint64(block.timestamp + 1 days)
        );
    }
}
