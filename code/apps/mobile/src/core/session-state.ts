import type { Location, OutcomeNames, SESSION_STATES, SenderPosition, StorageReceipt } from '@poa/protocol'
import type { Hex } from 'viem'
import type { Decision, Status } from './api-client.ts'
import type { Role } from './review.ts'

// What this phone keeps about each transfer session. The store persists it, so the flow survives the
// trip to MetaMask and back, and an app restart.

export type EvidencePurpose = 'HANDOVER' | 'EXCEPTION' | 'REJECTION' | 'POSITION' | 'INCIDENT'

export type LocalEvidence = {
  evidenceId: string
  uri: string
  sha256: Hex
  sizeBytes: number
  capturedAt: number
  purpose: EvidencePurpose
  /** Time to hash the original bytes on the phone, in milliseconds. */
  hashMs: number | null
  /** Reading at capture time. A retry sends the same place. */
  location?: Location | null
  receipt: StorageReceipt | null
  error: string | null
}

export type PendingSignature = {
  digest: Hex
  participantSignature: Hex
  deviceSignature: Hex
  viewedAt: number
  signedAt: number
}

export type LocalSession = {
  sessionId: string
  kind: 'HANDOVER' | 'INCIDENT_REPORT'
  role: Role
  packageId: Hex
  toJobId: Hex
  challenge: Hex | null
  openedAt: number
  /** serverTime − phone time, from the last server timestamp. */
  serverOffsetMs: number
  scannedPeer: boolean
  evidence: LocalEvidence[]
  /** Decision that this phone sent (receiver, reporter). */
  decision: Decision | null
  /** Decision that this phone showed to its user (sender). */
  seenDecision: Decision | null
  senderPosition: SenderPosition | null
  /** Set when the signature is created, before it is sent: a failed request is retried without a new MetaMask prompt. */
  pendingSignature: PendingSignature | null
  signatureSent: boolean
  txHash: Hex | null
  finalState: 'CONFIRMED' | 'FAILED' | 'EXPIRED' | null
  /** From the reviewed manifest, for the result screen. */
  outcome?: (typeof OutcomeNames)[number]
  completedJobId?: Hex
}

export function newLocalSession(
  fields: Pick<LocalSession, 'sessionId' | 'kind' | 'role' | 'packageId' | 'toJobId' | 'challenge' | 'openedAt' | 'serverOffsetMs'>,
): LocalSession {
  return {
    ...fields,
    scannedPeer: false,
    evidence: [],
    decision: null,
    seenDecision: null,
    senderPosition: null,
    pendingSignature: null,
    signatureSent: false,
    txHash: null,
    finalState: null,
  }
}

export type Stage = 'presence' | 'decide' | 'wait-decision' | 'position' | 'wait-position' | 'preparing' | 'review' | 'wait-signatures' | 'done' | 'failed'

type SessionState = (typeof SESSION_STATES)[number]

/** Step of the session for this phone, from the server state and the role. */
export function sessionStage(session: LocalSession, status: Pick<Status, 'state' | 'decision' | 'signedBy'>): Stage {
  const state: SessionState = status.state
  if (state === 'FAILED' || state === 'EXPIRED') return 'failed'
  if (state === 'CONFIRMED') return 'done'
  if (state === 'SIGNED' || state === 'SUBMITTED') return 'wait-signatures'
  if (state === 'READY_TO_SIGN') {
    // A rejection needs only the receiver and the notary: custody stays with the sender.
    if (session.role === 'SENDER' && status.decision === 'REJECT') return 'wait-signatures'
    return status.signedBy.includes(session.role) ? 'wait-signatures' : 'review'
  }
  if (state === 'DECIDED') {
    if (status.decision === 'ACCEPT_WITH_EXCEPTION' && session.senderPosition === null) {
      return session.role === 'SENDER' ? 'position' : 'wait-position'
    }
    return 'preparing'
  }
  // OPEN or PRESENCE_OK
  if (session.role === 'REPORTER') return 'decide'
  if (state === 'OPEN') return 'presence'
  return session.role === 'RECEIVER' ? 'decide' : 'wait-decision'
}

export const STAGE_TITLES: Record<Stage, string> = {
  presence: 'Scan each other',
  decide: 'Photos and count',
  'wait-decision': 'Photos, then wait for the count',
  position: 'Answer the exception',
  'wait-position': 'Wait for the sender',
  preparing: 'Manifest in preparation',
  review: 'Review and sign',
  'wait-signatures': 'Wait for the chain',
  done: 'Recorded on-chain',
  failed: 'Session failed',
}
