// Global shims that MetaMask Connect EVM needs in React Native (see its React Native quickstart).
// index.ts imports this file right after react-native-get-random-values, before any other code.
// The Event and CustomEvent shims of the quickstart are omitted: they are only needed with Wagmi.
import { Buffer } from 'buffer'

type WindowShim = {
  location?: { hostname: string; href: string }
  addEventListener?: (...args: unknown[]) => void
  removeEventListener?: (...args: unknown[]) => void
  dispatchEvent?: (...args: unknown[]) => boolean
}

const scope = globalThis as unknown as { Buffer?: typeof Buffer; window?: WindowShim }

if (!scope.Buffer) scope.Buffer = Buffer

const windowShim: WindowShim = scope.window ?? {}
if (!windowShim.location) windowShim.location = { hostname: 'trustify.app', href: 'https://trustify.app' }
if (typeof windowShim.addEventListener !== 'function') windowShim.addEventListener = () => {}
if (typeof windowShim.removeEventListener !== 'function') windowShim.removeEventListener = () => {}
if (typeof windowShim.dispatchEvent !== 'function') windowShim.dispatchEvent = () => true
scope.window = windowShim
