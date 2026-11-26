// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {IProofOfAid} from "../src/interfaces/IProofOfAid.sol";
import {Base} from "./Base.t.sol";

contract VerificationTest is Base {
    bytes32 job1;
    address verifierA = makeAddr("verifierA");
    address verifierB = makeAddr("verifierB");
    bytes32 constant ORG_A = keccak256("verifier org A");
    bytes32 constant ORG_B = keccak256("verifier org B");
    uint256 constant V_REWARD = 0.0005 ether;
    uint256 constant V_STAKE = 0.0002 ether;
    uint256 constant BID1 = 0.0025 ether;
    bytes32 constant SALT_A = keccak256("salt A");
    bytes32 constant SALT_B = keccak256("salt B");
    bytes32 constant EVIDENCE_A = keccak256("evidence A");
    bytes32 constant EVIDENCE_B = keccak256("evidence B");

    function setUp() public override {
        super.setUp();
        vm.startPrank(attester);
        poa.registerOrganization(ORG_A, verifierA, IProofOfAid.OrgKind.INDIVIDUAL, uint64(block.timestamp + 365 days));
        poa.registerOrganization(ORG_B, verifierB, IProofOfAid.OrgKind.INDIVIDUAL, uint64(block.timestamp + 365 days));
        vm.stopPrank();
        vm.deal(verifierA, 1 ether);
        vm.deal(verifierB, 1 ether);

        _registerPackage(false);
        job1 = _awardLeg(1, carrierX, BID1);
        _submit(_accepted(carrierX, job1));
        _submit(_accepted(address(0), 0)); // delivery without a phone
    }

    function _createVerification() internal returns (bytes32 id) {
        vm.prank(ngo);
        id = poa.createVerificationJob{value: V_REWARD}(
            PACKAGE, keccak256("visit terms"), V_STAKE, uint64(block.timestamp + 3 days)
        );
    }

    function _assignAndAccept(bytes32 id, address verifier) internal {
        vm.prank(ngo);
        poa.assignVerifier(id, verifier);
        vm.prank(verifier);
        poa.acceptAssignment{value: V_STAKE}(id);
    }

    function _commitment(IProofOfAid.Verdict verdict, bytes32 salt, bytes32 evidence, bytes32 id)
        internal
        pure
        returns (bytes32)
    {
        return keccak256(abi.encode(uint8(verdict), salt, evidence, id));
    }

    /// @dev Two verification jobs, both assigned, accepted and committed.
    function _committed(IProofOfAid.Verdict verdictA, IProofOfAid.Verdict verdictB)
        internal
        returns (bytes32 a, bytes32 b)
    {
        a = _createVerification();
        b = _createVerification();
        _assignAndAccept(a, verifierA);
        _assignAndAccept(b, verifierB);
        vm.prank(verifierA);
        poa.commitAssessment(a, _commitment(verdictA, SALT_A, EVIDENCE_A, a));
        vm.prank(verifierB);
        poa.commitAssessment(b, _commitment(verdictB, SALT_B, EVIDENCE_B, b));
    }

    function test_twoConfirmationsVerifyAndSettleCustodyJob() public {
        (bytes32 a, bytes32 b) = _committed(IProofOfAid.Verdict.CONFIRMED, IProofOfAid.Verdict.CONFIRMED);
        uint256 aBefore = verifierA.balance;
        uint256 xBefore = carrierX.balance;

        vm.prank(verifierA);
        poa.revealAssessment(a, IProofOfAid.Verdict.CONFIRMED, SALT_A, EVIDENCE_A);
        assertEq(verifierA.balance - aBefore, V_REWARD + V_STAKE, "paid at reveal");
        assertEq(uint8(poa.getPackage(PACKAGE).state), uint8(IProofOfAid.PackageState.DELIVERED_PENDING_VERIFICATION));

        vm.expectEmit(address(poa));
        emit IProofOfAid.PackageStateChanged(PACKAGE, IProofOfAid.PackageState.VERIFIED);
        vm.prank(verifierB);
        poa.revealAssessment(b, IProofOfAid.Verdict.CONFIRMED, SALT_B, EVIDENCE_B);

        assertEq(uint8(poa.getPackage(PACKAGE).state), uint8(IProofOfAid.PackageState.VERIFIED));
        assertEq(uint8(_jobState(job1)), uint8(IProofOfAid.JobState.COMPLETED));
        assertEq(carrierX.balance - xBefore, BID1 + STAKE);
        assertEq(poa.totalObligations(), 0);
        assertEq(address(poa).balance, 0);
    }

    function test_differentVerdictsDisputePackageAndJob() public {
        (bytes32 a, bytes32 b) = _committed(IProofOfAid.Verdict.CONFIRMED, IProofOfAid.Verdict.NOT_CONFIRMED);
        uint256 bBefore = verifierB.balance;
        vm.prank(verifierA);
        poa.revealAssessment(a, IProofOfAid.Verdict.CONFIRMED, SALT_A, EVIDENCE_A);
        vm.prank(verifierB);
        poa.revealAssessment(b, IProofOfAid.Verdict.NOT_CONFIRMED, SALT_B, EVIDENCE_B);

        assertEq(verifierB.balance - bBefore, V_REWARD + V_STAKE, "paid whatever the verdict");
        assertEq(uint8(poa.getPackage(PACKAGE).state), uint8(IProofOfAid.PackageState.DISPUTED));
        assertEq(uint8(_jobState(job1)), uint8(IProofOfAid.JobState.DISPUTED));
        assertEq(poa.getJob(job1).frozenAmount, BID1 + STAKE);

        vm.startPrank(arbiter);
        poa.resolvePackageDispute(PACKAGE, false);
        poa.resolveDispute(job1, 0);
        vm.stopPrank();
        assertEq(uint8(poa.getPackage(PACKAGE).state), uint8(IProofOfAid.PackageState.NOT_DELIVERED));
        assertEq(poa.totalObligations(), 0);
    }

    function test_resolvePackageDispute_confirms() public {
        (bytes32 a, bytes32 b) = _committed(IProofOfAid.Verdict.NOT_CONFIRMED, IProofOfAid.Verdict.CONFIRMED);
        vm.prank(verifierA);
        poa.revealAssessment(a, IProofOfAid.Verdict.NOT_CONFIRMED, SALT_A, EVIDENCE_A);
        vm.prank(verifierB);
        poa.revealAssessment(b, IProofOfAid.Verdict.CONFIRMED, SALT_B, EVIDENCE_B);
        vm.prank(arbiter);
        poa.resolvePackageDispute(PACKAGE, true);
        assertEq(uint8(poa.getPackage(PACKAGE).state), uint8(IProofOfAid.PackageState.VERIFIED));
    }

    function test_resolvePackageDispute_onlyArbiterAndOnlyDisputed() public {
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, ngo, poa.ARBITER_ROLE())
        );
        vm.prank(ngo);
        poa.resolvePackageDispute(PACKAGE, true);
        vm.expectRevert(IProofOfAid.PackageNotInCustody.selector);
        vm.prank(arbiter);
        poa.resolvePackageDispute(PACKAGE, true);
    }

    // ────────────────────────────────────────────────────────────── Abuse

    function test_createVerificationJob_onlyPendingPackage() public {
        bytes32 other = keccak256("other");
        vm.startPrank(ngo);
        poa.registerPackage(other, CONTENTS, warehouse, beneficiary, bytes32(0));
        vm.expectRevert(IProofOfAid.PackageNotInCustody.selector);
        poa.createVerificationJob{value: V_REWARD}(other, 0, V_STAKE, uint64(block.timestamp + 1 days));
        vm.stopPrank();
    }

    function test_createVerificationJob_atMostTwo() public {
        _createVerification();
        _createVerification();
        vm.expectRevert(abi.encodeWithSelector(IProofOfAid.InvalidJobState.selector, IProofOfAid.JobState.OPEN));
        _createVerification();
    }

    function test_assignVerifier_custodianOrgExcluded() public {
        bytes32 a = _createVerification();
        vm.expectRevert(IProofOfAid.NotEligible.selector);
        vm.prank(ngo);
        poa.assignVerifier(a, driverX); // member of the organization that carried leg 1
    }

    function test_assignVerifier_sameOrgAsOtherVerifierExcluded() public {
        bytes32 a = _createVerification();
        bytes32 b = _createVerification();
        address colleague = makeAddr("colleague of A");
        vm.prank(verifierA);
        poa.setMember(colleague, true);
        vm.startPrank(ngo);
        poa.assignVerifier(a, verifierA);
        vm.expectRevert(IProofOfAid.NotEligible.selector);
        poa.assignVerifier(b, colleague);
        vm.stopPrank();
    }

    function test_acceptAssignment_wrongStakeOrCallerReverts() public {
        bytes32 a = _createVerification();
        vm.prank(ngo);
        poa.assignVerifier(a, verifierA);
        vm.expectRevert(abi.encodeWithSelector(IProofOfAid.WrongStake.selector, V_STAKE));
        vm.prank(verifierA);
        poa.acceptAssignment{value: 1}(a);
        vm.expectRevert(IProofOfAid.NotAuthorized.selector);
        vm.prank(verifierB);
        poa.acceptAssignment{value: V_STAKE}(a);
    }

    function test_commitTwiceReverts() public {
        (bytes32 a,) = _committed(IProofOfAid.Verdict.CONFIRMED, IProofOfAid.Verdict.CONFIRMED);
        vm.expectRevert(IProofOfAid.AlreadyCommitted.selector);
        vm.prank(verifierA);
        poa.commitAssessment(a, keccak256("other"));
    }

    function test_revealBeforeBothCommitsReverts() public {
        bytes32 a = _createVerification();
        bytes32 b = _createVerification();
        _assignAndAccept(a, verifierA);
        _assignAndAccept(b, verifierB);
        vm.prank(verifierA);
        poa.commitAssessment(a, _commitment(IProofOfAid.Verdict.CONFIRMED, SALT_A, EVIDENCE_A, a));
        vm.expectRevert(IProofOfAid.RevealTooEarly.selector);
        vm.prank(verifierA);
        poa.revealAssessment(a, IProofOfAid.Verdict.CONFIRMED, SALT_A, EVIDENCE_A);
    }

    function test_revealWithoutCommitReverts() public {
        bytes32 a = _createVerification();
        _assignAndAccept(a, verifierA);
        vm.expectRevert(IProofOfAid.NotCommitted.selector);
        vm.prank(verifierA);
        poa.revealAssessment(a, IProofOfAid.Verdict.CONFIRMED, SALT_A, EVIDENCE_A);
    }

    function test_revealWithChangedVerdictReverts() public {
        (bytes32 a,) = _committed(IProofOfAid.Verdict.CONFIRMED, IProofOfAid.Verdict.CONFIRMED);
        vm.startPrank(verifierA);
        vm.expectRevert(IProofOfAid.BadReveal.selector);
        poa.revealAssessment(a, IProofOfAid.Verdict.NOT_CONFIRMED, SALT_A, EVIDENCE_A);
        vm.expectRevert(IProofOfAid.BadReveal.selector);
        poa.revealAssessment(a, IProofOfAid.Verdict.CONFIRMED, SALT_B, EVIDENCE_A);
        vm.stopPrank();
    }

    function test_revealTwiceReverts() public {
        (bytes32 a,) = _committed(IProofOfAid.Verdict.CONFIRMED, IProofOfAid.Verdict.CONFIRMED);
        vm.startPrank(verifierA);
        poa.revealAssessment(a, IProofOfAid.Verdict.CONFIRMED, SALT_A, EVIDENCE_A);
        vm.expectRevert(abi.encodeWithSelector(IProofOfAid.InvalidJobState.selector, IProofOfAid.JobState.COMPLETED));
        poa.revealAssessment(a, IProofOfAid.Verdict.CONFIRMED, SALT_A, EVIDENCE_A);
        vm.stopPrank();
    }

    function test_cancelUnassignedVerificationFreesSlot() public {
        bytes32 a = _createVerification();
        _createVerification();
        vm.prank(ngo);
        poa.cancelJob(a);
        _createVerification(); // the freed slot takes a new job
        assertEq(poa.totalObligations(), BID1 + STAKE + 2 * V_REWARD);
    }
}
