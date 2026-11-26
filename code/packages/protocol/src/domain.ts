import { keccak256, stringToBytes, type Address, type Hex } from 'viem'

// Numeric enums (OrgKind, PackageState, JobKind, JobState, Outcome, Verdict) are generated
// from contracts/src/interfaces/IProofOfAid.sol into ./generated/contract.ts.

export const MANIFEST_SCHEMA = 'poa.custody-manifest/0'
export const TERMS_SCHEMA = 'poa.job-terms/0'
export const AUDIT_BUNDLE_SCHEMA = 'poa.audit-bundle/0'
export const QR_PREFIX = 'poa:1'

export const EIP712_NAME = 'ProofOfAid'
export const EIP712_VERSION = '1'
export const SEPOLIA_CHAIN_ID = 11155111
export const ANVIL_CHAIN_ID = 31337

export const CHALLENGE_TTL_MS = 600_000
export const NONCE_ROTATION_MS = 10_000
export const NONCE_TTL_MS = 15_000

export const ZERO_HASH: Hex = `0x${'0'.repeat(64)}`
export const ZERO_ADDRESS: Address = `0x${'0'.repeat(40)}`

const role = (name: string): Hex => keccak256(stringToBytes(name))

/** OpenZeppelin AccessControl role ids used by ProofOfAid. */
export const ROLES = {
  NGO: role('NGO_ROLE'),
  NOTARY: role('NOTARY_ROLE'),
  IDENTITY_ATTESTER: role('IDENTITY_ATTESTER_ROLE'),
  ARBITER: role('ARBITER_ROLE'),
} as const

// Off-chain vocabularies shared by the manifest and the API.
export const TRANSFER_KINDS = ['HANDOVER', 'FINAL_DELIVERY', 'INCIDENT_REPORT'] as const
export const PARTICIPANT_ROLES = ['SENDER', 'RECEIVER', 'REPORTER'] as const
export const REASON_CLASSES = ['MISSING', 'DAMAGED', 'TAMPERED', 'SUBSTITUTED', 'OTHER'] as const
export const SENDER_POSITIONS = ['ACKNOWLEDGED', 'CONTESTED'] as const
export const PRESENCE_METHODS = ['QR', 'NFC'] as const
export const PROXIMITY_LEVELS = ['PL0', 'PL1', 'PL2', 'PL3'] as const
export const LOCATION_STATUSES = ['CONSISTENT', 'UNAVAILABLE', 'INCONSISTENT'] as const
export const LOCATION_SOURCES = ['GPS', 'FUSED', 'NETWORK', 'UNKNOWN'] as const
export const EVIDENCE_TYPES = ['PHOTO'] as const
export const JOB_TERMS_KINDS = ['TRANSPORT', 'LOCAL_DISTRIBUTION', 'LAST_MILE', 'VERIFICATION'] as const
export const MILESTONES = [
  'SESSION_OPENED',
  'PROXIMITY_VERIFIED',
  'DECISION_RECORDED',
  'EVIDENCE_STORED',
  'MANIFEST_ISSUED',
] as const
export const SESSION_KINDS = ['HANDOVER', 'INCIDENT_REPORT'] as const
/** Order of a session in the API. FAILED and EXPIRED are terminal. */
export const SESSION_STATES = [
  'OPEN',
  'PRESENCE_OK',
  'DECIDED',
  'READY_TO_SIGN',
  'SIGNED',
  'SUBMITTED',
  'CONFIRMED',
  'FAILED',
  'EXPIRED',
] as const
export const DECISIONS = ['ACCEPT', 'ACCEPT_WITH_EXCEPTION', 'REJECT', 'REPORT_INCIDENT'] as const
export const API_ROLES = ['NGO', 'NOTARY', 'IDENTITY_ATTESTER', 'ARBITER', 'MEMBER', 'BENEFICIARY', 'AUDITOR'] as const

/** API error codes and their HTTP status. */
export const API_ERRORS = {
  VALIDATION_FAILED: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  INVALID_STATE: 409,
  EXPIRED: 410,
  PROXIMITY_INSUFFICIENT: 422,
  EVIDENCE_MISSING: 422,
  HASH_MISMATCH: 422,
  SIGNATURE_INVALID: 422,
  CHAIN_REVERTED: 502,
  /** The chain RPC refused or timed out (for example its rate limit). The same request can succeed seconds later. */
  CHAIN_UNAVAILABLE: 503,
} as const
export type ApiErrorCode = keyof typeof API_ERRORS
