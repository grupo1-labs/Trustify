// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {IProofOfAid} from "../src/interfaces/IProofOfAid.sol";
import {Base} from "./Base.t.sol";

contract IncidentsTest is Base {
    bytes32 job1;
    bytes32 job2;
    uint256 constant BID1 = 0.0025 ether;
    uint256 constant BID2 = 0.002 ether;

    function setUp() public override {
        super.setUp();
        _registerPackage(true);
        job1 = _createJob(1);
        job2 = _createJob(2);
        _bid(job1, carrierX, BID1);
        _bid(job2, carrierY, BID2);
        _closeAfterBidding(job1);
        poa.closeAuction(job2);
        _submit(_accepted(carrierX, job1)); // X carries leg 1
    }

    function _exception(address to, bytes32 jobId) internal returns (IProofOfAid.TransferRecord memory) {
        return _record(to, jobId, IProofOfAid.Outcome.ACCEPTED_WITH_EXCEPTION, CONTENTS_4);
    }

    function _incident() internal returns (IProofOfAid.TransferRecord memory) {
        return _record(carrierX, 0, IProofOfAid.Outcome.INCIDENT_REPORTED, CONTENTS_4);
    }

    // ─────────────────────────────────────────────────────── Exceptions

    function test_exception_movesCustodyChangesRootAndFreezes() public {
        uint256 before = carrierX.balance;
        IProofOfAid.TransferRecord memory r = _exception(carrierY, job2);
        vm.expectEmit(address(poa));
        emit IProofOfAid.JobDisputed(job1, PACKAGE, 2, BID1 + STAKE);
        _submit(r);

        IProofOfAid.PackageView memory p = poa.getPackage(PACKAGE);
        assertEq(p.custodian, carrierY);
        assertEq(p.contentsRoot, CONTENTS_4);
        assertEq(p.activeJobId, job2);
        assertEq(uint8(p.state), uint8(IProofOfAid.PackageState.IN_CUSTODY), "the package keeps moving");

        IProofOfAid.JobView memory j = poa.getJob(job1);
        assertEq(uint8(j.state), uint8(IProofOfAid.JobState.DISPUTED));
        assertEq(j.frozenAmount, BID1 + STAKE);
        assertEq(carrierX.balance, before, "no payment");
        assertEq(uint8(_jobState(job2)), uint8(IProofOfAid.JobState.IN_PROGRESS));
        _assertSolvent();
    }

    function test_exception_needsSenderSignature() public {
        IProofOfAid.TransferRecord memory r = _exception(carrierY, job2);
        (, bytes memory toSig, bytes memory notarySig) = _signatures(r);
        vm.expectRevert(abi.encodeWithSelector(IProofOfAid.BadSignature.selector, carrierX));
        poa.recordTransfer(r, "", toSig, notarySig);
    }

    function test_exception_toBeneficiaryDelivers() public {
        _submit(_accepted(carrierY, job2));
        _submit(_exception(beneficiary, 0));
        assertEq(uint8(poa.getPackage(PACKAGE).state), uint8(IProofOfAid.PackageState.DELIVERED));
        assertEq(uint8(_jobState(job2)), uint8(IProofOfAid.JobState.DISPUTED));
    }

    function test_exception_withoutPhoneReverts() public {
        _expectRevertSubmit(
            _exception(address(0), 0), abi.encodeWithSelector(IProofOfAid.UnauthorizedReceiver.selector)
        );
    }

    // ─────────────────────────────────────────────────── Incident reports

    function test_incident_flagsJobKeepsCustody() public {
        IProofOfAid.TransferRecord memory r = _incident();
        (bytes memory fromSig,, bytes memory notarySig) = _signatures(r);
        poa.recordTransfer(r, fromSig, "", notarySig);

        IProofOfAid.PackageView memory p = poa.getPackage(PACKAGE);
        assertEq(p.custodian, carrierX);
        assertEq(p.contentsRoot, CONTENTS_4);
        assertEq(p.seq, 2);
        IProofOfAid.JobView memory j = poa.getJob(job1);
        assertTrue(j.incidentDeclared);
        assertEq(uint8(j.state), uint8(IProofOfAid.JobState.IN_PROGRESS));
    }

    function test_incident_thenCleanHandoverFreezes() public {
        _submit(_incident());
        uint256 before = carrierX.balance;
        _submit(_accepted(carrierY, job2)); // clean handover of the reduced contents
        assertEq(uint8(_jobState(job1)), uint8(IProofOfAid.JobState.DISPUTED));
        assertEq(poa.getJob(job1).frozenAmount, BID1 + STAKE);
        assertEq(carrierX.balance, before);
        assertEq(poa.getPackage(PACKAGE).custodian, carrierY);
    }

    function test_incident_toOtherAddressReverts() public {
        IProofOfAid.TransferRecord memory r = _incident();
        r.to = carrierY;
        _expectRevertSubmit(r, abi.encodeWithSelector(IProofOfAid.UnauthorizedReceiver.selector));
    }

    function test_incident_withJobIdReverts() public {
        IProofOfAid.TransferRecord memory r = _incident();
        r.jobId = job2;
        _expectRevertSubmit(r, abi.encodeWithSelector(IProofOfAid.UnauthorizedReceiver.selector));
    }

    function test_incident_needsCustodianSignature() public {
        IProofOfAid.TransferRecord memory r = _incident();
        bytes memory forged = _sign(carrierYKey, r);
        bytes memory notarySig = _sign(notaryKey, r);
        vm.expectRevert(abi.encodeWithSelector(IProofOfAid.BadSignature.selector, carrierX));
        poa.recordTransfer(r, forged, "", notarySig);
    }

    // ─────────────────────────────────────────────────────────── Disputes

    function test_resolve_splitsFrozenAmount() public {
        _submit(_exception(carrierY, job2));
        uint256 takerBefore = carrierX.balance;
        uint256 ngoBefore = ngo.balance;

        vm.expectEmit(address(poa));
        emit IProofOfAid.DisputeResolved(job1, 0.002 ether, BID1 + STAKE - 0.002 ether);
        vm.prank(arbiter);
        poa.resolveDispute(job1, 0.002 ether);

        assertEq(carrierX.balance - takerBefore, 0.002 ether);
        assertEq(ngo.balance - ngoBefore, BID1 + STAKE - 0.002 ether);
        IProofOfAid.JobView memory j = poa.getJob(job1);
        assertEq(uint8(j.state), uint8(IProofOfAid.JobState.RESOLVED));
        assertEq(j.frozenAmount, 0);
        _assertSolvent();
    }

    function test_resolve_byNonArbiterReverts() public {
        _submit(_exception(carrierY, job2));
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, ngo, poa.ARBITER_ROLE())
        );
        vm.prank(ngo);
        poa.resolveDispute(job1, 0);
    }

    function test_resolve_splitAboveFrozenReverts() public {
        _submit(_exception(carrierY, job2));
        vm.expectRevert(IProofOfAid.SplitExceedsFrozen.selector);
        vm.prank(arbiter);
        poa.resolveDispute(job1, BID1 + STAKE + 1);
    }

    function test_resolve_twiceReverts() public {
        _submit(_exception(carrierY, job2));
        vm.startPrank(arbiter);
        poa.resolveDispute(job1, 0);
        vm.expectRevert(abi.encodeWithSelector(IProofOfAid.InvalidJobState.selector, IProofOfAid.JobState.RESOLVED));
        poa.resolveDispute(job1, 0);
        vm.stopPrank();
    }

    function test_resolve_nonDisputedJobReverts() public {
        vm.expectRevert(abi.encodeWithSelector(IProofOfAid.InvalidJobState.selector, IProofOfAid.JobState.IN_PROGRESS));
        vm.prank(arbiter);
        poa.resolveDispute(job1, 0);
    }

    // ─────────────────────────────────────────────── Non-adjacent legs of one organization

    function test_handover_sameOrgOnNonAdjacentLegs() public {
        // Organization X holds legs 1 and 3. Y holds leg 2 between them.
        bytes32 job3 = _awardLeg(3, driverX, BID1);
        _submit(_accepted(carrierY, job2));
        _submit(_accepted(carrierX, job3));
        assertEq(poa.getPackage(PACKAGE).custodian, carrierX);
        assertEq(uint8(_jobState(job2)), uint8(IProofOfAid.JobState.COMPLETED));
    }
}

