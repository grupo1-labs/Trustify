// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {IProofOfAid} from "../src/interfaces/IProofOfAid.sol";
import {Base} from "./Base.t.sol";

contract RecordFuzzTest is Base {
    bytes32 job1;

    function setUp() public override {
        super.setUp();
        _registerPackage(true);
        job1 = _awardLeg(1, carrierX, 0.0025 ether);
    }

    /// @dev Overwrites field `index` (0..11) of the record with `value`, as a 32-byte word.
    function _mutate(IProofOfAid.TransferRecord memory r, uint256 index, bytes32 value) internal pure {
        assembly ("memory-safe") {
            mstore(add(r, mul(index, 0x20)), value)
        }
    }

    function _cleanValue(uint256 index, bytes32 raw) internal pure returns (bytes32) {
        if (index == 1 || index == 11) return bytes32(uint256(uint64(uint256(raw)))); // uint64
        if (index == 3 || index == 4) return bytes32(uint256(uint160(uint256(raw)))); // address
        if (index == 6) return bytes32(uint256(uint8(uint256(raw)))); // uint8
        return raw;
    }

    function testFuzz_changedFieldInvalidatesSignatures(uint256 index, bytes32 raw) public {
        index = bound(index, 0, 11);
        IProofOfAid.TransferRecord memory r = _accepted(carrierX, job1);
        (bytes memory fromSig, bytes memory toSig, bytes memory notarySig) = _signatures(r);
        bytes32 digest = poa.hashTransferRecord(r);

        bytes32 value = _cleanValue(index, raw);
        bytes32 original;
        assembly ("memory-safe") {
            original := mload(add(r, mul(index, 0x20)))
        }
        vm.assume(value != original);
        _mutate(r, index, value);

        bytes32 mutated = poa.hashTransferRecord(r);
        assertTrue(mutated != digest, "digest must change");
        (address recovered,,) = ECDSA.tryRecover(mutated, fromSig);
        assertTrue(recovered != warehouse, "sender signature must not verify");
        (recovered,,) = ECDSA.tryRecover(mutated, toSig);
        assertTrue(recovered != carrierX, "receiver signature must not verify");
        (recovered,,) = ECDSA.tryRecover(mutated, notarySig);
        assertTrue(recovered != notary, "notary signature must not verify");

        vm.expectRevert();
        poa.recordTransfer(r, fromSig, toSig, notarySig);
    }

    function testFuzz_randomSignaturesNeverMoveCustody(bytes32 seed) public {
        IProofOfAid.TransferRecord memory r = _accepted(carrierX, job1);
        uint256 key = bound(uint256(seed), 1, 1e30);
        vm.assume(key != warehouseKey && key != carrierXKey && key != notaryKey);
        bytes memory sig = _sign(key, r);
        vm.expectRevert();
        poa.recordTransfer(r, sig, sig, sig);
        assertEq(poa.getPackage(PACKAGE).custodian, warehouse);
    }
}
