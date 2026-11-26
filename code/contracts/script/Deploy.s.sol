// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Script, console} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {ProofOfAid} from "../src/ProofOfAid.sol";

/// @notice Deploys ProofOfAid, grants the four operational roles and writes deployments/<chainId>.json.
/// @dev Role holders derive from the private keys in the environment (see code/.env.example).
///      On Anvil (chain 31337) an unset or empty key falls back to the public Anvil test mnemonic.
contract Deploy is Script {
    string constant ANVIL_MNEMONIC = "test test test test test test test test test test test junk";

    function run() external returns (ProofOfAid poa) {
        uint256 deployerKey = _key("DEPLOYER_PRIVATE_KEY", 0);
        address deployer = vm.addr(deployerKey);
        address notary = vm.addr(_key("NOTARY_PRIVATE_KEY", 1));
        address ngo = vm.addr(_key("NGO_PRIVATE_KEY", 2));
        address arbiter = vm.addr(_key("ARBITER_PRIVATE_KEY", 3));
        address attester = vm.addr(_key("IDENTITY_ATTESTER_PRIVATE_KEY", 4));
        uint256 startBlock = block.number;

        vm.startBroadcast(deployerKey);
        poa = new ProofOfAid(deployer);
        poa.grantRole(poa.NGO_ROLE(), ngo);
        poa.grantRole(poa.NOTARY_ROLE(), notary);
        poa.grantRole(poa.IDENTITY_ATTESTER_ROLE(), attester);
        poa.grantRole(poa.ARBITER_ROLE(), arbiter);
        vm.stopBroadcast();

        string memory roles = "roles";
        vm.serializeAddress(roles, "admin", deployer);
        vm.serializeAddress(roles, "ngo", ngo);
        vm.serializeAddress(roles, "notary", notary);
        vm.serializeAddress(roles, "identityAttester", attester);
        roles = vm.serializeAddress(roles, "arbiter", arbiter);

        string memory out = "deployment";
        vm.serializeUint(out, "chainId", block.chainid);
        vm.serializeAddress(out, "proofOfAid", address(poa));
        // The deployment transaction is in this block or a later one: use it as the first block to scan.
        vm.serializeUint(out, "deploymentBlock", startBlock);
        out = vm.serializeString(out, "roles", roles);

        if (vm.isContext(VmSafe.ForgeContext.ScriptDryRun)) {
            console.log("Dry run: deployments file not written. Add --broadcast to deploy.");
            return poa;
        }
        vm.createDir("deployments", true);
        string memory path = string.concat("deployments/", vm.toString(block.chainid), ".json");
        vm.writeJson(out, path);
        console.log("ProofOfAid deployed at", address(poa));
        console.log("Wrote", path);
    }

    function _key(string memory name, uint32 anvilIndex) internal view returns (uint256) {
        string memory value = vm.envOr(name, string(""));
        if (bytes(value).length > 0) return vm.parseUint(value);
        require(block.chainid == 31337, string.concat(name, " is not set"));
        return vm.deriveKey(ANVIL_MNEMONIC, anvilIndex);
    }
}
