// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Test} from "forge-std/Test.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {IProofOfAid} from "../src/interfaces/IProofOfAid.sol";
import {ProofOfAid} from "../src/ProofOfAid.sol";

/// @notice The contract must reproduce packages/protocol/vectors/golden.json.
contract GoldenTest is Test {
    address constant VERIFYING_CONTRACT = 0x1111111111111111111111111111111111111111;
    address constant NGO = address(0xA11CE);

    string json;
    ProofOfAid poa;

    function setUp() public {
        json = vm.readFile("../packages/protocol/vectors/golden.json");
        vm.chainId(vm.parseJsonUint(json, ".eip712.domain.chainId"));
        deployCodeTo("ProofOfAid.sol", abi.encode(address(this)), VERIFYING_CONTRACT);
        poa = ProofOfAid(VERIFYING_CONTRACT);
    }

    function _record() internal view returns (IProofOfAid.TransferRecord memory r) {
        string memory p = ".eip712.record";
        r.packageId = vm.parseJsonBytes32(json, string.concat(p, ".packageId"));
        r.seq = uint64(vm.parseJsonUint(json, string.concat(p, ".seq")));
        r.prevHead = vm.parseJsonBytes32(json, string.concat(p, ".prevHead"));
        r.from = vm.parseJsonAddress(json, string.concat(p, ".from"));
        r.to = vm.parseJsonAddress(json, string.concat(p, ".to"));
        r.jobId = vm.parseJsonBytes32(json, string.concat(p, ".jobId"));
        r.outcome = uint8(vm.parseJsonUint(json, string.concat(p, ".outcome")));
        r.contentsRoot = vm.parseJsonBytes32(json, string.concat(p, ".contentsRoot"));
        r.manifestHash = vm.parseJsonBytes32(json, string.concat(p, ".manifestHash"));
        r.evidenceRoot = vm.parseJsonBytes32(json, string.concat(p, ".evidenceRoot"));
        r.challenge = vm.parseJsonBytes32(json, string.concat(p, ".challenge"));
        r.deadline = uint64(vm.parseJsonUint(json, string.concat(p, ".deadline")));
    }

    function test_typehashMatchesTypeString() public view {
        bytes32 expected = vm.parseJsonBytes32(json, ".eip712.transferRecordTypehash");
        assertEq(poa.TRANSFER_RECORD_TYPEHASH(), expected);
        assertEq(keccak256(bytes(vm.parseJsonString(json, ".eip712.transferRecordType"))), expected);
    }

    function test_domainSeparator() public view {
        (, string memory name, string memory version, uint256 chainId, address verifyingContract,,) = poa.eip712Domain();
        assertEq(name, vm.parseJsonString(json, ".eip712.domain.name"));
        assertEq(version, vm.parseJsonString(json, ".eip712.domain.version"));
        assertEq(chainId, vm.parseJsonUint(json, ".eip712.domain.chainId"));
        assertEq(verifyingContract, vm.parseJsonAddress(json, ".eip712.domain.verifyingContract"));
        bytes32 separator = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256(bytes(name)),
                keccak256(bytes(version)),
                chainId,
                verifyingContract
            )
        );
        assertEq(separator, vm.parseJsonBytes32(json, ".eip712.domainSeparator"));
    }

    function test_digest() public view {
        assertEq(poa.hashTransferRecord(_record()), vm.parseJsonBytes32(json, ".eip712.digest"));
    }

    function test_recoveredSigners() public view {
        bytes32 digest = poa.hashTransferRecord(_record());
        string[3] memory roles = ["sender", "receiver", "notary"];
        for (uint256 i; i < roles.length; ++i) {
            bytes memory sig = vm.parseJsonBytes(json, string.concat(".eip712.signatures.", roles[i]));
            address signer = vm.parseJsonAddress(json, string.concat(".eip712.signers.", roles[i]));
            assertEq(ECDSA.recover(digest, sig), signer, roles[i]);
        }
    }

    function test_initialHeadFromRegisterPackage() public {
        bytes32 packageId = vm.parseJsonBytes32(json, ".initialHead.packageId");
        bytes32 contentsRoot = vm.parseJsonBytes32(json, ".initialHead.contentsRoot");
        address custodian = vm.parseJsonAddress(json, ".initialHead.initialCustodian");
        bytes32 head = vm.parseJsonBytes32(json, ".initialHead.head");

        assertEq(keccak256(abi.encode(packageId, contentsRoot, custodian)), head);

        poa.grantRole(poa.NGO_ROLE(), NGO);
        vm.prank(NGO);
        poa.registerPackage(packageId, contentsRoot, custodian, address(0xBEEF), bytes32(0));
        assertEq(poa.getPackage(packageId).head, head);
    }

    function test_receiptCommitment() public view {
        bytes32 token = vm.parseJsonBytes32(json, ".receiptCommitment.receiptToken");
        bytes32 packageId = vm.parseJsonBytes32(json, ".receiptCommitment.packageId");
        assertEq(keccak256(abi.encode(token, packageId)), vm.parseJsonBytes32(json, ".receiptCommitment.commitment"));
    }

    function test_assessmentCommitment() public view {
        uint8 verdict = uint8(vm.parseJsonUint(json, ".assessmentCommitment.verdict"));
        bytes32 salt = vm.parseJsonBytes32(json, ".assessmentCommitment.salt");
        bytes32 evidenceRoot = vm.parseJsonBytes32(json, ".assessmentCommitment.evidenceRoot");
        bytes32 jobId = vm.parseJsonBytes32(json, ".assessmentCommitment.jobId");
        assertEq(
            keccak256(abi.encode(verdict, salt, evidenceRoot, jobId)),
            vm.parseJsonBytes32(json, ".assessmentCommitment.commitment")
        );
    }
}
