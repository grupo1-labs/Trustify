import type { Address as EvmAddress, Hex } from 'viem'
import { z } from 'zod'
import {
  API_ERRORS,
  API_ROLES,
  AUDIT_BUNDLE_SCHEMA,
  DECISIONS,
  EIP712_NAME,
  EIP712_VERSION,
  JOB_TERMS_KINDS,
  LOCATION_STATUSES,
  PARTICIPANT_ROLES,
  PROXIMITY_LEVELS,
  QR_PREFIX,
  REASON_CLASSES,
  SESSION_KINDS,
  SESSION_STATES,
  TERMS_SCHEMA,
  type ApiErrorCode,
} from './domain.ts'
import { JobKindNames, JobStateNames, OutcomeNames, PackageStateNames } from './generated/contract.ts'
import {
  Address,
  CustodyManifest,
  DeviceCertificate,
  DeviceContext,
  EcdsaSignature,
  EvidenceMetadata,
  Exception,
  Hex32,
  P256Signature,
  PresenceStatement,
  Rejection,
  SenderPosition,
  StorageReceipt,
  Uint,
  UnixMs,
  UnixSec,
  Wei,
} from './manifest.ts'

// HTTP contract between the mobile app and the API.
// JSON bodies. Authentication: `Authorization: Bearer <token>` from POST /auth/session.
// Errors: status from API_ERRORS and a body that matches ApiError.
// Times: Unix milliseconds. Fields ending in `Sec` mirror on-chain uint64 seconds.

/** Wallets return checksummed addresses. Requests accept any case; the API lowercases. */
export const AddressInput = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/, 'expected an address')
  .transform((value) => value.toLowerCase() as EvmAddress)

const errorCodes = Object.keys(API_ERRORS) as [ApiErrorCode, ...ApiErrorCode[]]
export const ApiErrorBody = z.strictObject({ code: z.enum(errorCodes), message: z.string() })
export const ApiError = z.strictObject({ error: ApiErrorBody })

export const Domain = z.strictObject({
  name: z.literal(EIP712_NAME),
  version: z.literal(EIP712_VERSION),
  chainId: Uint,
  verifyingContract: Address,
})

/** TransferRecord as JSON: uint64 fields are numbers. Convert with recordFromJson before hashing. */
export const TransferRecordBody = z.strictObject({
  packageId: Hex32,
  seq: Uint,
  prevHead: Hex32,
  from: Address,
  to: Address,
  jobId: Hex32,
  outcome: z.int().min(1).max(4),
  contentsRoot: Hex32,
  manifestHash: Hex32,
  evidenceRoot: Hex32,
  challenge: Hex32,
  deadline: UnixSec,
})

/** Terms of a job. On-chain termsHash = hashJson(terms). Place labels only, no personal data. */
export const JobTerms = z.strictObject({
  schema: z.literal(TERMS_SCHEMA),
  kind: z.enum(JOB_TERMS_KINDS),
  origin: z.string().max(200),
  destination: z.string().max(200),
  instructions: z.string().max(2000),
})

// ─── Health and authentication

export const HealthResponse = z.strictObject({
  ok: z.literal(true),
  chainId: Uint,
  contract: Address,
  serverTime: UnixMs,
})

export const AuthChallengeRequest = z.strictObject({ address: AddressInput })
/** `message` is an EIP-4361 (Sign-In with Ethereum) message. The app signs it with personal_sign. */
export const AuthChallengeResponse = z.strictObject({ message: z.string(), expiresAt: UnixMs })
export const AuthSessionRequest = z.strictObject({ message: z.string(), signature: EcdsaSignature })
export const AuthSessionResponse = z.strictObject({
  token: z.string(),
  expiresAt: UnixMs,
  address: Address,
  orgId: Hex32.nullable(),
  roles: z.array(z.enum(API_ROLES)),
})

// ─── Devices

/** certificate.participant must be the authenticated account. deviceId = keccak256(devicePublicKey). */
export const RegisterDeviceRequest = z.strictObject({ certificate: DeviceCertificate, context: DeviceContext })
export const RegisterDeviceResponse = z.strictObject({ deviceId: Hex32 })

// ─── Jobs (read model of the contract)

export const ListJobsQuery = z.strictObject({
  state: z.enum(JobStateNames).optional(),
  packageId: Hex32.optional(),
  mine: z.enum(['true', 'false']).optional(),
})

