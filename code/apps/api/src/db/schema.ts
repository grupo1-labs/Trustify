import { sql } from 'drizzle-orm'
import { bigint, bigserial, integer, jsonb, pgTable, primaryKey, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core'
import type {
  DECISIONS,
  DeviceCertificate,
  DeviceContext,
  EvidenceItem,
  Exception,
  FinalizationRecord,
  JobTerms,
  ManifestResponse,
  PresenceSignal,
  Rejection,
  SESSION_KINDS,
  SESSION_STATES,
  SenderPosition,
  StorageReceipt,
} from '@poa/protocol'

// Times are Unix milliseconds from the server clock, like every JSON time of the protocol.
const unixMs = (name: string) => bigint(name, { mode: 'number' })

/** Sign-In with Ethereum messages. Each one works once. */
export const authChallenges = pgTable('auth_challenges', {
  nonce: text('nonce').primaryKey(),
  address: text('address').notNull(),
  message: text('message').notNull(),
  expiresAt: unixMs('expires_at').notNull(),
  usedAt: unixMs('used_at'),
})

/** Bearer tokens. Only the SHA-256 of each token is stored. */
export const authTokens = pgTable('auth_tokens', {
  tokenHash: text('token_hash').primaryKey(),
  address: text('address').notNull(),
  expiresAt: unixMs('expires_at').notNull(),
})

/** Device certificates. A device key belongs to one participant account. deviceId = keccak256(public key). */
export const devices = pgTable('devices', {
  deviceId: text('device_id').primaryKey(),
  participant: text('participant').notNull(),
  certificate: jsonb('certificate').$type<DeviceCertificate>().notNull(),
  context: jsonb('context').$type<DeviceContext>().notNull(),
  registeredAt: unixMs('registered_at').notNull(),
})

export type Decision = {
  decision: (typeof DECISIONS)[number]
  received: Array<{ itemId: `0x${string}`; quantity: number }>
  exception: Exception | null
  rejection: Rejection | null
  decidedAt: number
}

/** Packages that the NGO registered through the seed. The beneficiary account gets the BENEFICIARY role. */
export const packages = pgTable('packages', {
  packageId: text('package_id').primaryKey(),
  beneficiary: text('beneficiary').notNull(),
})

/** Packages that their NGO withdrew: entered by mistake, or replaced by a corrected package. The chain keeps them. */
export const packageWithdrawals = pgTable('package_withdrawals', {
  packageId: text('package_id').primaryKey(),
  withdrawnBy: text('withdrawn_by').notNull(),
  withdrawnAt: unixMs('withdrawn_at').notNull(),
  replacedBy: text('replaced_by'),
})

/** Terms of each custody job. The contract keeps only termsHash = hashJson(terms). */
export const jobs = pgTable('jobs', {
  jobId: text('job_id').primaryKey(),
  packageId: text('package_id').notNull(),
  leg: integer('leg').notNull(),
  terms: jsonb('terms').$type<JobTerms>().notNull(),
})

/** Items of each package with their salts and the current baseline quantity. Restricted: never on-chain. */
export const packageItems = pgTable(
  'package_items',
  {
    packageId: text('package_id').notNull(),
    itemId: text('item_id').notNull(),
    position: integer('position').notNull(),
    description: text('description').notNull(),
    salt: text('salt').notNull(),
    quantity: integer('quantity').notNull(),
  },
  (table) => [primaryKey({ columns: [table.packageId, table.itemId] })],
)

/** Transfer and incident-report sessions. The challenge is single use: UNIQUE. */
export const sessions = pgTable(
  'sessions',
  {
    sessionId: uuid('session_id').primaryKey(),
    kind: text('kind').$type<(typeof SESSION_KINDS)[number]>().notNull(),
    state: text('state').$type<(typeof SESSION_STATES)[number]>().notNull(),
    packageId: text('package_id').notNull(),
    toJobId: text('to_job_id').notNull(),
    sender: text('sender').notNull(),
    senderDevice: text('sender_device').notNull(),
    receiver: text('receiver'),
    receiverDevice: text('receiver_device'),
    challenge: text('challenge').notNull().unique(),
    openedAt: unixMs('opened_at').notNull(),
    expiresAt: unixMs('expires_at').notNull(),
    decision: jsonb('decision').$type<Decision>(),
    senderPosition: jsonb('sender_position').$type<SenderPosition>(),
    // Composed once: manifest, manifestHash, record, domain and digest. Every participant signs this digest.
    manifest: jsonb('manifest').$type<ManifestResponse>(),
    txHash: text('tx_hash'),
    error: jsonb('error').$type<{ code: 'CHAIN_REVERTED'; message: string }>(),
    finalization: jsonb('finalization').$type<FinalizationRecord>(),
  },
  (table) => [
    // One live session per package: a second one could record a conflicting link.
    uniqueIndex('sessions_one_live_per_package')
      .on(table.packageId)
      .where(sql`state in ('OPEN', 'PRESENCE_OK', 'DECIDED', 'READY_TO_SIGN', 'SIGNED', 'SUBMITTED')`),
  ],
)

/** QR nonces of each participant. Single use: used_at. The signal is the accepted scan of the nonce. */
export const presenceNonces = pgTable('presence_nonces', {
  nonce: text('nonce').primaryKey(),
  sessionId: uuid('session_id')
    .notNull()
    .references(() => sessions.sessionId),
  role: text('role').$type<'SENDER' | 'RECEIVER'>().notNull(),
  issuedAt: unixMs('issued_at').notNull(),
  expiresAt: unixMs('expires_at').notNull(),
  usedAt: unixMs('used_at'),
  signal: jsonb('signal').$type<PresenceSignal>(),
})

/** Milestones, errors, interruptions and retries of each session. Append-only: a trigger blocks UPDATE and DELETE. */
export const sessionLog = pgTable('session_log', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  sessionId: uuid('session_id')
    .notNull()
    .references(() => sessions.sessionId),
  at: unixMs('at').notNull(),
  event: text('event').notNull(),
  detail: jsonb('detail'),
})

/** Evidence files of a session: the signed item, the storage receipt and the wrapped data key (base64). */
export const evidence = pgTable('evidence', {
  evidenceId: uuid('evidence_id').primaryKey(),
  sessionId: uuid('session_id')
    .notNull()
    .references(() => sessions.sessionId),
  // A file is evidence once: the same photo cannot serve another session.
  sha256: text('sha256').notNull().unique(),
  item: jsonb('item').$type<EvidenceItem>().notNull(),
  receipt: jsonb('receipt').$type<StorageReceipt>().notNull(),
  wrappedKey: text('wrapped_key').notNull(),
})

/** Participant and device signatures over the digest of a session. One per role. */
export const approvals = pgTable(
  'approvals',
  {
    sessionId: uuid('session_id')
      .notNull()
      .references(() => sessions.sessionId),
    role: text('role').$type<'SENDER' | 'RECEIVER' | 'REPORTER'>().notNull(),
    address: text('address').notNull(),
    participantSignature: text('participant_signature').notNull(),
    deviceId: text('device_id').notNull(),
    deviceSignature: text('device_signature').notNull(),
    viewedAt: unixMs('viewed_at').notNull(),
    signedAt: unixMs('signed_at').notNull(),
    receivedAt: unixMs('received_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.sessionId, table.role] })],
)

/** Who downloaded which evidence version, and when. Append-only: a trigger blocks UPDATE and DELETE. */
export const evidenceAccessLog = pgTable('evidence_access_log', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  sha256: text('sha256').notNull(),
  versionId: text('version_id').notNull(),
  address: text('address').notNull(),
  at: unixMs('at').notNull(),
})
