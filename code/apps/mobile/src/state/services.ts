import { router } from 'expo-router'
import { isDeviceNotCertified } from '../core/api-client.ts'
import { deviceKeyFromSecret, generateDeviceSecret, secretFromHex, secretToHex, type DeviceKey } from '../core/device-key.ts'
import { createApi } from '../platform/api.ts'
import { mockChain, rpcChain, type ChainPort } from '../platform/chain.ts'
import { config } from '../platform/env.ts'
import { loadSecret, saveSecret } from '../platform/storage.ts'
import { connectWallet, resumeWallet, type Wallet } from '../platform/wallet.ts'
import { getState, setState } from './store.ts'

// Services shared by the screens: API client, wallet, contract access and device key.

export { config }

const created = createApi(config, {
  token: () => getState().auth?.token ?? null,
  account: () => getState().auth?.address ?? null,
  mockSettings: () => getState().mock,
})
export const { mock } = created

/** The API no longer knows this phone's certificate: forget the device record and ask for a new certificate. */
function deviceRejected() {
  if (getState().device === null) return
  setState({ device: null, deviceRejected: true })
  router.replace('/device')
}

/** The API client. Every call that the API refuses because of an unknown device certificate leads to the device screen. */
export const api: typeof created.api = new Proxy(created.api, {
  get(target, property, receiver) {
    const value: unknown = Reflect.get(target, property, receiver)
    if (typeof value !== 'function') return value
    return async (...args: unknown[]) => {
      try {
        return await (value as (...a: unknown[]) => Promise<unknown>).apply(target, args)
      } catch (error) {
        if (isDeviceNotCertified(error)) deviceRejected()
        throw error
      }
    }
  },
})

let wallet: Wallet | null = null

export async function connect(): Promise<Wallet> {
  wallet = await connectWallet(config, getState().mock.persona)
  return wallet
}

/** The wallet of the signed-in account. Restores MetaMask after a restart, or asks to sign in again. */
export async function getWallet(): Promise<Wallet> {
  const auth = getState().auth
  if (auth === null) throw new Error('Sign in first.')
  if (wallet?.signer.address === auth.address) return wallet
  wallet = await resumeWallet(config, getState().mock.persona, auth.address)
  if (wallet === null) throw new Error('MetaMask is not connected to the signed-in account. Sign out and sign in again.')
  return wallet
}

export async function disconnect() {
  const current = wallet
  wallet = null
  await current?.disconnect().catch(() => {})
}

let chain: ChainPort | null = null

export function getChain(): ChainPort {
  if (mock !== null) return (chain ??= mockChain(mock))
  const target = getState().target
  if (target === null) throw new Error('Sign in first: the contract address comes from the API.')
  if (chain === null || chain.kind !== 'rpc') chain = rpcChain(config, target, getWallet)
  return chain
}

const DEVICE_KEY = 'poa.device-key.v1'
let deviceKey: DeviceKey | null = null

/** The P-256 device key of this installation. Created once and kept in expo-secure-store. */
export async function getDeviceKey(): Promise<DeviceKey> {
  if (deviceKey !== null) return deviceKey
  const stored = await loadSecret(DEVICE_KEY)
  if (stored !== null) {
    deviceKey = deviceKeyFromSecret(secretFromHex(stored))
    return deviceKey
  }
  const secret = generateDeviceSecret()
  await saveSecret(DEVICE_KEY, secretToHex(secret))
  deviceKey = deviceKeyFromSecret(secret)
  return deviceKey
}