export const JobSummary = z.strictObject({
  jobId: Hex32,
  packageId: Hex32,
  kind: z.enum(JobKindNames),
  state: z.enum(JobStateNames),
  leg: Uint,
  terms: JobTerms,
  termsHash: Hex32,
  budgetWei: Wei,
  requiredStakeWei: Wei,
  /** Best bid while OPEN; winning bid or fixed reward afterwards; null without bids. */
  rewardWei: Wei.nullable(),
  taker: Address.nullable(),
  takerOrgId: Hex32.nullable(),
  biddingEndsSec: UnixSec.nullable(),
  deadlineSec: UnixSec,
  frozenWei: Wei,
})
export const ListJobsResponse = z.strictObject({ jobs: z.array(JobSummary) })

// ─── Packages

/**
 * The NGO's off-chain part of a package, after registerPackage on-chain. The API stores it only when
 * contentsRoot(items) and the beneficiary match the chain, and before the first link.
 */
export const RegisterPackageRequest = z.strictObject({
  packageId: Hex32,
  beneficiary: AddressInput,
  items: z
    .array(z.strictObject({ itemId: Hex32, description: z.string().min(1).max(200), salt: Hex32, quantity: z.int().min(1) }))
    .min(1)
    .max(50),
})
export const RegisterPackageResponse = z.strictObject({ packageId: Hex32, items: Uint })

/**
 * The NGO withdraws a package entered by mistake. The chain cannot delete a package, so the API records it, and
 * only while the chain agrees: the caller holds the package, it never moved, and no leg holds a job.
 * `replacedBy`: the corrected package, registered on-chain by the same NGO.
 */
export const WithdrawPackageRequest = z.strictObject({ replacedBy: Hex32.nullable().default(null) })
export const PackageWithdrawal = z.strictObject({ packageId: Hex32, withdrawnBy: Address, withdrawnAt: UnixMs, replacedBy: Hex32.nullable() })
/** The API's copy of the beneficiary, read again from the chain after the NGO's changeBeneficiary. */
export const SyncBeneficiaryResponse = z.strictObject({ packageId: Hex32, beneficiary: Address })
/** Public: a withdrawal is a statement of the NGO about its own package. */
export const ListWithdrawalsResponse = z.strictObject({ packages: z.array(PackageWithdrawal) })

/** The terms of a custody job, after createJob on-chain. Stored only when hashJson(terms) equals termsHash. */
export const RegisterJobRequest = z.strictObject({ jobId: Hex32, terms: JobTerms })
export const RegisterJobResponse = z.strictObject({ jobId: Hex32, packageId: Hex32, leg: Uint })

export const LinkSummary = z.strictObject({
  seq: Uint,
  outcome: z.enum(OutcomeNames),
  from: Address,
  to: Address,
  jobId: Hex32,
  head: Hex32,
  contentsRoot: Hex32,
  manifestHash: Hex32,
  evidenceRoot: Hex32,
  proximityLevel: z.enum(PROXIMITY_LEVELS),
  exception: z
    .strictObject({ reasonClass: z.enum(REASON_CLASSES), declared: Uint, received: Uint })
    .nullable(),
  txHash: Hex32,
  blockTimeSec: UnixSec,
})

export const PackageTimeline = z.strictObject({
  packageId: Hex32,
  state: z.enum(PackageStateNames),
  custodian: Address,
  seq: Uint,
  head: Hex32,
  contentsRoot: Hex32,
  activeJobId: Hex32,
  links: z.array(LinkSummary),
})

// ─── Transfer and incident-report sessions

/** Opened by the current custodian. toJobId: job the receiver starts; zero for the beneficiary or a report. */
export const OpenSessionRequest = z.strictObject({
  packageId: Hex32,
  kind: z.enum(SESSION_KINDS),
  toJobId: Hex32,
  deviceId: Hex32,
})
export const OpenSessionResponse = z.strictObject({
  sessionId: z.uuid(),
  challenge: Hex32,
  expiresAt: UnixMs,
  serverTime: UnixMs,
})

/** Current nonce for this caller's QR code. It rotates every 10 s and expires after 15 s. */
export const NonceResponse = z.strictObject({ nonce: Hex32, issuedAt: UnixMs, expiresAt: UnixMs })

/** The first presence call of the receiver binds the receiver to the session. */
export const PresenceRequest = z.strictObject({
  statement: PresenceStatement,
  deviceId: Hex32,
  deviceSignature: P256Signature,
})
export const PresenceResponse = z.strictObject({
  accepted: z.boolean(),
  level: z.enum(PROXIMITY_LEVELS),
  locationStatus: z.enum(LOCATION_STATUSES),
})

