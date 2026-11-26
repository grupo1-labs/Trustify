import { p256 } from '@noble/curves/nist.js'
import { deviceIdOf, devicePublicKey, signAsDevice } from '@poa/protocol'
import { bytesToHex, hexToBytes, type Hex } from 'viem'

// Software device key (core scope). The design places it in Android Keystore with Key Attestation (H7).
// The secret stays on the phone (expo-secure-store); only the public key and signatures leave it.

export type DeviceKey = {
  secret: Uint8Array
  publicKey: Hex
  deviceId: Hex
  sign: (message: Uint8Array) => Hex
}

export function deviceKeyFromSecret(secret: Uint8Array): DeviceKey {
  const publicKey = devicePublicKey(secret)
  return { secret, publicKey, deviceId: deviceIdOf(publicKey), sign: (message) => signAsDevice(message, secret) }
}

/** New P-256 secret from crypto.getRandomValues (react-native-get-random-values on Android). */
export const generateDeviceSecret = (): Uint8Array => p256.utils.randomSecretKey()

export const secretToHex = (secret: Uint8Array): Hex => bytesToHex(secret)

export function secretFromHex(hex: string): Uint8Array {
  if (!/^0x[0-9a-f]{64}$/.test(hex)) throw new Error('Stored device key is malformed')
  return hexToBytes(hex as Hex)
}
