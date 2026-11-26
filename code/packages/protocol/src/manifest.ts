import type { Address as EvmAddress, Hex } from 'viem'
import { z } from 'zod'
import {
  EVIDENCE_TYPES,
  LOCATION_SOURCES,
  LOCATION_STATUSES,
  MANIFEST_SCHEMA,
  MILESTONES,
  PARTICIPANT_ROLES,
  PRESENCE_METHODS,
  PROXIMITY_LEVELS,
  REASON_CLASSES,
  SENDER_POSITIONS,
  TRANSFER_KINDS,
} from './domain.ts'
import { OutcomeNames } from './generated/contract.ts'

// Hashed data must have exactly one spelling: hex is lowercase and numbers are integers.

const hex = (pattern: RegExp, message: string) => z.string().regex(pattern, message).transform((value) => value as Hex)

export const Hex32 = hex(/^0x[0-9a-f]{64}$/, 'expected lowercase 0x-prefixed 32-byte hex')
export const HexBytes = hex(/^0x(?:[0-9a-f]{2})*$/, 'expected lowercase 0x-prefixed hex bytes')
/** secp256k1 signature from MetaMask or the notary: 65 bytes (r, s, v). */
export const EcdsaSignature = hex(/^0x[0-9a-f]{130}$/, 'expected a 65-byte ECDSA signature')
/** Device signature: ECDSA P-256 over SHA-256 of the message, compact r||s (64 bytes). */
export const P256Signature = hex(/^0x[0-9a-f]{128}$/, 'expected a 64-byte P-256 signature (r||s)')
/** Uncompressed P-256 public key: 0x04 || x || y. */
export const P256PublicKey = hex(/^0x04[0-9a-f]{128}$/, 'expected an uncompressed P-256 public key')
export const Address = z
  .string()
  .regex(/^0x[0-9a-f]{40}$/, 'expected a lowercase address')
  .transform((value) => value as EvmAddress)
export const Uint = z.int().min(0)
export const UnixMs = z.int().min(0)
export const UnixSec = z.int().min(0)
/** Wei amounts exceed safe integers, so they travel as decimal strings. */
export const Wei = z.string().regex(/^(?:0|[1-9][0-9]*)$/, 'expected a decimal wei amount')

/** Coordinates in 1e-7 degrees: no floating-point numbers in hashed data. */
export const Location = z.strictObject({
  latE7: z.int().min(-900_000_000).max(900_000_000),
  lonE7: z.int().min(-1_800_000_000).max(1_800_000_000),
  accuracyM: Uint,
  source: z.enum(LOCATION_SOURCES),
  observedAt: UnixMs,
  mocked: z.boolean(),
})

export const DeviceContext = z.strictObject({
  platform: z.enum(['android', 'ios']),
  osVersion: z.string().max(64),
  appVersion: z.string().max(64),
  model: z.string().max(128),
  connectivity: z.enum(['WIFI', 'CELLULAR', 'NONE', 'UNKNOWN']),
})

/** EIP-712 DeviceCertificate plus the participant's MetaMask signature over it. */
export const DeviceCertificate = z.strictObject({
  participant: Address,
  devicePublicKey: P256PublicKey,
  platform: z.string().max(32),
  attestationHash: Hex32,
  issuedAt: UnixSec,
  signature: EcdsaSignature,
})

/** What the device signs for each evidence file (deviceMessage.evidence). */
export const EvidenceMetadata = z.strictObject({
  evidenceId: z.uuid(),
  sessionId: z.uuid(),
  challenge: Hex32,
  type: z.enum(EVIDENCE_TYPES),
  sha256: Hex32,
  sizeBytes: Uint,
  mime: z.string().max(64),
  capturedAt: UnixMs,
  location: Location.nullable(),
})

export const EvidenceItem = z.strictObject({
  metadata: EvidenceMetadata,
  deviceId: Hex32,
  deviceSignature: P256Signature,
  receivedAt: UnixMs,
})

export const StorageReceipt = z.strictObject({
  sha256: Hex32,
  objectKey: z.string().max(256),
  versionId: z.string().max(256),
  storedAt: UnixMs,
  retainUntil: UnixMs,
  ciphertextSha256: Hex32,
})

export const ContentItem = z.strictObject({
  itemId: Hex32,
  description: z.string().max(200),
  salt: Hex32,
  declaredQuantity: Uint,
  receivedQuantity: Uint,
})

/** What the scanning device signs for a presence nonce (deviceMessage.presence). */
export const PresenceStatement = z.strictObject({
  sessionId: z.uuid(),
  method: z.enum(PRESENCE_METHODS),
  scannerRole: z.enum(PARTICIPANT_ROLES),
  nonce: Hex32,
  scannedAt: UnixMs,
  location: Location.nullable(),
})

