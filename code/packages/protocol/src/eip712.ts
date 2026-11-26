import { hashTypedData, type Address, type Hex } from 'viem'
import { EIP712_NAME, EIP712_VERSION } from './domain.ts'
import { TRANSFER_RECORD_FIELDS } from './generated/contract.ts'

export const transferRecordTypes = { TransferRecord: TRANSFER_RECORD_FIELDS } as const

/** Exact EIP-712 type string. The contract's TRANSFER_RECORD_TYPEHASH is keccak256 of it. */
export const TRANSFER_RECORD_TYPE = `TransferRecord(${TRANSFER_RECORD_FIELDS.map((f) => `${f.type} ${f.name}`).join(',')})`

/** Signed once per app installation with MetaMask. Verified off-chain by the API and by auditors. */
export const deviceCertificateTypes = {
  DeviceCertificate: [
    { name: 'participant', type: 'address' },
    { name: 'devicePublicKey', type: 'bytes' },
    { name: 'platform', type: 'string' },
    { name: 'attestationHash', type: 'bytes32' },
    { name: 'issuedAt', type: 'uint64' },
  ],
} as const

export type PoaDomain = {
  name: typeof EIP712_NAME
  version: typeof EIP712_VERSION
  chainId: number
  verifyingContract: Address
}

export const poaDomain = (chainId: number, verifyingContract: Address): PoaDomain => ({
  name: EIP712_NAME,
  version: EIP712_VERSION,
  chainId,
  verifyingContract,
})

export type TransferRecord = {
  packageId: Hex
  seq: bigint
  prevHead: Hex
  from: Address
  to: Address
  jobId: Hex
  outcome: number
  contentsRoot: Hex
  manifestHash: Hex
  evidenceRoot: Hex
  challenge: Hex
  deadline: bigint
}

/** JSON form used by the API: the uint64 fields travel as numbers. */
export type TransferRecordJson = Omit<TransferRecord, 'seq' | 'deadline'> & { seq: number; deadline: number }

export const recordFromJson = (record: TransferRecordJson): TransferRecord => ({
  ...record,
  seq: BigInt(record.seq),
  deadline: BigInt(record.deadline),
})

export const recordToJson = (record: TransferRecord): TransferRecordJson => ({
  ...record,
  seq: Number(record.seq),
  deadline: Number(record.deadline),
})

/** EIP-712 digest of a transfer record. It is also the new head of the package chain. */
export const transferRecordDigest = (domain: PoaDomain, record: TransferRecord): Hex =>
  hashTypedData({ domain, types: transferRecordTypes, primaryType: 'TransferRecord', message: record })

export type DeviceCertificateMessage = {
  participant: Address
  devicePublicKey: Hex
  platform: string
  attestationHash: Hex
  issuedAt: bigint
}

export const deviceCertificateDigest = (domain: PoaDomain, certificate: DeviceCertificateMessage): Hex =>
  hashTypedData({ domain, types: deviceCertificateTypes, primaryType: 'DeviceCertificate', message: certificate })
