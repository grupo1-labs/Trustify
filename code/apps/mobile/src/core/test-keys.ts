import { keccak256, stringToBytes, hexToBytes, type Hex } from 'viem'
import { privateKeyToAccount, type LocalAccount } from 'viem/accounts'
import type { Signer } from './signer.ts'

// Public test keys derived from labels, as in packages/protocol/scripts/vectors.ts.
// SIMULATED ONLY: anybody can derive them. Never fund them and never use them outside mock mode.

export const label = (text: string): Hex => keccak256(stringToBytes(text))

export const testAccount = (name: string) => privateKeyToAccount(label(`poa-test/${name}`))

export const testDeviceSecret = (name: string): Uint8Array => hexToBytes(label(`poa-test/${name}-device`))

/** Signs locally with a viem account and never opens MetaMask: mock mode, tests and scripts. */
export function accountSigner(account: LocalAccount): Signer {
  return {
    kind: 'test-key',
    address: account.address.toLowerCase() as Signer['address'],
    ensureChain: async () => {},
    signMessage: (message) => account.signMessage({ message }),
    signTypedData: (definition) => account.signTypedData(definition),
  }
}

/** Wallet of the mock mode: a public test key. */
export const testKeySigner = (name: string): Signer => accountSigner(testAccount(name))