export const PresenceSignal = z.strictObject({
  statement: PresenceStatement,
  nonceIssuedAt: UnixMs,
  receivedAt: UnixMs,
  deviceId: Hex32,
  deviceSignature: P256Signature,
})

export const Proximity = z.strictObject({
  level: z.enum(PROXIMITY_LEVELS),
  signals: z.array(PresenceSignal),
  locationStatus: z.enum(LOCATION_STATUSES),
  distanceM: Uint.nullable(),
  thresholds: z.strictObject({ maxAccuracyM: Uint, maxDistanceM: Uint }),
})

export const Participant = z.strictObject({
  role: z.enum(PARTICIPANT_ROLES),
  address: Address,
  orgId: Hex32,
  certificate: DeviceCertificate,
  context: DeviceContext,
})

export const Rejection = z.strictObject({
  reasonClass: z.enum(REASON_CLASSES),
  description: z.string().max(1000),
  evidenceIds: z.array(z.uuid()),
})

export const Exception = z.strictObject({
  reasonClass: z.enum(REASON_CLASSES),
  description: z.string().max(1000),
  notTaken: z.array(Hex32),
  evidenceIds: z.array(z.uuid()),
  affectedSeq: Uint.nullable(),
})

export const SenderPosition = z.strictObject({
  position: z.enum(SENDER_POSITIONS),
  statement: z.string().max(1000),
  evidenceIds: z.array(z.uuid()),
})

/**
 * Custody manifest v0. manifestHash = hashJson(manifest) = TransferRecord.manifestHash.
 *
 * Invariants (the API checks them before issuing; an auditor checks them again):
 * - package.contentsRootBefore = contentsRoot(contents, declaredQuantity) = on-chain contents root.
 * - package.contentsRootAfter = contentsRoot(contents, receivedQuantity) = TransferRecord.contentsRoot.
 *   It equals contentsRootBefore unless the outcome is ACCEPTED_WITH_EXCEPTION or INCIDENT_REPORTED.
 * - evidence.root = evidenceRoot([metadata.sha256, hashJson(metadata)] for each item).
 * - Each evidence item has a storage receipt with the same sha256, and carries this session and challenge.
 * - rejection is set only for REJECTED; exception only for ACCEPTED_WITH_EXCEPTION and INCIDENT_REPORTED;
 *   senderPosition only for ACCEPTED_WITH_EXCEPTION.
 * - Every device signature verifies against the certificate of its participant.
 */
export const CustodyManifest = z.strictObject({
  schema: z.literal(MANIFEST_SCHEMA),
  chainId: Uint,
  contract: Address,
  package: z.strictObject({ packageId: Hex32, contentsRootBefore: Hex32, contentsRootAfter: Hex32 }),
  transfer: z.strictObject({
    sessionId: z.uuid(),
    seq: Uint,
    prevHead: Hex32,
    from: Address,
    to: Address,
    outcome: z.enum(OutcomeNames),
    kind: z.enum(TRANSFER_KINDS),
  }),
  job: z.strictObject({ completedJobId: Hex32, startedJobId: Hex32 }),
  contents: z.array(ContentItem),
  rejection: Rejection.nullable(),
  exception: Exception.nullable(),
  senderPosition: SenderPosition.nullable(),
  challenge: z.strictObject({ value: Hex32, issuedAt: UnixMs, expiresAt: UnixMs }),
  participants: z.array(Participant).min(1),
  evidence: z.strictObject({ root: Hex32, items: z.array(EvidenceItem) }),
  storage: z.strictObject({ receipts: z.array(StorageReceipt) }),
  proximity: Proximity,
  clock: z.strictObject({
    milestones: z.array(z.strictObject({ name: z.enum(MILESTONES), serverTime: UnixMs })),
    devices: z.array(z.strictObject({ role: z.enum(PARTICIPANT_ROLES), declaredTime: UnixMs, serverTime: UnixMs })),
  }),
  session: z.strictObject({ errors: Uint, interruptions: Uint, retries: Uint }),
})

export type Location = z.infer<typeof Location>
export type DeviceContext = z.infer<typeof DeviceContext>
export type DeviceCertificate = z.infer<typeof DeviceCertificate>
export type EvidenceMetadata = z.infer<typeof EvidenceMetadata>
export type EvidenceItem = z.infer<typeof EvidenceItem>
export type StorageReceipt = z.infer<typeof StorageReceipt>
export type ContentItem = z.infer<typeof ContentItem>
export type PresenceStatement = z.infer<typeof PresenceStatement>
export type PresenceSignal = z.infer<typeof PresenceSignal>
export type Participant = z.infer<typeof Participant>
export type Rejection = z.infer<typeof Rejection>
export type Exception = z.infer<typeof Exception>
export type SenderPosition = z.infer<typeof SenderPosition>
export type CustodyManifest = z.infer<typeof CustodyManifest>
