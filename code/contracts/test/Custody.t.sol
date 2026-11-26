// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {IProofOfAid} from "../src/interfaces/IProofOfAid.sol";
import {Base} from "./Base.t.sol";

contract IdentityTest is Base {
    function test_registerOrganization_setsAdminAsMember() public view {
        IProofOfAid.OrganizationView memory org = poa.getOrganization(ORG_X);
        assertEq(org.admin, carrierX);
        assertEq(uint8(org.kind), uint8(IProofOfAid.OrgKind.COMPANY));
        assertEq(poa.orgOf(carrierX), ORG_X);
        assertEq(poa.orgOf(driverX), ORG_X);
    }

    function test_registerOrganization_onlyAttester() public {
        vm.expectRevert(
            abi.encodeWithSelector(
                IAccessControl.AccessControlUnauthorizedAccount.selector, ngo, poa.IDENTITY_ATTESTER_ROLE()
            )
        );
        vm.prank(ngo);
        poa.registerOrganization(keccak256("new"), ngo, IProofOfAid.OrgKind.COMPANY, uint64(block.timestamp + 1));
    }

    function test_registerOrganization_adminOfAnotherOrgReverts() public {
        vm.expectRevert(IProofOfAid.InvalidAddress.selector);
        vm.prank(attester);
        poa.registerOrganization(keccak256("new"), carrierY, IProofOfAid.OrgKind.COMPANY, uint64(block.timestamp + 1));
    }

    function test_setMember_onlyAdmin() public {
        vm.expectRevert(IProofOfAid.NotAuthorized.selector);
        vm.prank(driverX);
        poa.setMember(makeAddr("someone"), true);
    }

    function test_setMember_memberOfAnotherOrgReverts() public {
        vm.expectRevert(IProofOfAid.InvalidAddress.selector);
        vm.prank(carrierX);
        poa.setMember(carrierY, true);
    }

    function test_setMember_remove() public {
        vm.prank(carrierX);
        poa.setMember(driverX, false);
        assertEq(poa.orgOf(driverX), bytes32(0));
    }
}

contract PackageTest is Base {
    function test_registerPackage() public {
        _registerPackage(true);
        IProofOfAid.PackageView memory p = poa.getPackage(PACKAGE);
        assertEq(p.custodian, warehouse);
        assertEq(p.seq, 0);
        assertEq(uint8(p.state), uint8(IProofOfAid.PackageState.IN_CUSTODY));
        assertEq(p.head, keccak256(abi.encode(PACKAGE, CONTENTS, warehouse)));
        assertEq(p.contentsRoot, CONTENTS);
        assertEq(p.beneficiary, beneficiary);
    }

    function test_registerPackage_twiceReverts() public {
        _registerPackage(true);
        vm.expectRevert(IProofOfAid.PackageExists.selector);
        _registerPackage(true);
    }

    function test_registerPackage_needsExactlyOneRecipientForm() public {
        vm.startPrank(ngo);
        vm.expectRevert(IProofOfAid.InvalidAddress.selector);
        poa.registerPackage(PACKAGE, CONTENTS, warehouse, beneficiary, RECEIPT);
        vm.expectRevert(IProofOfAid.InvalidAddress.selector);
        poa.registerPackage(PACKAGE, CONTENTS, warehouse, address(0), bytes32(0));
        vm.stopPrank();
    }

    function test_registerPackage_onlyNgo() public {
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, carrierX, poa.NGO_ROLE())
        );
        vm.prank(carrierX);
        poa.registerPackage(PACKAGE, CONTENTS, warehouse, beneficiary, bytes32(0));
    }
}

