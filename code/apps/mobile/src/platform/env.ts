import { readConfig } from '../core/config.ts'

// Expo inlines EXPO_PUBLIC_* only when each variable is read by its full name.
export const config = readConfig({
  EXPO_PUBLIC_API_URL: process.env.EXPO_PUBLIC_API_URL,
  EXPO_PUBLIC_CHAIN_ID: process.env.EXPO_PUBLIC_CHAIN_ID,
  EXPO_PUBLIC_RPC_URL: process.env.EXPO_PUBLIC_RPC_URL,
  EXPO_PUBLIC_PROOF_OF_AID_ADDRESS: process.env.EXPO_PUBLIC_PROOF_OF_AID_ADDRESS,
  EXPO_PUBLIC_MOCK_API: process.env.EXPO_PUBLIC_MOCK_API,
  EXPO_PUBLIC_MOCK_WALLET: process.env.EXPO_PUBLIC_MOCK_WALLET,
})
