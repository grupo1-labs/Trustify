import * as Crypto from 'expo-crypto'
import { File } from 'expo-file-system'
import { bytesToHex, type Hex } from 'viem'

// Evidence files. The app hashes the original bytes right after capture, before anything else reads them.

export const readBytes = (uri: string): Promise<Uint8Array<ArrayBuffer>> => new File(uri).bytes()

/** SHA-256 of the file, computed natively by expo-crypto. Returns the time it took. */
export async function hashFile(uri: string): Promise<{ sha256: Hex; sizeBytes: number; hashMs: number }> {
  const bytes = await readBytes(uri)
  const start = Date.now()
  const digest = await Crypto.digest(Crypto.CryptoDigestAlgorithm.SHA256, bytes)
  return { sha256: bytesToHex(new Uint8Array(digest)), sizeBytes: bytes.length, hashMs: Date.now() - start }
}
