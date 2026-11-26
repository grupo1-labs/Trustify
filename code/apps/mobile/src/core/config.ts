import { ANVIL_CHAIN_ID, SEPOLIA_CHAIN_ID } from '@poa/protocol'
import type { Address } from 'viem'

// App configuration from EXPO_PUBLIC_* variables. They are embedded in the APK: never secrets.

export type AppConfig = {
  apiUrl: string
  chainId: number
  /** RPC for contract reads and for MetaMask Connect. Null only on chains without a public default. */
  rpcUrl: string | null
  /** Lowercase address of ProofOfAid, or null to trust GET /health after a match with the chain. */
  contract: Address | null
  /** Answer the API from the protocol fixtures (simulated API, notary and contract). */
  mockApi: boolean
  /** The simulated API runs on the laptop (scripts/mock-server.ts) and serves several phones. Implies mockApi. */
  mockServer: boolean
  /** Sign with a public test key instead of MetaMask. Only allowed together with mockApi. */
  mockWallet: boolean
  explorerUrl: string | null
}

export type ConfigEnv = {
  EXPO_PUBLIC_API_URL?: string
  EXPO_PUBLIC_CHAIN_ID?: string
  EXPO_PUBLIC_RPC_URL?: string
  EXPO_PUBLIC_PROOF_OF_AID_ADDRESS?: string
  EXPO_PUBLIC_MOCK_API?: string
  EXPO_PUBLIC_MOCK_WALLET?: string
}

/** Public fallback RPC for Sepolia reads when EXPO_PUBLIC_RPC_URL is empty or a template. */
export const SEPOLIA_PUBLIC_RPC = 'https://ethereum-sepolia-rpc.publicnode.com'

const EXPLORERS: Record<number, string> = { [SEPOLIA_CHAIN_ID]: 'https://sepolia.etherscan.io' }

/** A value copied from .env.example keeps its <PLACEHOLDER>; treat it as unset. */
const value = (raw: string | undefined): string | null => {
  const trimmed = raw?.trim() ?? ''
  return trimmed === '' || trimmed.includes('<') ? null : trimmed
}

const flag = (raw: string | undefined): boolean => ['1', 'true', 'yes'].includes(value(raw)?.toLowerCase() ?? '')

export function readConfig(env: ConfigEnv): AppConfig {
  const chainId = Number(value(env.EXPO_PUBLIC_CHAIN_ID) ?? SEPOLIA_CHAIN_ID)
  if (!Number.isSafeInteger(chainId) || chainId <= 0) throw new Error(`EXPO_PUBLIC_CHAIN_ID is not a chain id: ${env.EXPO_PUBLIC_CHAIN_ID}`)

  const contractText = value(env.EXPO_PUBLIC_PROOF_OF_AID_ADDRESS)
  if (contractText !== null && !/^0x[0-9a-fA-F]{40}$/.test(contractText)) {
    throw new Error(`EXPO_PUBLIC_PROOF_OF_AID_ADDRESS is not an address: ${contractText}`)
  }

  const mockServer = value(env.EXPO_PUBLIC_MOCK_API)?.toLowerCase() === 'server'
  const mockApi = mockServer || flag(env.EXPO_PUBLIC_MOCK_API)
  // Default in mock mode: the test-key wallet, so that every screen works without MetaMask.
  const mockWallet = mockApi && (value(env.EXPO_PUBLIC_MOCK_WALLET) === null || flag(env.EXPO_PUBLIC_MOCK_WALLET))

  const rpcUrl =
    value(env.EXPO_PUBLIC_RPC_URL) ?? (chainId === SEPOLIA_CHAIN_ID ? SEPOLIA_PUBLIC_RPC : chainId === ANVIL_CHAIN_ID ? 'http://127.0.0.1:8545' : null)

  return {
    apiUrl: (value(env.EXPO_PUBLIC_API_URL) ?? 'http://localhost:3000').replace(/\/+$/, ''),
    chainId,
    rpcUrl,
    contract: contractText === null ? null : (contractText.toLowerCase() as Address),
    mockApi,
    mockServer,
    mockWallet,
    explorerUrl: EXPLORERS[chainId] ?? null,
  }
}

export const txUrl = (config: AppConfig, txHash: string): string | null => (config.explorerUrl === null ? null : `${config.explorerUrl}/tx/${txHash}`)

export const addressUrl = (config: AppConfig, address: string): string | null =>
  config.explorerUrl === null ? null : `${config.explorerUrl}/address/${address}`

/** Deployment blocks from contracts/deployments/<chainId>.json: event reads start there. A test keeps them equal. */
export const DEPLOYMENTS: { chainId: number; contract: Address; block: bigint }[] = [
  { chainId: SEPOLIA_CHAIN_ID, contract: '0x0f39e4a8a63ba8dbc2c5252d07d7390287e2e4e1', block: 11_778_744n },
]

/** First block to read events of `contract` from. 0 for an unknown deployment (a local Anvil chain). */
export const deploymentBlock = (chainId: number, contract: string): bigint =>
  DEPLOYMENTS.find((d) => d.chainId === chainId && d.contract === contract.toLowerCase())?.block ?? 0n
