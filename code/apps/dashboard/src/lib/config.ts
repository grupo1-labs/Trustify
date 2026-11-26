import { SEPOLIA_CHAIN_ID } from '@poa/protocol'
import type { Address } from 'viem'
import labels from '@/data/labels.json'

// Public values only. Vite embeds them in the page: code/.env provides the EXPO_PUBLIC_* values of the app.
const env = import.meta.env

export const config = {
  chainId: Number(env.VITE_CHAIN_ID ?? env.EXPO_PUBLIC_CHAIN_ID ?? SEPOLIA_CHAIN_ID),
  contract: String(env.VITE_PROOF_OF_AID_ADDRESS ?? env.EXPO_PUBLIC_PROOF_OF_AID_ADDRESS ?? '').toLowerCase() as Address,
  // A public RPC by default: the browser checks do not depend on any server of the project.
  rpcUrl: String(env.VITE_RPC_URL ?? 'https://ethereum-sepolia-rpc.publicnode.com'),
  apiUrl: '/api',
  indexerUrl: '/indexer',
  explorer: 'https://sepolia.etherscan.io',
  networkName: 'Sepolia',
}

/** SIMULATED profile of the demo NGO. The account is the real NGO account on Sepolia. */
export const profile = {
  name: 'NonGovOrg',
  tagline: 'Humanitarian logistics · Málaga',
  address: (String(env.VITE_NGO_ADDRESS ?? '') ||
    Object.entries(labels.accounts).find(([, label]) => label.role === 'NGO')?.[0] ||
    '0xd4c1b5f4d84cfb9c2bb9c53b33cb4c1450d8b644').toLowerCase() as Address,
}

export const txUrl = (hash: string) => `${config.explorer}/tx/${hash}`
export const addressUrl = (address: string) => `${config.explorer}/address/${address}`
export const blockUrl = (block: number) => `${config.explorer}/block/${block}`