/**
 * multipart/form-data: part `file` holds the original bytes; parts `metadata` (JSON of EvidenceMetadata),
 * `deviceId` and `deviceSignature` (over deviceMessage.evidence(metadata)) are text.
 */
export const EvidenceUploadFields = z.strictObject({
  metadata: EvidenceMetadata,
  deviceId: Hex32,
  deviceSignature: P256Signature,
})
export const EvidenceUploadResponse = z.strictObject({ receipt: StorageReceipt })

/**
 * Receiver: ACCEPT, ACCEPT_WITH_EXCEPTION or REJECT. Reporter: REPORT_INCIDENT.
 * `received` lists every item for ACCEPT_WITH_EXCEPTION and REPORT_INCIDENT; it is empty otherwise.
 */
export const DecisionRequest = z.strictObject({
  decision: z.enum(DECISIONS),
  received: z.array(z.strictObject({ itemId: Hex32, quantity: Uint })),
  exception: Exception.nullable(),
  rejection: Rejection.nullable(),
})
export const DecisionResponse = z.strictObject({ state: z.enum(SESSION_STATES), contentsRootAfter: Hex32 })

/** Sender only, after ACCEPT_WITH_EXCEPTION. */
export const SenderPositionRequest = SenderPosition

/** Available from READY_TO_SIGN. The app recomputes manifestHash and digest before it asks MetaMask. */
export const ManifestResponse = z.strictObject({
  manifest: CustodyManifest,
  manifestHash: Hex32,
  record: TransferRecordBody,
  domain: Domain,
  digest: Hex32,
})

/** participantSignature: EIP-712 over the record (MetaMask). deviceSignature: deviceMessage.approval(digest). */
export const SignaturesRequest = z.strictObject({
  role: z.enum(PARTICIPANT_ROLES),
  participantSignature: EcdsaSignature,
  deviceId: Hex32,
  deviceSignature: P256Signature,
  viewedAt: UnixMs,
  signedAt: UnixMs,
})

/**
 * What a participant needs to take part in a session, from its first presence call onwards.
 * The receiver learns the challenge (to sign evidence metadata) and the baseline (to count the items).
 * The sender reads the receiver's decision and exception before it answers them.
 * Contents are restricted data: only the participants of the session can read them.
 */
export const SessionContext = z.strictObject({
  sessionId: z.uuid(),
  kind: z.enum(SESSION_KINDS),
  packageId: Hex32,
  /** Role of the caller in this session. */
  role: z.enum(PARTICIPANT_ROLES),
  /** Current custodian: sender or reporter. */
  from: Address,
  /** Receiver. Null until its first presence call binds it; equal to `from` in an incident report. */
  to: Address.nullable(),
  toJobId: Hex32,
  challenge: z.strictObject({ value: Hex32, issuedAt: UnixMs, expiresAt: UnixMs }),
  /** Baseline: the items that the custodian answers for now. */
  contents: z.array(z.strictObject({ itemId: Hex32, description: z.string().max(200), declaredQuantity: Uint })),
  /** The receiver's decision or the incident report, once recorded. */
  decision: DecisionRequest.nullable(),
  senderPosition: SenderPosition.nullable(),
})

export const SessionStatus = z.strictObject({
  sessionId: z.uuid(),
  kind: z.enum(SESSION_KINDS),
  state: z.enum(SESSION_STATES),
  packageId: Hex32,
  proximity: z
    .strictObject({ level: z.enum(PROXIMITY_LEVELS), locationStatus: z.enum(LOCATION_STATUSES) })
    .nullable(),
  evidenceCount: Uint,
  decision: z.enum(DECISIONS).nullable(),
  signedBy: z.array(z.enum(PARTICIPANT_ROLES)),
  txHash: Hex32.nullable(),
  error: ApiErrorBody.nullable(),
})

// ─── Audit bundle (API → auditors)

export const FinalizationRecord = z.strictObject({
  sessionId: z.uuid(),
  digest: Hex32,
  approvals: z.array(
    z.strictObject({
      role: z.enum(PARTICIPANT_ROLES),
      address: Address,
      participantSignature: EcdsaSignature,
      deviceId: Hex32,
      deviceSignature: P256Signature,
      viewedAt: UnixMs,
      signedAt: UnixMs,
      receivedAt: UnixMs,
    }),
  ),
  notarySignature: EcdsaSignature,
  txHash: Hex32,
  blockNumber: Uint,
  blockTimeSec: UnixSec,
})

