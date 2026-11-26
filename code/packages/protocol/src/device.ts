import { p256 } from '@noble/curves/nist.js'
import { bytesToHex, hexToBytes, keccak256, type Hex } from 'viem'
import { canonicalBytes } from './hashing.ts'
import type { EvidenceMetadata, PresenceStatement } from './manifest.ts'

// Device signatures: ECDSA P-256 over SHA-256 of the message bytes ("SHA256withECDSA" on Android).
// Transport format: compact r||s (64 bytes). Android Keystore returns DER: the app converts it.
// Verifiers accept high-S values, because Android Keystore does not normalize them.

/** deviceId = keccak256(uncompressed P-256 public key). */
export const deviceIdOf = (publicKey: Hex): Hex => keccak256(publicKey)

/** The exact bytes that a device key signs. */
export const deviceMessage = {
  evidence: (metadata: EvidenceMetadata): Uint8Array => canonicalBytes(metadata),
  presence: (statement: PresenceStatement): Uint8Array => canonicalBytes(statement),
  approval: (transferDigest: Hex): Uint8Array => hexToBytes(transferDigest),
}

/** Software device key (prototype fallback when no hardware key is available). */
export const devicePublicKey = (secretKey: Uint8Array): Hex => bytesToHex(p256.getPublicKey(secretKey, false))

export const signAsDevice = (message: Uint8Array, secretKey: Uint8Array): Hex => bytesToHex(p256.sign(message, secretKey))

export function verifyDeviceSignature(publicKey: Hex, message: Uint8Array, signature: Hex): boolean {
  try {
    return p256.verify(hexToBytes(signature), message, hexToBytes(publicKey), { lowS: false })
  } catch {
    return false
  }
}
