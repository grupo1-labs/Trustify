import { StandardMerkleTree } from '@openzeppelin/merkle-tree'
import { encodeAbiParameters, keccak256, sha256, stringToBytes, toHex, type Address, type Hex } from 'viem'
import { ZERO_HASH } from './domain.ts'

/**
 * RFC 8785 (JCS) for the JSON subset of this protocol.
 * Allowed: null, booleans, safe integers, strings, arrays and plain objects.
 * Rejected: non-integer numbers, NaN, Infinity, undefined, bigint and other objects.
 * Keys are sorted by UTF-16 code units, as JCS requires.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value)
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) throw new TypeError(`canonicalJson: only safe integers are allowed, got ${value}`)
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  const proto = typeof value === 'object' ? Object.getPrototypeOf(value) : undefined
  if (proto === Object.prototype || proto === null) {
    const record = value as Record<string, unknown>
    const members = Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
    return `{${members.join(',')}}`
  }
  throw new TypeError(`canonicalJson: unsupported value ${String(value)}`)
}

export const canonicalBytes = (value: unknown): Uint8Array => stringToBytes(canonicalJson(value))

/** keccak256 of the canonical JSON: manifestHash, termsHash and evidence metadataHash. */
export const hashJson = (value: unknown): Hex => keccak256(canonicalBytes(value))

/** SHA-256 of the original bytes of an evidence file. */
export const fileHash = (bytes: Uint8Array): Hex => sha256(bytes)

export type EvidenceLeaf = { sha256: Hex; metadataHash: Hex }

/** OpenZeppelin StandardMerkleTree over (bytes32 sha256, bytes32 metadataHash). Zero when empty. */
export function evidenceRoot(leaves: readonly EvidenceLeaf[]): Hex {
  if (leaves.length === 0) return ZERO_HASH
  const values = leaves.map((leaf) => [leaf.sha256, leaf.metadataHash])
  return StandardMerkleTree.of(values, ['bytes32', 'bytes32']).root as Hex
}

export type ContentsLeaf = { itemId: Hex; quantity: number; description: string; salt: Hex }

/**
 * OpenZeppelin StandardMerkleTree over (bytes32 itemId, uint32 quantity, bytes32 descriptionHash, bytes32 salt),
 * with descriptionHash = keccak256(utf8(description)). Zero when empty.
 */
export function contentsRoot(items: readonly ContentsLeaf[]): Hex {
  if (items.length === 0) return ZERO_HASH
  const values = items.map((item) => [item.itemId, item.quantity, keccak256(stringToBytes(item.description)), item.salt])
  return StandardMerkleTree.of(values, ['bytes32', 'uint32', 'bytes32', 'bytes32']).root as Hex
}

/** head_0 = keccak256(abi.encode(packageId, contentsRoot, initialCustodian)). */
export const initialHead = (packageId: Hex, root: Hex, initialCustodian: Address): Hex =>
  keccak256(
    encodeAbiParameters([{ type: 'bytes32' }, { type: 'bytes32' }, { type: 'address' }], [packageId, root, initialCustodian]),
  )

/** keccak256(abi.encode(receiptToken, packageId)), registered for a beneficiary without a phone. */
export const receiptCommitment = (receiptToken: Hex, packageId: Hex): Hex =>
  keccak256(encodeAbiParameters([{ type: 'bytes32' }, { type: 'bytes32' }], [receiptToken, packageId]))

/** keccak256(abi.encode(uint8 verdict, bytes32 salt, bytes32 evidenceRoot, bytes32 jobId)). */
export const assessmentCommitment = (verdict: number, salt: Hex, assessmentEvidenceRoot: Hex, jobId: Hex): Hex =>
  keccak256(
    encodeAbiParameters(
      [{ type: 'uint8' }, { type: 'bytes32' }, { type: 'bytes32' }, { type: 'bytes32' }],
      [verdict, salt, assessmentEvidenceRoot, jobId],
    ),
  )

/** 32 random bytes for package ids, challenges, nonces, salts and receipt tokens. */
export const randomBytes32 = (): Hex => toHex(crypto.getRandomValues(new Uint8Array(32)))