/** Evidence files are not inside the bundle: an auditor downloads them with GET /evidence/:sha256. */
export const AuditBundle = z.strictObject({
  schema: z.literal(AUDIT_BUNDLE_SCHEMA),
  chainId: Uint,
  contract: Address,
  packageId: Hex32,
  links: z.array(
    z.strictObject({ record: TransferRecordBody, manifest: CustodyManifest, finalization: FinalizationRecord }),
  ),
})

// ─── QR code shown by each phone during a session (app ↔ app)

const QR_PATTERN = /^poa:1:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):(0x[0-9a-f]{64})$/

/** poa:1:<sessionId>:<nonce>. It carries no personal data. */
export const encodeQr = (sessionId: string, nonce: Hex): string => `${QR_PREFIX}:${sessionId}:${nonce}`

export function decodeQr(text: string): { sessionId: string; nonce: Hex } | null {
  const match = QR_PATTERN.exec(text)
  return match ? { sessionId: match[1], nonce: match[2] as Hex } : null
}

// ─── Route table: the API implements it, the app calls it.

export const routes = {
  health: { method: 'GET', path: '/health', auth: false, response: HealthResponse },
  authChallenge: { method: 'POST', path: '/auth/challenge', auth: false, body: AuthChallengeRequest, response: AuthChallengeResponse },
  authSession: { method: 'POST', path: '/auth/session', auth: false, body: AuthSessionRequest, response: AuthSessionResponse },
  registerDevice: { method: 'POST', path: '/devices', auth: true, body: RegisterDeviceRequest, response: RegisterDeviceResponse },
  listJobs: { method: 'GET', path: '/jobs', auth: true, query: ListJobsQuery, response: ListJobsResponse },
  registerPackage: { method: 'POST', path: '/packages', auth: true, body: RegisterPackageRequest, response: RegisterPackageResponse },
  registerJob: { method: 'POST', path: '/jobs', auth: true, body: RegisterJobRequest, response: RegisterJobResponse },
  listWithdrawals: { method: 'GET', path: '/packages/withdrawn', auth: false, response: ListWithdrawalsResponse },
  withdrawPackage: { method: 'POST', path: '/packages/:packageId/withdraw', auth: true, body: WithdrawPackageRequest, response: PackageWithdrawal },
  syncBeneficiary: { method: 'POST', path: '/packages/:packageId/beneficiary', auth: true, response: SyncBeneficiaryResponse },
  getPackage: { method: 'GET', path: '/packages/:packageId', auth: true, response: PackageTimeline },
  getAuditBundle: { method: 'GET', path: '/packages/:packageId/audit-bundle', auth: true, response: AuditBundle },
  openSession: { method: 'POST', path: '/sessions', auth: true, body: OpenSessionRequest, response: OpenSessionResponse },
  getSession: { method: 'GET', path: '/sessions/:sessionId', auth: true, response: SessionStatus },
  getSessionContext: { method: 'GET', path: '/sessions/:sessionId/context', auth: true, response: SessionContext },
  getNonce: { method: 'GET', path: '/sessions/:sessionId/nonce', auth: true, response: NonceResponse },
  postPresence: { method: 'POST', path: '/sessions/:sessionId/presence', auth: true, body: PresenceRequest, response: PresenceResponse },
  uploadEvidence: { method: 'POST', path: '/sessions/:sessionId/evidence', auth: true, multipart: EvidenceUploadFields, response: EvidenceUploadResponse },
  postDecision: { method: 'POST', path: '/sessions/:sessionId/decision', auth: true, body: DecisionRequest, response: DecisionResponse },
  postSenderPosition: { method: 'POST', path: '/sessions/:sessionId/sender-position', auth: true, body: SenderPositionRequest, response: SessionStatus },
  getManifest: { method: 'GET', path: '/sessions/:sessionId/manifest', auth: true, response: ManifestResponse },
  postSignatures: { method: 'POST', path: '/sessions/:sessionId/signatures', auth: true, body: SignaturesRequest, response: SessionStatus },
  getEvidence: { method: 'GET', path: '/evidence/:sha256', auth: true, response: 'binary' },
} as const

export type JobTerms = z.infer<typeof JobTerms>
export type ManifestResponse = z.infer<typeof ManifestResponse>
export type SessionStatus = z.infer<typeof SessionStatus>
export type SessionContext = z.infer<typeof SessionContext>
export type AuditBundle = z.infer<typeof AuditBundle>
export type FinalizationRecord = z.infer<typeof FinalizationRecord>
export type JobSummary = z.infer<typeof JobSummary>
export type PackageWithdrawal = z.infer<typeof PackageWithdrawal>