contract DeliveryWithoutPhoneTest is Base {
    bytes32 job1;

    function setUp() public override {
        super.setUp();
        _registerPackage(false);
        job1 = _awardLeg(1, carrierX, 0.0025 ether);
        _submit(_accepted(carrierX, job1));
    }

    function test_deliveryWithoutPhone_pendingVerification() public {
        IProofOfAid.TransferRecord memory r = _accepted(address(0), 0);
        (bytes memory fromSig,, bytes memory notarySig) = _signatures(r);
        vm.expectEmit(address(poa));
        emit IProofOfAid.PackageStateChanged(PACKAGE, IProofOfAid.PackageState.DELIVERED_PENDING_VERIFICATION);
        poa.recordTransfer(r, fromSig, "", notarySig);

        IProofOfAid.PackageView memory p = poa.getPackage(PACKAGE);
        assertEq(uint8(p.state), uint8(IProofOfAid.PackageState.DELIVERED_PENDING_VERIFICATION));
        assertEq(p.custodian, address(0));
        assertEq(p.activeJobId, job1, "verification settles this job");
        assertEq(uint8(_jobState(job1)), uint8(IProofOfAid.JobState.AWAITING_VERIFICATION));
        assertEq(poa.totalObligations(), 0.0025 ether + STAKE, "reward and stake stay held");
    }

    function test_deliveryWithoutPhone_afterIncidentDisputes() public {
        _submit(_record(carrierX, 0, IProofOfAid.Outcome.INCIDENT_REPORTED, CONTENTS_4));
        _submit(_accepted(address(0), 0));
        assertEq(uint8(_jobState(job1)), uint8(IProofOfAid.JobState.DISPUTED));
    }

    function test_deliveryWithoutPhone_toSomeoneReverts() public {
        _expectRevertSubmit(
            _accepted(beneficiary, 0), abi.encodeWithSelector(IProofOfAid.UnauthorizedReceiver.selector)
        );
    }

    function test_rejectedByNobodyReverts() public {
        _expectRevertSubmit(
            _record(address(0), 0, IProofOfAid.Outcome.REJECTED, CONTENTS),
            abi.encodeWithSelector(IProofOfAid.UnauthorizedReceiver.selector)
        );
    }
}