contract CustodyTest is Base {
    bytes32 job1;

    function setUp() public override {
        super.setUp();
        _registerPackage(true);
        job1 = _awardLeg(1, carrierX, 0.0025 ether);
    }

    function test_accepted_movesCustodyAndHead() public {
        IProofOfAid.TransferRecord memory r = _accepted(carrierX, job1);
        bytes32 digest = poa.hashTransferRecord(r);

        vm.expectEmit(address(poa));
        emit IProofOfAid.TransferRecorded(
            PACKAGE, warehouse, carrierX, 1, digest, job1, 1, CONTENTS, r.manifestHash, r.evidenceRoot, r.challenge
        );
        _submit(r);

        IProofOfAid.PackageView memory p = poa.getPackage(PACKAGE);
        assertEq(p.custodian, carrierX);
        assertEq(p.seq, 1);
        assertEq(p.head, digest);
        assertEq(p.activeJobId, job1);
        assertEq(uint8(_jobState(job1)), uint8(IProofOfAid.JobState.IN_PROGRESS));
        assertTrue(poa.isChallengeUsed(r.challenge));
    }

    function test_anyMemberOfWinnerCanReceive() public {
        _submit(_accepted(driverX, job1));
        assertEq(poa.getPackage(PACKAGE).custodian, driverX);
    }

    function test_replaySameRecordReverts() public {
        IProofOfAid.TransferRecord memory r = _accepted(carrierX, job1);
        (bytes memory a, bytes memory b, bytes memory c) = _signatures(r);
        poa.recordTransfer(r, a, b, c);
        vm.expectRevert(IProofOfAid.ChallengeUsed.selector);
        poa.recordTransfer(r, a, b, c);
    }

    function test_challengeUsedOnAnotherPackageReverts() public {
        IProofOfAid.TransferRecord memory r = _accepted(carrierX, job1);
        _submit(r);

        bytes32 other = keccak256("other package");
        vm.prank(ngo);
        poa.registerPackage(other, CONTENTS, warehouse, beneficiary, bytes32(0));
        IProofOfAid.TransferRecord memory r2 = _record(beneficiary, 0, IProofOfAid.Outcome.ACCEPTED, CONTENTS);
        r2.packageId = other;
        r2.seq = 1;
        r2.prevHead = poa.getPackage(other).head;
        r2.from = warehouse;
        r2.challenge = r.challenge;
        _expectRevertSubmit(r2, abi.encodeWithSelector(IProofOfAid.ChallengeUsed.selector));
    }

    function test_wrongSequenceReverts() public {
        IProofOfAid.TransferRecord memory r = _accepted(carrierX, job1);
        r.seq = 2;
        _expectRevertSubmit(r, abi.encodeWithSelector(IProofOfAid.WrongSequence.selector));
    }

    function test_wrongPrevHeadReverts() public {
        IProofOfAid.TransferRecord memory r = _accepted(carrierX, job1);
        r.prevHead = keccak256("forged");
        _expectRevertSubmit(r, abi.encodeWithSelector(IProofOfAid.WrongPrevHead.selector));
    }

    function test_senderNotCustodianReverts() public {
        IProofOfAid.TransferRecord memory r = _accepted(carrierX, job1);
        r.from = carrierY;
        _expectRevertSubmit(r, abi.encodeWithSelector(IProofOfAid.NotCustodian.selector));
    }

    function test_receiverNotWinnerReverts() public {
        _expectRevertSubmit(
            _accepted(carrierY, job1), abi.encodeWithSelector(IProofOfAid.UnauthorizedReceiver.selector)
        );
    }

    function test_receiverWithoutJobAndNotBeneficiaryReverts() public {
        _expectRevertSubmit(_accepted(carrierX, 0), abi.encodeWithSelector(IProofOfAid.UnauthorizedReceiver.selector));
    }

    function test_receiverOfNonAwardedJobReverts() public {
        bytes32 open = _createJob(2);
        _expectRevertSubmit(
            _accepted(carrierY, open), abi.encodeWithSelector(IProofOfAid.UnauthorizedReceiver.selector)
        );
    }

    function test_legsAreSequential() public {
        bytes32 job2 = _awardLeg(2, carrierY, 0.002 ether);
        // The NGO holds the package, so only leg 1 can receive it.
        _expectRevertSubmit(
            _accepted(carrierY, job2), abi.encodeWithSelector(IProofOfAid.UnauthorizedReceiver.selector)
        );
    }

    function test_receiverNoLongerEligibleReverts() public {
        vm.prank(attester);
        poa.registerOrganization(ORG_X, carrierX, IProofOfAid.OrgKind.COMPANY, uint64(block.timestamp));
        _expectRevertSubmit(_accepted(carrierX, job1), abi.encodeWithSelector(IProofOfAid.NotEligible.selector));
    }

    function test_toDeliveryWithoutPhoneWhenBeneficiaryExistsReverts() public {
        _expectRevertSubmit(_accepted(address(0), 0), abi.encodeWithSelector(IProofOfAid.UnauthorizedReceiver.selector));
    }

    function test_wrongSenderSignatureReverts() public {
        IProofOfAid.TransferRecord memory r = _accepted(carrierX, job1);
        (, bytes memory toSig, bytes memory notarySig) = _signatures(r);
        bytes memory forged = _sign(carrierYKey, r);
        vm.expectRevert(abi.encodeWithSelector(IProofOfAid.BadSignature.selector, warehouse));
        poa.recordTransfer(r, forged, toSig, notarySig);
    }

    function test_signatureOverAnotherDigestReverts() public {
        IProofOfAid.TransferRecord memory r = _accepted(carrierX, job1);
        (bytes memory fromSig,, bytes memory notarySig) = _signatures(r);
        bytes32 original = r.manifestHash;
        r.manifestHash = keccak256("other manifest");
        bytes memory toSig = _sign(carrierXKey, r); // the receiver signs another digest
        r.manifestHash = original;
        vm.expectRevert(abi.encodeWithSelector(IProofOfAid.BadSignature.selector, carrierX));
        poa.recordTransfer(r, fromSig, toSig, notarySig);
    }

    function test_malformedSignatureReverts() public {
        IProofOfAid.TransferRecord memory r = _accepted(carrierX, job1);
        (bytes memory fromSig,, bytes memory notarySig) = _signatures(r);
        vm.expectRevert(abi.encodeWithSelector(IProofOfAid.BadSignature.selector, carrierX));
        poa.recordTransfer(r, fromSig, hex"1234", notarySig);
    }

    function test_notaryWithoutRoleReverts() public {
        IProofOfAid.TransferRecord memory r = _accepted(carrierX, job1);
        (bytes memory fromSig, bytes memory toSig,) = _signatures(r);
        bytes memory fakeNotary = _sign(carrierZKey, r);
        vm.expectRevert(IProofOfAid.NotAuthorized.selector);
        poa.recordTransfer(r, fromSig, toSig, fakeNotary);
    }

    function test_revokedNotaryReverts() public {
        poa.revokeRole(poa.NOTARY_ROLE(), notary);
        _expectRevertSubmit(_accepted(carrierX, job1), abi.encodeWithSelector(IProofOfAid.NotAuthorized.selector));
    }

    function test_expiredDeadlineReverts() public {
        IProofOfAid.TransferRecord memory r = _accepted(carrierX, job1);
        vm.warp(r.deadline + 1);
        _expectRevertSubmit(r, abi.encodeWithSelector(IProofOfAid.RecordExpired.selector));
    }

    function test_invalidOutcomeReverts() public {
        IProofOfAid.TransferRecord memory r = _accepted(carrierX, job1);
        r.outcome = 0;
        _expectRevertSubmit(r, abi.encodeWithSelector(IProofOfAid.InvalidOutcome.selector));
        r.outcome = 5;
        _expectRevertSubmit(r, abi.encodeWithSelector(IProofOfAid.InvalidOutcome.selector));
    }

    function test_acceptedWithChangedContentsReverts() public {
        IProofOfAid.TransferRecord memory r = _record(carrierX, job1, IProofOfAid.Outcome.ACCEPTED, CONTENTS_4);
        _expectRevertSubmit(r, abi.encodeWithSelector(IProofOfAid.ContentsRootChanged.selector));
    }

    function test_unknownPackageReverts() public {
        IProofOfAid.TransferRecord memory r = _accepted(carrierX, job1);
        r.packageId = keccak256("unknown");
        _expectRevertSubmit(r, abi.encodeWithSelector(IProofOfAid.UnknownPackage.selector));
    }

    function test_rejected_keepsCustodyAndExtendsChain() public {
        IProofOfAid.TransferRecord memory r = _record(carrierX, job1, IProofOfAid.Outcome.REJECTED, CONTENTS);
        (, bytes memory toSig, bytes memory notarySig) = _signatures(r);
        poa.recordTransfer(r, "", toSig, notarySig); // the sender signature is optional

        IProofOfAid.PackageView memory p = poa.getPackage(PACKAGE);
        assertEq(p.custodian, warehouse);
        assertEq(p.seq, 1);
        assertEq(p.head, poa.hashTransferRecord(r));
        assertEq(uint8(_jobState(job1)), uint8(IProofOfAid.JobState.AWARDED));

        // The chain continues from the rejection.
        _submit(_accepted(carrierX, job1));
        assertEq(poa.getPackage(PACKAGE).seq, 2);
        assertEq(poa.getPackage(PACKAGE).custodian, carrierX);
    }

    function test_rejected_needsReceiverSignature() public {
        IProofOfAid.TransferRecord memory r = _record(carrierX, job1, IProofOfAid.Outcome.REJECTED, CONTENTS);
        (bytes memory fromSig,, bytes memory notarySig) = _signatures(r);
        vm.expectRevert(abi.encodeWithSelector(IProofOfAid.BadSignature.selector, carrierX));
        poa.recordTransfer(r, fromSig, "", notarySig);
    }

    function test_rejected_withChangedContentsReverts() public {
        IProofOfAid.TransferRecord memory r = _record(carrierX, job1, IProofOfAid.Outcome.REJECTED, CONTENTS_4);
        _expectRevertSubmit(r, abi.encodeWithSelector(IProofOfAid.ContentsRootChanged.selector));
    }

    function test_deliveryToBeneficiary() public {
        _submit(_accepted(carrierX, job1));
        vm.expectEmit(address(poa));
        emit IProofOfAid.PackageStateChanged(PACKAGE, IProofOfAid.PackageState.DELIVERED);
        _submit(_accepted(beneficiary, 0));

        IProofOfAid.PackageView memory p = poa.getPackage(PACKAGE);
        assertEq(uint8(p.state), uint8(IProofOfAid.PackageState.DELIVERED));
        assertEq(p.custodian, beneficiary);
        assertEq(p.activeJobId, bytes32(0));
        assertEq(uint8(_jobState(job1)), uint8(IProofOfAid.JobState.COMPLETED));
    }

    function test_transferAfterDeliveredReverts() public {
        _submit(_accepted(beneficiary, 0));
        _expectRevertSubmit(_accepted(carrierX, job1), abi.encodeWithSelector(IProofOfAid.PackageNotInCustody.selector));
    }

    function test_fullRoute_twoLegsThenBeneficiary() public {
        bytes32 job2 = _createJob(2);
        _bid(job2, carrierY, 0.002 ether);
        _closeAfterBidding(job2);

        _submit(_accepted(carrierX, job1));
        uint256 before = carrierX.balance;
        _submit(_accepted(carrierY, job2));
        assertEq(carrierX.balance - before, 0.0025 ether + STAKE, "bid plus stake paid at handover");
        assertEq(uint8(_jobState(job1)), uint8(IProofOfAid.JobState.COMPLETED));

        before = carrierY.balance;
        _submit(_accepted(beneficiary, 0));
        assertEq(carrierY.balance - before, 0.002 ether + STAKE);
        assertEq(poa.totalObligations(), 0);
        assertEq(address(poa).balance, 0);
    }
}
