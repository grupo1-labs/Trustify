import {
  DecisionRequest,
  EvidenceMetadata,
  PresenceStatement,
  SenderPosition,
  ZERO_HASH,
  decodeQr,
  deviceCertificateTypes,
  deviceMessage,
  poaDomain,
  recordFromJson,
  transferRecordTypes,
  type DeviceContext,
  type Location,
  type REASON_CLASSES,
  type SENDER_POSITIONS,
} from '@poa/protocol'
import { recoverAddress, recoverTypedDataAddress, type Address, type Hex } from 'viem'
import { parseSiweMessage } from 'viem/siwe'
import type { ApiClient, AuthSession, Context, Decision, Presence, Status } from './api-client.ts'
import type { AppConfig } from './config.ts'
import type { DeviceKey } from './device-key.ts'
import type { Expected, Review } from './review.ts'
import { newLocalSession, type EvidencePurpose, type LocalSession, type PendingSignature } from './session-state.ts'
import type { Signer } from './signer.ts'

// Use cases of the app. The screens call them; the tests call the same functions against the mock API.

// ─── Chain target and sign-in

export type ChainTarget = { chainId: number; contract: Address }

/** Reads GET /health and checks that the API, the app and MetaMask agree on chain and contract. */
export async function resolveChainTarget(api: ApiClient, config: AppConfig, nowMs: number): Promise<ChainTarget & { serverOffsetMs: number }> {
  const health = await api.health()
  if (health.chainId !== config.chainId) {
    throw new Error(`The API runs on chain ${health.chainId}, but the app is configured for chain ${config.chainId}.`)
  }
  if (config.contract !== null && health.contract !== config.contract) {
    throw new Error(`The API uses contract ${health.contract}, but the app is configured for ${config.contract}.`)
  }
  return { chainId: health.chainId, contract: health.contract, serverOffsetMs: health.serverTime - nowMs }
}

/** Problems in a Sign-In with Ethereum message. The app signs only a message for its account and chain. */
export function siweProblems(message: string, account: Address, chainId: number, nowMs: number): string[] {
  const fields = parseSiweMessage(message)
  const problems: string[] = []
  if (fields.address?.toLowerCase() !== account) problems.push('it names another account')
  if (fields.chainId !== chainId) problems.push(`it names chain ${fields.chainId ?? 'none'}`)
  if (!fields.nonce) problems.push('it has no nonce')
  if (fields.expirationTime !== undefined && fields.expirationTime.getTime() <= nowMs) problems.push('it has expired')
  return problems
}

export async function signIn(api: ApiClient, signer: Signer, target: ChainTarget, nowMs: () => number): Promise<AuthSession> {
  await signer.ensureChain(target.chainId)
  const challenge = await api.authChallenge({ address: signer.address })
  const problems = siweProblems(challenge.message, signer.address, target.chainId, nowMs())
  if (problems.length > 0) throw new Error(`The app refuses the sign-in message: ${problems.join('; ')}.`)
  const signature = (await signer.signMessage(challenge.message)).toLowerCase() as Hex
  const session = await api.authSession({ message: challenge.message, signature })
  if (session.address !== signer.address) throw new Error('The API signed in another account.')
  return session
}

// ─── Device enrolment

/** Signs the DeviceCertificate with the participant wallet and registers it. Returns the device id. */
export async function enrolDevice(api: ApiClient, signer: Signer, key: DeviceKey, target: ChainTarget, context: DeviceContext, nowMs: number): Promise<Hex> {
  const domain = poaDomain(target.chainId, target.contract)
  const message = {
    participant: signer.address,
    devicePublicKey: key.publicKey,
    platform: context.platform,
    // Software key in the core scope: no Key Attestation yet (H7), so the attestation hash is zero.
    attestationHash: ZERO_HASH,
    issuedAt: BigInt(Math.floor(nowMs / 1000)),
  }
  await signer.ensureChain(target.chainId)
  const signature = (await signer.signTypedData({ domain, types: deviceCertificateTypes, primaryType: 'DeviceCertificate', message })).toLowerCase() as Hex
  const recovered = await recoverTypedDataAddress({ domain, types: deviceCertificateTypes, primaryType: 'DeviceCertificate', message, signature })
  if (recovered.toLowerCase() !== signer.address) throw new Error('The wallet signed the device certificate with another account.')
  const { deviceId } = await api.registerDevice({ certificate: { ...message, issuedAt: Number(message.issuedAt), signature }, context })
  if (deviceId !== key.deviceId) throw new Error(`The API computed device id ${deviceId}, but this phone has ${key.deviceId}.`)
  return deviceId
}

// ─── Sessions

