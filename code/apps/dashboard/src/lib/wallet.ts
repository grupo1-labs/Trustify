import { toHex, type Address, type Hex } from 'viem'
import { api } from './api'

// Sign-In with Ethereum through the browser wallet (MetaMask, EIP-1193). The token only unlocks manifests and photos.

type Eip1193 = {
  request(args: { method: string; params?: unknown[] }): Promise<unknown>
  on?(event: string, listener: (...args: unknown[]) => void): void
  removeListener?(event: string, listener: (...args: unknown[]) => void): void
}

declare global {
  interface Window {
    ethereum?: Eip1193
  }
}

export type Session = { address: Address; token: string; expiresAt: number; roles: string[] }

const KEY = 'poa.dashboard.session'

export const provider = () => (typeof window === 'undefined' ? undefined : window.ethereum)

export function storedSession(): Session | null {
  try {
    const session = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as Session | null
    return session && session.expiresAt > Date.now() ? session : null
  } catch {
    return null
  }
}

export function forget() {
  try {
    sessionStorage.removeItem(KEY)
  } catch {
    // Storage can be blocked; the session then lives in memory only.
  }
}

/** Connects the wallet, signs the SIWE message of the API with personal_sign, and keeps the token for this tab. */
export async function signIn(): Promise<Session> {
  const wallet = provider()
  if (!wallet) throw new Error('No browser wallet found. Install MetaMask to sign in.')
  const [account] = (await wallet.request({ method: 'eth_requestAccounts' })) as string[]
  if (!account) throw new Error('The wallet shared no account.')
  const address = account.toLowerCase() as Address
  const { message } = await api.challenge(address)
  const signature = (await wallet.request({ method: 'personal_sign', params: [toHex(message), address] })) as Hex
  const session = await api.session(message, signature)
  const stored: Session = { address: session.address, token: session.token, expiresAt: session.expiresAt, roles: session.roles }
  try {
    sessionStorage.setItem(KEY, JSON.stringify(stored))
  } catch {
    // Storage can be blocked; the session then lives in memory only.
  }
  return stored
}
