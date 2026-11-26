// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Base} from "./Base.t.sol";
import {IProofOfAid} from "../src/interfaces/IProofOfAid.sol";

/// The NGO of a package changes its beneficiary before the delivery. Nobody else can, and not after it.
contract BeneficiaryTest is Base {
    bytes32 job1;
    address newBeneficiary;
    uint256 newBeneficiaryKey;

    function setUp() public override {
        super.setUp();
        (newBeneficiary, newBeneficiaryKey) = _account("newBeneficiary");
        _registerPackage(true);
        job1 = _awardLeg(1, carrierX, 0.0025 ether);
        _submit(_accepted(carrierX, job1)); // carrierX holds the package on the last leg
    }

    function test_changeBeneficiary_updatesThePackageAndEmits() public {
        vm.expectEmit(address(poa));
        emit IProofOfAid.BeneficiaryChanged(PACKAGE, beneficiary, newBeneficiary);
        vm.prank(ngo);
        poa.changeBeneficiary(PACKAGE, newBeneficiary);
        assertEq(poa.getPackage(PACKAGE).beneficiary, newBeneficiary);
    }

    function test_changeBeneficiary_onlyTheNewBeneficiaryReceives() public {
        vm.prank(ngo);
        poa.changeBeneficiary(PACKAGE, newBeneficiary);

        _expectRevertSubmit(_accepted(beneficiary, 0), abi.encodeWithSelector(IProofOfAid.UnauthorizedReceiver.selector));
        _submit(_accepted(newBeneficiary, 0));
        IProofOfAid.PackageView memory p = poa.getPackage(PACKAGE);
        assertEq(uint8(p.state), uint8(IProofOfAid.PackageState.DELIVERED));
        assertEq(p.custodian, newBeneficiary);
    }

    function test_changeBeneficiary_onlyThePackageNgo() public {
        address otherNgo = makeAddr("otherNgo");
        poa.grantRole(poa.NGO_ROLE(), otherNgo);
        address[3] memory callers = [otherNgo, carrierX, beneficiary];
        for (uint256 i; i < callers.length; ++i) {
            vm.prank(callers[i]);
            vm.expectRevert(IProofOfAid.NotAuthorized.selector);
            poa.changeBeneficiary(PACKAGE, newBeneficiary);
        }
        assertEq(poa.getPackage(PACKAGE).beneficiary, beneficiary);
    }

    function test_changeBeneficiary_unknownPackageReverts() public {
        vm.prank(ngo);
        vm.expectRevert(IProofOfAid.NotAuthorized.selector);
        poa.changeBeneficiary(keccak256("no package"), newBeneficiary);
    }

    function test_changeBeneficiary_invalidWalletReverts() public {
        // Zero, the same beneficiary, or the custodian: the carrier would deliver to itself.
        address[3] memory wallets = [address(0), beneficiary, carrierX];
        for (uint256 i; i < wallets.length; ++i) {
            vm.prank(ngo);
            vm.expectRevert(IProofOfAid.InvalidAddress.selector);
            poa.changeBeneficiary(PACKAGE, wallets[i]);
        }
    }

    function test_changeBeneficiary_afterDeliveryReverts() public {
        _submit(_accepted(beneficiary, 0));
        vm.prank(ngo);
        vm.expectRevert(IProofOfAid.PackageNotInCustody.selector);
        poa.changeBeneficiary(PACKAGE, newBeneficiary);
    }

    function test_changeBeneficiary_packageWithoutPhoneReverts() public {
        bytes32 noPhone = keccak256("package without phone");
        vm.prank(ngo);
        poa.registerPackage(noPhone, CONTENTS, warehouse, address(0), RECEIPT);
        vm.prank(ngo);
        vm.expectRevert(IProofOfAid.InvalidAddress.selector);
        poa.changeBeneficiary(noPhone, newBeneficiary);
    }
}
