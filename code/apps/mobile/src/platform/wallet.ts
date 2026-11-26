import { createEVMClient, type MetamaskConnectEVM } from '@metamask/connect-evm'
import { Linking } from 'react-native'
import { createWalletClient, custom, toHex, type Address, type EIP1193Provider, type Hex, type WalletClient } from 'viem'
import type { AppConfig } from '../core/config.ts'
import type { Persona } from '../core/mock/world.ts'
import type { Signer } from '../core/signer.ts'
import { testKeySigner } from '../core/test-keys.ts'

// Participant wallet. MetaMask Mobile through MetaMask Connect EVM: the private key never enters the app.
// In mock mode a public test key replaces MetaMask (SIMULATED wallet).

export type Wallet = {
  signer: Signer
  /** Sends transactions (bids, withdrawals). Null for the test-key wallet: its bids go to the mock chain. */
  walletClient: WalletClient | null
  disconnect: () => Promise<void>
}

let clientPromise: Promise<MetamaskConnectEVM> | null = null

function metamask(config: AppConfig): Promise<MetamaskConnectEVM> {
  if (config.rpcUrl === null) throw new Error('Set EXPO_PUBLIC_RPC_URL: MetaMask Connect needs an RPC URL for the chain.')
  const rpcUrl = config.rpcUrl
  clientPromise ??= createEVMClient({
    dapp: { name: 'Trustify', url: 'https://trustify.app' },
    api: { supportedNetworks: { [toHex(config.chainId)]: rpcUrl } },
    // Keep preferExtension at its default (true). In React Native, connect-multichain 2.1 takes the
    // "install modal" branch when it is false; that modal is empty on React Native and never calls
    // preferredOpenLink, so MetaMask never opens. With true, it opens the deeplink directly.
    ui: { preferExtension: true, showInstallModal: false },
    mobile: {
      preferredOpenLink: (link: string) => {
        void Linking.openURL(link)
      },
    },
  })
  return clientPromise
}

const testKeyName = (persona: Persona) => (persona === 'carrier' ? 'sender' : 'receiver')

function testKeyWallet(persona: Persona): Wallet {
  return { signer: testKeySigner(testKeyName(persona)), walletClient: null, disconnect: async () => {} }
}

function metaMaskWallet(client: MetamaskConnectEVM, account: Address): Wallet {
  const provider = client.getProvider()
  const walletClient = createWalletClient({ account, transport: custom(provider as unknown as EIP1193Provider) })
  const signer: Signer = {
    kind: 'metamask',
    address: account,
    ensureChain: async (chainId) => {
      const wanted = toHex(chainId)
      const current = client.selectedChainId ?? ((await provider.request({ method: 'eth_chainId' })) as Hex)
      if (current?.toLowerCase() !== wanted) await client.switchChain({ chainId: wanted })
    },
    signMessage: (message) => walletClient.signMessage({ account, message }),
    signTypedData: (definition) => walletClient.signTypedData({ ...(definition as Parameters<WalletClient['signTypedData']>[0]), account }),
  }
  return { signer, walletClient, disconnect: () => client.disconnect() }
}

/** Opens MetaMask and asks for an account on the configured chain. */
export async function connectWallet(config: AppConfig, persona: Persona): Promise<Wallet> {
  if (config.mockWallet) return testKeyWallet(persona)
  const client = await metamask(config)
  const { accounts } = await client.connect({ chainIds: [toHex(config.chainId)] })
  const account = accounts[0]?.toLowerCase() as Address | undefined
  if (account === undefined) throw new Error('MetaMask returned no account.')
  return metaMaskWallet(client, account)
}

/** Restores the wallet after an app restart. Null when MetaMask has no session for the expected account. */
export async function resumeWallet(config: AppConfig, persona: Persona, expected: Address): Promise<Wallet | null> {
  if (config.mockWallet) {
    const wallet = testKeyWallet(persona)
    return wallet.signer.address === expected ? wallet : null
  }
  const client = await metamask(config)
  const account = (client.selectedAccount ?? client.accounts[0])?.toLowerCase()
  return account === expected ? metaMaskWallet(client, expected) : null
}
