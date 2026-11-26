import type { Address, Hex, TypedDataDefinition } from 'viem'

// What the flows need from a participant wallet. MetaMask implements it on the phone;
// a local test-key account implements it in mock mode and in the tests.

export type Signer = {
  kind: 'metamask' | 'test-key'
  /** Lowercase account. */
  address: Address
  /** Switches the wallet to the chain of an EIP-712 domain. MetaMask refuses typed data on another chain. */
  ensureChain: (chainId: number) => Promise<void>
  /** personal_sign */
  signMessage: (message: string) => Promise<Hex>
  /** eth_signTypedData_v4 */
  signTypedData: (definition: TypedDataDefinition) => Promise<Hex>
}