export async function openSession(
  api: ApiClient,
  request: { packageId: Hex; kind: 'HANDOVER' | 'INCIDENT_REPORT'; toJobId: Hex; deviceId: Hex },
  nowMs: number,
): Promise<LocalSession> {
  const opened = await api.openSession(request)
  return newLocalSession({
    sessionId: opened.sessionId,
    kind: request.kind,
    role: request.kind === 'INCIDENT_REPORT' ? 'REPORTER' : 'SENDER',
    packageId: request.packageId,
    toJobId: request.kind === 'INCIDENT_REPORT' ? ZERO_HASH : request.toJobId,
    challenge: opened.challenge,
    openedAt: nowMs,
    serverOffsetMs: opened.serverTime - nowMs,
  })
}

/** Signs a presence statement for a scanned nonce with the device key and sends it. */
export async function sendPresence(
  api: ApiClient,
  key: DeviceKey,
  input: { sessionId: string; scannerRole: 'SENDER' | 'RECEIVER'; nonce: Hex; location: Location | null; scannedAt: number },
): Promise<Presence> {
  const statement = PresenceStatement.parse({
    sessionId: input.sessionId,
    method: 'QR',
    scannerRole: input.scannerRole,
    nonce: input.nonce,
    scannedAt: input.scannedAt,
    location: input.location,
  })
  return api.postPresence(input.sessionId, {
    statement,
    deviceId: key.deviceId,
    deviceSignature: key.sign(deviceMessage.presence(statement)),
  })
}

/** Checks a QR code scanned during a session. Returns the nonce, or the reason to ignore the code. */
export function readSessionQr(text: string, sessionId: string, ownNonces: readonly Hex[]): { nonce: Hex } | { problem: string } {
  const decoded = decodeQr(text)
  if (decoded === null) return { problem: 'This is not a Trustify session code.' }
  if (decoded.sessionId !== sessionId) return { problem: 'This code belongs to another session.' }
  if (ownNonces.includes(decoded.nonce)) return { problem: 'This is the code of this phone. Scan the other phone.' }
  return { nonce: decoded.nonce }
}

/** Receiver: scans the sender's QR code, binds itself to the session and reads the session context. */
export async function joinByQr(
  api: ApiClient,
  key: DeviceKey,
  text: string,
  location: Location | null,
  nowMs: number,
): Promise<{ session: LocalSession; presence: Presence; context: Context }> {
  const decoded = decodeQr(text)
  if (decoded === null) throw new Error('This is not a Trustify session code.')
  const presence = await sendPresence(api, key, { sessionId: decoded.sessionId, scannerRole: 'RECEIVER', nonce: decoded.nonce, location, scannedAt: nowMs })
  const context = await api.getSessionContext(decoded.sessionId)
  if (context.role !== 'RECEIVER') throw new Error(`The API bound this phone as ${context.role}, not as receiver.`)
  const session = newLocalSession({
    sessionId: context.sessionId,
    kind: context.kind,
    role: 'RECEIVER',
    packageId: context.packageId,
    toJobId: context.toJobId,
    challenge: context.challenge.value,
    openedAt: nowMs,
    serverOffsetMs: 0,
  })
  return { session: { ...session, scannedPeer: true }, presence, context }
}

// ─── Evidence

export type CapturedPhoto = { uri: string; sha256: Hex; sizeBytes: number; capturedAt: number }

/** Builds the evidence metadata of a photo, signs it with the device key and uploads it. */
export async function uploadPhoto(
  api: ApiClient,
  key: DeviceKey,
  session: Pick<LocalSession, 'sessionId' | 'challenge'>,
  photo: CapturedPhoto,
  evidenceId: string,
  location: Location | null,
  mime = 'image/jpeg',
) {
  if (session.challenge === null) throw new Error('The session challenge is unknown: reload the session.')
  const metadata = EvidenceMetadata.parse({
    evidenceId,
    sessionId: session.sessionId,
    challenge: session.challenge,
    type: 'PHOTO',
    sha256: photo.sha256,
    sizeBytes: photo.sizeBytes,
    mime,
    capturedAt: photo.capturedAt,
    location,
  })
  const { receipt } = await api.uploadEvidence(
    session.sessionId,
    { metadata, deviceId: key.deviceId, deviceSignature: key.sign(deviceMessage.evidence(metadata)) },
    { uri: photo.uri, name: `${evidenceId}.${mime === 'image/png' ? 'png' : 'jpg'}`, type: mime },
  )
  if (receipt.sha256 !== metadata.sha256) throw new Error('The storage receipt names another file.')
  return { metadata, receipt }
}

// ─── Decision and sender position

export type ContentLine = { itemId: Hex; description: string; declaredQuantity: number }
export type ReasonClass = (typeof REASON_CLASSES)[number]

export type DecisionInput =
  | { decision: 'ACCEPT' }
  | {
      decision: 'ACCEPT_WITH_EXCEPTION' | 'REPORT_INCIDENT'
      counts: Record<string, number>
      reasonClass: ReasonClass
      description: string
      notTaken: Hex[]
      evidenceIds: string[]
      affectedSeq: number | null
    }
  | { decision: 'REJECT'; reasonClass: ReasonClass; description: string; evidenceIds: string[] }

/** True when every counted quantity equals the baseline. */
export const countsMatch = (contents: readonly ContentLine[], counts: Record<string, number>) =>
  contents.every((line) => counts[line.itemId] === line.declaredQuantity)

/** Builds the DecisionRequest. `received` lists every item for an exception or a report, and nothing otherwise. */
export function buildDecision(contents: readonly ContentLine[], input: DecisionInput): Decision {
  if (input.decision === 'ACCEPT') return DecisionRequest.parse({ decision: 'ACCEPT', received: [], exception: null, rejection: null })
  if (input.decision === 'REJECT') {
    return DecisionRequest.parse({
      decision: 'REJECT',
      received: [],
      exception: null,
      rejection: { reasonClass: input.reasonClass, description: input.description.trim(), evidenceIds: input.evidenceIds },
    })
  }
  const received = contents.map((line) => {
    const quantity = input.counts[line.itemId]
    if (quantity === undefined || !Number.isInteger(quantity) || quantity < 0 || quantity > line.declaredQuantity) {
      throw new Error(`Count for "${line.description}" must be a whole number from 0 to ${line.declaredQuantity}.`)
    }
    return { itemId: line.itemId, quantity }
  })
  if (input.description.trim() === '') throw new Error('Describe the problem.')
  return DecisionRequest.parse({
    decision: input.decision,
    received,
    exception: {
      reasonClass: input.reasonClass,
      description: input.description.trim(),
      notTaken: input.notTaken,
      evidenceIds: input.evidenceIds,
      affectedSeq: input.affectedSeq,
    },
    rejection: null,
  })
}

export const buildSenderPosition = (position: (typeof SENDER_POSITIONS)[number], statement: string, evidenceIds: string[]) =>
  SenderPosition.parse({ position, statement: statement.trim(), evidenceIds })

// ─── Review and signature

export function expectationsFor(session: LocalSession, account: Address, target: ChainTarget): Expected {
  return {
    sessionId: session.sessionId,
    packageId: session.packageId,
    role: session.role,
    account,
    chainId: target.chainId,
    contract: target.contract,
    toJobId: session.role === 'RECEIVER' ? null : session.toJobId,
    myEvidence: session.evidence.filter((e) => e.receipt !== null).map((e) => e.sha256),
    decision: session.decision ?? session.seenDecision,
    mySenderPosition: session.senderPosition,
  }
}

/**
 * Signs a reviewed record: EIP-712 with the participant wallet, then the digest with the device key.
 * Refuses when the review failed. Checks that the wallet signature recovers to this account.
 */
export async function signReviewedRecord(signer: Signer, key: DeviceKey, review: Review, viewedAt: number, nowMs: () => number): Promise<PendingSignature> {
  if (!review.ok || review.response === null) throw new Error('The review failed: this phone does not sign.')
  const { domain, record, digest } = review.response
  await signer.ensureChain(domain.chainId)
  const participantSignature = (
    await signer.signTypedData({ domain, types: transferRecordTypes, primaryType: 'TransferRecord', message: recordFromJson(record) })
  ).toLowerCase() as Hex
  const recovered = await recoverAddress({ hash: digest, signature: participantSignature })
  if (recovered.toLowerCase() !== signer.address) throw new Error('The wallet signature does not recover to this account: it signed other data.')
  return { digest, participantSignature, deviceSignature: key.sign(deviceMessage.approval(digest)), viewedAt, signedAt: nowMs() }
}

export function submitSignature(api: ApiClient, session: LocalSession, key: DeviceKey, pending: PendingSignature): Promise<Status> {
  return api.postSignatures(session.sessionId, {
    role: session.role,
    participantSignature: pending.participantSignature,
    deviceId: key.deviceId,
    deviceSignature: pending.deviceSignature,
    viewedAt: pending.viewedAt,
    signedAt: pending.signedAt,
  })
}

/** Evidence ids of this phone for one purpose, for exceptions, rejections and sender positions. */
export const evidenceIdsFor = (session: LocalSession, purposes: readonly EvidencePurpose[]) =>
  session.evidence.filter((e) => e.receipt !== null && purposes.includes(e.purpose)).map((e) => e.evidenceId)

/** RFC 9562 version 4 UUID from crypto.getRandomValues (Hermes has no crypto.randomUUID). */
export function uuidV4(): string {
  const b = crypto.getRandomValues(new Uint8Array(16))
  b[6] = (b[6] & 0x0f) | 0x40
  b[8] = (b[8] & 0x3f) | 0x80
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}
