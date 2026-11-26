import {
  API_ERRORS,
  AuthChallengeRequest,
  AuthSessionRequest,
  CHALLENGE_TTL_MS,
  CustodyManifest,
  DecisionRequest,
  EvidenceMetadata,
  EvidenceUploadFields,
  ListJobsQuery,
  MANIFEST_SCHEMA,
  ManifestResponse,
  NONCE_ROTATION_MS,
  NONCE_TTL_MS,
  OpenSessionRequest,
  Outcome,
  PresenceRequest,
  RegisterDeviceRequest,
  SenderPosition,
  SignaturesRequest,
  ZERO_HASH,
  deviceCertificateTypes,
  deviceIdOf,
  deviceMessage,
  encodeQr,
  evidenceRoot,
  fileHash,
  hashJson,
  poaDomain,
  randomBytes32,
  recordToJson,
  signAsDevice,
  transferRecordDigest,
  verifyDeviceSignature,
  type ApiErrorCode,
  type DeviceCertificate,
  type DeviceContext,
  type EvidenceItem,
  type Location,
  type PresenceSignal,
  type StorageReceipt,
  type TransferRecord,
} from '@poa/protocol'
import { concat, getAddress, recoverAddress, recoverMessageAddress, recoverTypedDataAddress, stringToBytes, type Address, type Hex } from 'viem'
import { createSiweMessage, generateSiweNonce, parseSiweMessage } from 'viem/siwe'
import type { z } from 'zod'
import { DEVICE_NOT_CERTIFIED, type Context, type Decision, type Status, type TransportRequest, type TransportResponse } from '../api-client.ts'
import type { BidHistory } from '../auction-outcome.ts'
import { uuidV4 } from '../flows.ts'
import { distanceM } from '../location.ts'
import { fixtureAccounts, seedWorld, rootOf, type Fixtures, type MockJob, type MockPackage, type Party, type Persona, type World } from './world.ts'

// SIMULATED API, notary, relayer and contract for the mock mode (EXPO_PUBLIC_MOCK_API=1).
// It follows the HTTP contract of @poa/protocol and checks what the real API checks: device and
// wallet signatures, nonce freshness, file hashes and states. The counterpart of each session is
// simulated with public test keys. Nothing here touches a real chain.

export type MockSettings = {
  persona: Persona
  counterpartDecision: 'ACCEPT' | 'ACCEPT_WITH_EXCEPTION'
  counterpartPosition: 'ACKNOWLEDGED' | 'CONTESTED'
  /** Changes one manifest field after hashing: the app must refuse to sign. */
  tamperManifest: boolean
}

export const DEFAULT_MOCK_SETTINGS: MockSettings = {
  persona: 'carrier',
  counterpartDecision: 'ACCEPT_WITH_EXCEPTION',
  counterpartPosition: 'CONTESTED',
  tamperManifest: false,
}

export type MockOptions = {
  fixtures: Fixtures
  now: () => number
  /** Reads the bytes of an uploaded file, to check its hash as the API does. */
  readFile: (uri: string) => Promise<Uint8Array>
  settings: () => MockSettings
  peerDelayMs?: number
  blockMs?: number
  /**
   * Shared world for several phones (scripts/mock-server.ts): seeded once, and only the test-key accounts
   * sign in. Otherwise each sign-in seeds a new world for one phone, as the in-app mock does.
   */
  sharedWorld?: boolean
}

type Role = 'SENDER' | 'RECEIVER' | 'REPORTER'
type ScanRole = 'SENDER' | 'RECEIVER'
type SessionState = Status['state']
type Nonce = { value: Hex; issuedAt: number; used: boolean }

type MockSession = {
  sessionId: string
  kind: 'HANDOVER' | 'INCIDENT_REPORT'
  transferKind: 'HANDOVER' | 'FINAL_DELIVERY' | 'INCIDENT_REPORT'
  packageId: Hex
  toJobId: Hex
  completedJobId: Hex
  challenge: { value: Hex; issuedAt: number; expiresAt: number }
  state: SessionState
  parties: Partial<Record<Role, Address>>
  nonces: Record<ScanRole, Nonce[]>
  firstNonceShownAt: Partial<Record<ScanRole, number>>
  signals: PresenceSignal[]
  evidence: EvidenceItem[]
  receipts: StorageReceipt[]
  decision: Decision | null
  senderPosition: z.output<typeof SenderPosition> | null
  milestones: { name: 'SESSION_OPENED' | 'PROXIMITY_VERIFIED' | 'DECISION_RECORDED' | 'EVIDENCE_STORED' | 'MANIFEST_ISSUED'; serverTime: number }[]
  devices: { role: Role; declaredTime: number; serverTime: number }[]
  at: { presenceOk?: number; senderPhoto?: number; decided?: number; ready?: number; submitted?: number }
  issued: { manifest: z.output<typeof CustodyManifest>; manifestHash: Hex; record: TransferRecord; digest: Hex } | null
  signatures: Partial<Record<Role, { participantSignature: Hex; deviceSignature: Hex; deviceId: Hex }>>
  txHash: Hex | null
}

type Device = { deviceId: Hex; address: Address; certificate: DeviceCertificate; context: DeviceContext }

class Failure extends Error {
  code: ApiErrorCode
  constructor(code: ApiErrorCode, message: string) {
    super(message)
    this.code = code
  }
}

function fail(code: ApiErrorCode, message: string): never {
  throw new Failure(code, message)
}

/** Revert of the simulated contract, with the custom error name of IProofOfAid. */
export class MockRevert extends Error {
  errorName: string
  constructor(errorName: string) {
    super(`The contract reverted with ${errorName}`)
    this.errorName = errorName
  }
}

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T

function parse<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const parsed = schema.safeParse(value)
  if (!parsed.success) fail('VALIDATION_FAILED', parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '))
  return (parsed as { data: z.output<S> }).data
}

const QUANTITY_TOTAL = (items: { quantity: number }[]) => items.reduce((sum, item) => sum + item.quantity, 0)

/** A simulated receiver counts for at most this long; a photo of the sender makes it answer sooner. */
const COUNTING_MS = 90_000

export function createMockBackend(options: MockOptions) {
  const peerDelayMs = options.peerDelayMs ?? 2_500
  const blockMs = options.blockMs ?? 4_000
  const now = options.now
  const fixtureDomain = ManifestResponse.parse(options.fixtures.manifestResponse).domain
  const testKeyAccounts = new Set(fixtureAccounts(options.fixtures))
  /** Accounts that use the app. Every other party of the world is simulated with its test key. */
  const signedIn = new Set<Address>()

  let world: World | null = null
  const challenges = new Map<string, { address: Address; expiresAt: number }>()
  const tokens = new Map<string, Address>()
  const devices = new Map<Hex, Device>()
  const sessions = new Map<string, MockSession>()
  const knownFiles = new Set<Hex>()
  const pendingTxs = new Map<Hex, { confirmAt: number; apply: () => void; applied: boolean; reverted: string | null }>()
  const counterBids = new Set<Hex>()
  const fileBytes = new Map<Hex, Uint8Array>()

  const requireWorld = (): World => world ?? fail('UNAUTHORIZED', 'Sign in first.')
  const party = (address: Address): Party | undefined => world?.parties.get(address)
  const isSimulated = (address: Address | undefined) => address !== undefined && !signedIn.has(address)

  function caller(request: TransportRequest): Address {
    const header = request.headers.Authorization ?? ''
    const address = tokens.get(header.replace(/^Bearer /, ''))
    return address ?? fail('UNAUTHORIZED', 'Unknown or missing token.')
  }

  // ─── Proximity, as the API computes it (ARCHITECTURE, "Proximity")

  function proximityOf(s: MockSession) {
    const byRole = new Map<ScanRole, PresenceSignal>()
    for (const signal of s.signals) byRole.set(signal.statement.scannerRole as ScanRole, signal)
    const locations = [...byRole.values()].map((signal) => signal.statement.location)
    let locationStatus: 'CONSISTENT' | 'UNAVAILABLE' | 'INCONSISTENT' = 'UNAVAILABLE'
    let distance: number | null = null
    const usable = (l: Location | null): l is Location => l !== null && !l.mocked && l.accuracyM <= 50
    if (locations.length === 2 && usable(locations[0]) && usable(locations[1])) {
      distance = distanceM(locations[0], locations[1])
      locationStatus = distance <= 100 ? 'CONSISTENT' : 'INCONSISTENT'
    }
    const mutual = byRole.size === 2
    const consistent = locationStatus === 'CONSISTENT'
    const level: 'PL0' | 'PL1' | 'PL2' | 'PL3' =
      mutual && consistent ? 'PL3' : mutual || (byRole.size === 1 && consistent) ? 'PL2' : byRole.size === 1 ? 'PL1' : 'PL0'
    return { level, locationStatus, distance }
  }

  function currentNonce(s: MockSession, role: ScanRole): Nonce {
    const list = s.nonces[role]
    const last = list[list.length - 1]
    if (last !== undefined && now() < last.issuedAt + NONCE_ROTATION_MS) return last
    const fresh = { value: randomBytes32(), issuedAt: now(), used: false }
    list.push(fresh)
    return fresh
  }

  function roleOf(s: MockSession, address: Address): Role | null {
    for (const role of ['SENDER', 'RECEIVER', 'REPORTER'] as const) if (s.parties[role] === address) return role
    return null
  }

  function milestone(s: MockSession, name: MockSession['milestones'][number]['name']) {
    const existing = s.milestones.find((m) => m.name === name)
    if (existing !== undefined) existing.serverTime = now()
    else s.milestones.push({ name, serverTime: now() })
  }

  function certificateOf(address: Address): { certificate: DeviceCertificate; context: DeviceContext; deviceId: Hex; secret: Uint8Array | null } {
    // A phone in use signs with the device it enrolled; a simulated party signs with its test device key.
    const simulated = isSimulated(address) ? party(address) : undefined
    if (simulated?.certificate && simulated.context && simulated.deviceSecret) {
      return {
        certificate: simulated.certificate,
        context: simulated.context,
        deviceId: deviceIdOf(simulated.certificate.devicePublicKey),
        secret: simulated.deviceSecret,
      }
    }
    const device = [...devices.values()].reverse().find((d) => d.address === address)
    if (device === undefined) return fail('FORBIDDEN', 'No device certificate for this account.')
    return { certificate: device.certificate, context: device.context, deviceId: device.deviceId, secret: null }
  }

  // ─── Simulated counterpart

  function peerPresence(s: MockSession, peerRole: ScanRole, myRole: ScanRole) {
    const peer = s.parties[peerRole]
    if (peer === undefined) return
    const { secret, deviceId } = certificateOf(peer)
    if (secret === null) return
    const nonce = [...s.nonces[myRole]].reverse().find((n) => !n.used && now() <= n.issuedAt + NONCE_TTL_MS)
    if (nonce === undefined) return
    nonce.used = true
    const mine = s.signals.find((signal) => signal.statement.scannerRole === myRole)?.statement.location ?? null
    const location: Location | null =
      mine === null ? null : { latE7: mine.latE7 + 800, lonE7: mine.lonE7, accuracyM: 9, source: 'FUSED', observedAt: now() - 1_000, mocked: false }
    const statement = { sessionId: s.sessionId, method: 'QR' as const, scannerRole: peerRole, nonce: nonce.value, scannedAt: now() - 200, location }
    s.signals.push({
      statement,
      nonceIssuedAt: nonce.issuedAt,
      receivedAt: now(),
      deviceId,
      deviceSignature: signAsDevice(deviceMessage.presence(statement), secret),
    })
    s.devices.push({ role: peerRole, declaredTime: statement.scannedAt, serverTime: now() })
    updatePresenceState(s)
  }

  function peerEvidence(s: MockSession, role: Role, text: string): string {
    const address = s.parties[role]
    if (address === undefined) throw new Error('no peer')
    const { secret, deviceId } = certificateOf(address)
    if (secret === null) throw new Error('peer without key')
    const bytes = stringToBytes(`${text} · session ${s.sessionId}`)
    const metadata = EvidenceMetadata.parse({
      evidenceId: uuidV4(),
      sessionId: s.sessionId,
      challenge: s.challenge.value,
      type: 'PHOTO',
      sha256: fileHash(bytes),
      sizeBytes: bytes.length,
      mime: 'image/jpeg',
      capturedAt: now() - 1_500,
      location: null,
    })
    store(s, { metadata, deviceId, deviceSignature: signAsDevice(deviceMessage.evidence(metadata), secret), receivedAt: now() }, bytes)
    return metadata.evidenceId
  }

  function store(s: MockSession, item: EvidenceItem, bytes: Uint8Array) {
    const sha = item.metadata.sha256
    knownFiles.add(sha)
    fileBytes.set(sha, bytes)
    s.evidence.push(item)
    s.receipts.push({
      sha256: sha,
      objectKey: `sha256/${sha.slice(2)}`,
      versionId: `mock-v${s.receipts.length + 1}`,
      storedAt: now(),
      retainUntil: now() + 30 * 86_400_000,
      ciphertextSha256: fileHash(concat([bytes, stringToBytes('mock-ciphertext')])),
    })
    milestone(s, 'EVIDENCE_STORED')
  }

  function updatePresenceState(s: MockSession) {
    const { level } = proximityOf(s)
    if (s.state === 'OPEN' && (level === 'PL2' || level === 'PL3')) {
      s.state = 'PRESENCE_OK'
      s.at.presenceOk = now()
      milestone(s, 'PROXIMITY_VERIFIED')
    }
  }

  function recordDecision(s: MockSession, decision: Decision) {
    s.decision = decision
    s.at.decided = now()
    s.state = 'DECIDED'
    milestone(s, 'DECISION_RECORDED')
    if (decision.decision !== 'ACCEPT_WITH_EXCEPTION') ready(s)
  }

  function ready(s: MockSession) {
    s.state = 'READY_TO_SIGN'
    s.at.ready = now()
  }

  function packageOf(s: MockSession): MockPackage {
    return requireWorld().packages.get(s.packageId) ?? fail('NOT_FOUND', 'Unknown package.')
  }

  function requiredSigners(s: MockSession): Role[] {
    if (s.kind === 'INCIDENT_REPORT') return ['REPORTER']
    if (s.decision?.decision === 'REJECT') return ['RECEIVER']
    return ['SENDER', 'RECEIVER']
  }

  /** The only account that the contract accepts as receiver: winner of the next job, or the beneficiary. */
  function expectedReceiver(s: MockSession): Address | null {
    if (s.toJobId === ZERO_HASH) return packageOf(s).beneficiary
    return requireWorld().jobs.get(s.toJobId)?.taker ?? null
  }

  async function tick(s: MockSession) {
    const w = requireWorld()
    const t = now()
    if (t > s.challenge.expiresAt && !['SIGNED', 'SUBMITTED', 'CONFIRMED', 'FAILED'].includes(s.state)) {
      s.state = 'EXPIRED'
      return
    }
    if (s.kind === 'HANDOVER') {
      // A simulated receiver joins by scanning the code that this phone shows.
      const receiver = expectedReceiver(s)
      const shown = s.firstNonceShownAt.SENDER
      if (
        s.parties.RECEIVER === undefined &&
        receiver !== null &&
        isSimulated(receiver) &&
        !isSimulated(s.parties.SENDER) &&
        shown !== undefined &&
        t >= shown + peerDelayMs
      ) {
        s.parties.RECEIVER = receiver
      }
      for (const [peerRole, myRole] of [
        ['RECEIVER', 'SENDER'],
        ['SENDER', 'RECEIVER'],
      ] as const) {
        const shownAt = s.firstNonceShownAt[myRole]
        const peerScanned = s.signals.some((signal) => signal.statement.scannerRole === peerRole)
        if (isSimulated(s.parties[peerRole]) && !isSimulated(s.parties[myRole]) && !peerScanned && shownAt !== undefined && t >= shownAt + peerDelayMs) {
          peerPresence(s, peerRole, myRole)
        }
      }
      // Simulated receiver: counts after the proximity check and decides as the mock settings say.
      const counted =
        s.at.presenceOk !== undefined && ((s.at.senderPhoto !== undefined && t >= s.at.senderPhoto + peerDelayMs) || t >= s.at.presenceOk + COUNTING_MS)
      if (s.state === 'PRESENCE_OK' && isSimulated(s.parties.RECEIVER) && counted) {
        const pkg = packageOf(s)
        const photo = peerEvidence(s, 'RECEIVER', 'mock photo: boxes at the handover')
        if (options.settings().counterpartDecision === 'ACCEPT' || s.transferKind === 'FINAL_DELIVERY') {
          recordDecision(s, { decision: 'ACCEPT', received: [], exception: null, rejection: null })
        } else {
          const received = pkg.contents.map((c, i) => ({ itemId: c.itemId, quantity: i === 0 ? Math.max(0, c.quantity - 1) : c.quantity }))
          recordDecision(s, {
            decision: 'ACCEPT_WITH_EXCEPTION',
            received,
            exception: {
              reasonClass: 'MISSING',
              description: `One "${pkg.contents[0].description}" is missing at handover.`,
              notTaken: [],
              evidenceIds: [photo],
              affectedSeq: null,
            },
            rejection: null,
          })
        }
      }
      // Simulated sender: answers an exception.
      if (
        s.state === 'DECIDED' &&
        s.decision?.decision === 'ACCEPT_WITH_EXCEPTION' &&
        s.senderPosition === null &&
        isSimulated(s.parties.SENDER) &&
        s.at.decided !== undefined &&
        t >= s.at.decided + peerDelayMs
      ) {
        const position = options.settings().counterpartPosition
        s.senderPosition = {
          position,
          statement: position === 'CONTESTED' ? 'All items were loaded and photographed at my intake.' : 'I confirm the shortfall. It happened on my leg.',
          evidenceIds: [peerEvidence(s, 'SENDER', 'mock photo: load at intake')],
        }
        ready(s)
      }
    }
    // Simulated signatures of the counterpart.
    if (s.state === 'READY_TO_SIGN' && s.issued !== null && s.at.ready !== undefined && t >= s.at.ready + peerDelayMs) {
      for (const role of requiredSigners(s)) {
        const address = s.parties[role]
        if (s.signatures[role] !== undefined || !isSimulated(address) || address === undefined) continue
        const peer = party(address)
        const { secret, deviceId } = certificateOf(address)
        if (peer?.account == null || secret === null) continue
        const participantSignature = await peer.account.sign!({ hash: s.issued.digest })
        s.signatures[role] = { participantSignature, deviceSignature: signAsDevice(deviceMessage.approval(s.issued.digest), secret), deviceId }
      }
    }
    if (s.state === 'READY_TO_SIGN' && requiredSigners(s).every((role) => s.signatures[role] !== undefined)) {
      s.state = 'SIGNED'
    }
    if (s.state === 'SIGNED') {
      s.state = 'SUBMITTED'
      s.txHash = randomBytes32()
      s.at.submitted = t
    }
    if (s.state === 'SUBMITTED' && s.at.submitted !== undefined && t >= s.at.submitted + blockMs && s.issued !== null) {
      settle(w, s)
      s.state = 'CONFIRMED'
    }
  }

  // ─── Contract effects of recordTransfer (IProofOfAid NatSpec)

  function settle(w: World, s: MockSession) {
    if (s.issued === null || s.txHash === null) return
    const { manifest, record, digest } = s.issued
    const pkg = packageOf(s)
    const outcome = manifest.transfer.outcome
    const received = new Map(manifest.contents.map((c) => [c.itemId, c.receivedQuantity]))
    pkg.seq = Number(record.seq)
    pkg.head = digest
    if (outcome === 'ACCEPTED_WITH_EXCEPTION' || outcome === 'INCIDENT_REPORTED') {
      pkg.contents = pkg.contents.map((c) => ({ ...c, quantity: received.get(c.itemId) ?? c.quantity }))
    }
    const senderJob = w.jobs.get(pkg.activeJobId)
    if (outcome === 'ACCEPTED' || outcome === 'ACCEPTED_WITH_EXCEPTION') {
      if (senderJob !== undefined) {
        const frozen = BigInt(senderJob.rewardWei ?? '0') + BigInt(senderJob.requiredStakeWei)
        if (outcome === 'ACCEPTED' && !senderJob.incidentDeclared) senderJob.state = 'COMPLETED'
        else Object.assign(senderJob, { state: 'DISPUTED', frozenWei: frozen.toString() })
      }
      pkg.custodian = record.to
      if (record.jobId === ZERO_HASH) {
        pkg.state = 'DELIVERED'
        pkg.activeJobId = ZERO_HASH
      } else {
        const next = w.jobs.get(record.jobId)
        if (next !== undefined) next.state = 'IN_PROGRESS'
        pkg.activeJobId = record.jobId
      }
    }
    if (outcome === 'INCIDENT_REPORTED' && senderJob !== undefined) senderJob.incidentDeclared = true
    const declaredTotal = QUANTITY_TOTAL(manifest.contents.map((c) => ({ quantity: c.declaredQuantity })))
    const receivedTotal = QUANTITY_TOTAL(manifest.contents.map((c) => ({ quantity: c.receivedQuantity })))
    pkg.links.push({
      seq: Number(record.seq),
      outcome,
      from: record.from,
      to: record.to,
      jobId: record.jobId,
      head: digest,
      contentsRoot: record.contentsRoot,
      manifestHash: record.manifestHash,
      evidenceRoot: record.evidenceRoot,
      proximityLevel: manifest.proximity.level,
      exception: manifest.exception === null ? null : { reasonClass: manifest.exception.reasonClass, declared: declaredTotal, received: receivedTotal },
      txHash: s.txHash,
      blockTimeSec: Math.floor(now() / 1000),
    })
  }

  // ─── Manifest assembly (the API checks the same invariants before it issues one)

  function issueManifest(s: MockSession) {
    if (s.issued !== null) return s.issued
    const w = requireWorld()
    const pkg = packageOf(s)
    milestone(s, 'MANIFEST_ISSUED')
    const decision = s.decision ?? fail('INVALID_STATE', 'No decision yet.')
    const counted = new Map(decision.received.map((r) => [r.itemId, r.quantity]))
    const contents = pkg.contents.map((c) => ({
      itemId: c.itemId,
      description: c.description,
      salt: c.salt,
      declaredQuantity: c.quantity,
      receivedQuantity: counted.get(c.itemId) ?? c.quantity,
    }))
    const outcome = { ACCEPT: 'ACCEPTED', ACCEPT_WITH_EXCEPTION: 'ACCEPTED_WITH_EXCEPTION', REJECT: 'REJECTED', REPORT_INCIDENT: 'INCIDENT_REPORTED' }[
      decision.decision
    ] as 'ACCEPTED' | 'ACCEPTED_WITH_EXCEPTION' | 'REJECTED' | 'INCIDENT_REPORTED'
    const from = (s.parties.SENDER ?? s.parties.REPORTER) as Address
    const to = s.kind === 'INCIDENT_REPORT' ? from : (s.parties.RECEIVER as Address)
    const participants = (['SENDER', 'RECEIVER', 'REPORTER'] as const)
      .filter((role) => s.parties[role] !== undefined)
      .map((role) => {
        const address = s.parties[role] as Address
        const { certificate, context } = certificateOf(address)
        return { role, address, orgId: party(address)?.orgId ?? ZERO_HASH, certificate, context }
      })
    const proximity = proximityOf(s)
    const manifest = parse(CustodyManifest, {
      schema: MANIFEST_SCHEMA,
      chainId: w.chainId,
      contract: w.contract,
      package: {
        packageId: pkg.packageId,
        contentsRootBefore: rootOf(pkg.contents),
        contentsRootAfter: rootOf(contents.map((c) => ({ ...c, quantity: c.receivedQuantity }))),
      },
      transfer: { sessionId: s.sessionId, seq: pkg.seq + 1, prevHead: pkg.head, from, to, outcome, kind: s.transferKind },
      job: { completedJobId: s.completedJobId, startedJobId: s.kind === 'INCIDENT_REPORT' ? ZERO_HASH : s.toJobId },
      contents,
      rejection: decision.rejection,
      exception: decision.exception,
      senderPosition: s.senderPosition,
      challenge: s.challenge,
      participants,
      evidence: { root: evidenceRoot(s.evidence.map((i) => ({ sha256: i.metadata.sha256, metadataHash: hashJson(i.metadata) }))), items: s.evidence },
      storage: { receipts: s.receipts },
      proximity: {
        level: s.kind === 'INCIDENT_REPORT' ? 'PL0' : proximity.level,
        signals: s.signals,
        locationStatus: proximity.locationStatus,
        distanceM: proximity.distance,
        thresholds: { maxAccuracyM: 50, maxDistanceM: 100 },
      },
      clock: { milestones: s.milestones, devices: s.devices },
      session: { errors: 0, interruptions: 0, retries: 0 },
    })
    const manifestHash = hashJson(manifest)
    const record: TransferRecord = {
      packageId: pkg.packageId,
      seq: BigInt(pkg.seq + 1),
      prevHead: pkg.head,
      from,
      to,
      jobId: manifest.job.startedJobId,
      outcome: Outcome[outcome],
      contentsRoot: manifest.package.contentsRootAfter,
      manifestHash,
      evidenceRoot: manifest.evidence.root,
      challenge: s.challenge.value,
      deadline: BigInt(Math.floor(now() / 1000) + 3_600),
    }
    s.issued = { manifest, manifestHash, record, digest: transferRecordDigest(poaDomain(w.chainId, w.contract), record) }
    return s.issued
  }

  function statusOf(s: MockSession): Status {
    const proximity = s.kind === 'HANDOVER' && s.signals.length > 0 ? proximityOf(s) : null
    return {
      sessionId: s.sessionId,
      kind: s.kind,
      state: s.state,
      packageId: s.packageId,
      proximity: proximity === null ? null : { level: proximity.level, locationStatus: proximity.locationStatus },
      evidenceCount: s.evidence.length,
      decision: s.decision?.decision ?? null,
      signedBy: (['SENDER', 'RECEIVER', 'REPORTER'] as const).filter((role) => s.signatures[role] !== undefined),
      txHash: s.txHash,
      error: null,
    }
  }

  async function sessionFor(request: TransportRequest, id: string): Promise<{ s: MockSession; me: Address; role: Role | null }> {
    const me = caller(request)
    const s = sessions.get(id) ?? fail('NOT_FOUND', 'Unknown session. Mock data resets when the app restarts.')
    await tick(s)
    return { s, me, role: roleOf(s, me) }
  }

  async function tickAll() {
    for (const s of sessions.values()) await tick(s)
  }

  const requireRole = (role: Role | null): Role => role ?? fail('FORBIDDEN', 'You are not a participant of this session.')

  function openSessionFor(w: World, from: Address, body: z.output<typeof OpenSessionRequest>): MockSession {
    const pkg = w.packages.get(body.packageId) ?? fail('NOT_FOUND', 'Unknown package.')
    if (pkg.state !== 'IN_CUSTODY') fail('INVALID_STATE', `The package is ${pkg.state}.`)
    if (pkg.custodian !== from) fail('FORBIDDEN', 'Only the current custodian opens a session.')
    let transferKind: MockSession['transferKind'] = body.kind === 'INCIDENT_REPORT' ? 'INCIDENT_REPORT' : 'HANDOVER'
    if (body.kind === 'HANDOVER') {
      if (body.toJobId === ZERO_HASH) transferKind = 'FINAL_DELIVERY'
      else {
        const job = w.jobs.get(body.toJobId) ?? fail('NOT_FOUND', 'Unknown job.')
        if (job.packageId !== pkg.packageId || job.state !== 'AWARDED') fail('INVALID_STATE', 'The next job must be an awarded job of this package.')
      }
    } else if (body.toJobId !== ZERO_HASH) fail('VALIDATION_FAILED', 'An incident report starts no job.')
    const s: MockSession = {
      sessionId: uuidV4(),
      kind: body.kind,
      transferKind,
      packageId: pkg.packageId,
      toJobId: body.kind === 'INCIDENT_REPORT' ? ZERO_HASH : body.toJobId,
      completedJobId: pkg.activeJobId,
      challenge: { value: randomBytes32(), issuedAt: now(), expiresAt: now() + CHALLENGE_TTL_MS },
      state: 'OPEN',
      parties: body.kind === 'INCIDENT_REPORT' ? { REPORTER: from } : { SENDER: from },
      nonces: { SENDER: [], RECEIVER: [] },
      firstNonceShownAt: {},
      signals: [],
      evidence: [],
      receipts: [],
      decision: null,
      senderPosition: null,
      milestones: [{ name: 'SESSION_OPENED', serverTime: now() }],
      devices: [{ role: body.kind === 'INCIDENT_REPORT' ? 'REPORTER' : 'SENDER', declaredTime: now(), serverTime: now() }],
      at: {},
      issued: null,
      signatures: {},
      txHash: null,
    }
    sessions.set(s.sessionId, s)
    return s
  }

  // ─── Simulated chain: bids, auction closing, payouts

  function closeAuctions(w: World) {
    const t = Math.floor(now() / 1000)
    for (const job of w.jobs.values()) {
      if (job.state === 'OPEN' && job.biddingEndsSec !== null && t >= job.biddingEndsSec) job.state = job.taker === null ? 'EXPIRED' : 'AWARDED'
    }
  }

  function settleTxs() {
    for (const tx of pendingTxs.values()) {
      if (!tx.applied && now() >= tx.confirmAt) {
        tx.applied = true
        try {
          tx.apply()
        } catch (error) {
          tx.reverted = error instanceof MockRevert ? error.errorName : String(error)
        }
      }
    }
  }

  function applyBid(w: World, bidder: Address, jobId: Hex, amount: bigint, value: bigint, txHash: Hex) {
    const job =
      w.jobs.get(jobId) ??
      (() => {
        throw new MockRevert('UnknownJob')
      })()
    if (job.state !== 'OPEN') throw new MockRevert('InvalidJobState')
    if (job.biddingEndsSec === null || Math.floor(now() / 1000) >= job.biddingEndsSec) throw new MockRevert('BiddingClosed')
    if (value !== BigInt(job.requiredStakeWei)) throw new MockRevert('WrongStake')
    if (amount <= 0n) throw new MockRevert('ZeroAmount')
    if (amount > BigInt(job.budgetWei)) throw new MockRevert('BidAboveBudget')
    if (job.rewardWei !== null && amount >= BigInt(job.rewardWei)) throw new MockRevert('BidNotLower')
    const org = w.parties.get(bidder)?.orgId ?? null
    if (org === null || org === ZERO_HASH) throw new MockRevert('NotEligible')
    for (const other of w.jobs.values()) {
      const neighbour = other.packageId === job.packageId && Math.abs(other.leg - job.leg) === 1
      if (neighbour && other.takerOrgId === org && !['EXPIRED', 'CANCELLED'].includes(other.state)) throw new MockRevert('AdjacentLegConflict')
    }
    // The outbid bidder gets the stake back in the same transaction (a direct refund; no claimable balance).
    job.rewardWei = amount.toString()
    job.taker = bidder
    job.takerOrgId = org
    w.bids.push({ jobId, bidder, amountWei: amount.toString(), txHash })
  }

  const chain = {
    /** Sends placeBid from `from`. Returns the transaction hash; the effect lands after one block. */
    placeBid(from: Address, jobId: Hex, amountWei: bigint, valueWei: bigint): Hex {
      const w = requireWorld()
      settleTxs()
      closeAuctions(w)
      const hash = randomBytes32()
      pendingTxs.set(hash, {
        confirmAt: now() + blockMs,
        applied: false,
        reverted: null,
        apply: () => {
          closeAuctions(w)
          applyBid(w, from, jobId, amountWei, valueWei, hash)
          // A competitor answers once, later, with a lower bid: the stake of the user returns.
          const job = w.jobs.get(jobId)
          const rival = [...w.parties.values()].find((p) => p.name === 'Carrier X')
          if (job !== undefined && rival !== undefined && !counterBids.has(jobId) && amountWei > 200_000_000_000_000n) {
            counterBids.add(jobId)
            const counter = amountWei - 100_000_000_000_000n
            const at = now() + 6 * blockMs
            const counterHash = randomBytes32()
            pendingTxs.set(counterHash, {
              confirmAt: at,
              applied: false,
              reverted: null,
              apply: () => applyBid(w, rival.address, jobId, counter, BigInt(job.requiredStakeWei), counterHash),
            })
          }
        },
      })
      return hash
    },
    /** Checks a bid as eth_call would, without sending it. */
    simulateBid(from: Address, jobId: Hex, amountWei: bigint, valueWei: bigint) {
      const w = requireWorld()
      settleTxs()
      closeAuctions(w)
      // eth_call semantics: run the bid on copies of the jobs and keep nothing.
      const scratch: World = { ...w, jobs: new Map([...w.jobs].map(([id, job]) => [id, { ...job }])), bids: [...w.bids] }
      applyBid(scratch, from, jobId, amountWei, valueWei, ZERO_HASH)
    },
    receipt(hash: Hex): { status: 'pending' | 'success' | 'reverted'; errorName: string | null } {
      settleTxs()
      const tx = pendingTxs.get(hash)
      if (tx === undefined) return { status: 'reverted', errorName: 'UnknownTransaction' }
      if (!tx.applied) return { status: 'pending', errorName: null }
      return tx.reverted === null ? { status: 'success', errorName: null } : { status: 'reverted', errorName: tx.reverted }
    },
    claimable(account: Address): bigint {
      return world?.claimable.get(account) ?? 0n
    },
    /** The BidPlaced events of every job `account` bid on. Refunds never fail here: no PayoutDeferred. */
    bidHistory(account: Address): BidHistory {
      settleTxs()
      const bids = world?.bids ?? []
      const jobIds = new Set(bids.filter((b) => b.bidder === account).map((b) => b.jobId))
      return { bids: bids.filter((b) => jobIds.has(b.jobId)), deferredTxs: [] }
    },
    withdraw(from: Address): Hex {
      const w = requireWorld()
      const amount = w.claimable.get(from) ?? 0n
      if (amount === 0n) throw new MockRevert('NothingToWithdraw')
      const hash = randomBytes32()
      pendingTxs.set(hash, { confirmAt: now() + blockMs, applied: false, reverted: null, apply: () => w.claimable.set(from, 0n) })
      return hash
    },
    /** The NGO of each job. One NGO in the mock world. */
    jobNgos(jobIds: Hex[]): Record<Hex, Address> {
      const w = requireWorld()
      return Object.fromEntries(jobIds.filter((id) => w.jobs.has(id)).map((id) => [id, w.ngo]))
    },
    /** Packages registered with `account` as the first custodian, as PackageRegistered events show them. */
    warehousePackages(account: Address): Hex[] {
      const first = (p: MockPackage) => p.links[0]?.from ?? (p.seq === 0 ? p.custodian : null)
      return [...(world?.packages.values() ?? [])].filter((p) => first(p) === account).map((p) => p.packageId)
    },
    /** Packages whose beneficiary is `account` now. */
    beneficiaryPackages(account: Address): Hex[] {
      return [...(world?.packages.values() ?? [])].filter((p) => p.beneficiary === account).map((p) => p.packageId)
    },
    getPackage(packageId: Hex) {
      const pkg = world?.packages.get(packageId)
      return pkg === undefined
        ? null
        : { custodian: pkg.custodian, seq: pkg.seq, head: pkg.head, contentsRoot: rootOf(pkg.contents), state: pkg.state, beneficiary: pkg.beneficiary }
    },
  }

  // ─── Routes

  type Handler = (request: TransportRequest, params: string[]) => Promise<unknown> | unknown

  const handlers: [string, RegExp, Handler][] = [
    ['GET', /^\/health$/, () => ({ ok: true, chainId: fixtureDomain.chainId, contract: fixtureDomain.verifyingContract, serverTime: now() })],
    [
      'POST',
      /^\/auth\/challenge$/,
      (request) => {
        const { address } = parse(AuthChallengeRequest, request.json)
        const message = createSiweMessage({
          domain: 'trustify.app',
          address: getAddress(address),
          statement: 'Sign in to Trustify (mock API).',
          uri: 'https://trustify.app',
          version: '1',
          chainId: fixtureDomain.chainId,
          nonce: generateSiweNonce(),
          issuedAt: new Date(now()),
          expirationTime: new Date(now() + 300_000),
        })
        challenges.set(message, { address, expiresAt: now() + 300_000 })
        return { message, expiresAt: now() + 300_000 }
      },
    ],
    [
      'POST',
      /^\/auth\/session$/,
      async (request) => {
        const body = parse(AuthSessionRequest, request.json)
        const issued = challenges.get(body.message) ?? fail('UNAUTHORIZED', 'Unknown sign-in message.')
        if (now() > issued.expiresAt) fail('EXPIRED', 'The sign-in message expired.')
        const signer = (await recoverMessageAddress({ message: body.message, signature: body.signature })).toLowerCase() as Address
        if (signer !== issued.address || parseSiweMessage(body.message).address?.toLowerCase() !== signer)
          fail('SIGNATURE_INVALID', 'The signature is not from the named account.')
        challenges.delete(body.message)
        const testKey = testKeyAccounts.has(signer)
        if (world === null || options.sharedWorld !== true) {
          const persona = (request.headers['X-Mock-Persona'] as Persona | undefined) ?? options.settings().persona
          world = await seedWorld(options.fixtures, testKey ? null : { address: signer, persona }, now())
          sessions.clear()
          signedIn.clear()
        } else if (!world.parties.has(signer)) {
          fail('FORBIDDEN', 'The shared mock server accepts the test-key accounts of Carrier Y and Distributor B only.')
        }
        signedIn.add(signer)
        const token = randomBytes32()
        tokens.set(token, signer)
        return { token, expiresAt: now() + 12 * 3_600_000, address: signer, orgId: world.parties.get(signer)?.orgId ?? null, roles: ['MEMBER'] }
      },
    ],
    [
      'POST',
      /^\/devices$/,
      async (request) => {
        const me = caller(request)
        const w = requireWorld()
        const body = parse(RegisterDeviceRequest, request.json)
        const { signature, ...certificate } = body.certificate
        if (certificate.participant !== me) fail('FORBIDDEN', 'The certificate names another account.')
        const signer = await recoverTypedDataAddress({
          domain: poaDomain(w.chainId, w.contract),
          types: deviceCertificateTypes,
          primaryType: 'DeviceCertificate',
          message: { ...certificate, issuedAt: BigInt(certificate.issuedAt) },
          signature,
        })
        if (signer.toLowerCase() !== me) fail('SIGNATURE_INVALID', 'The certificate is not signed by the account.')
        const deviceId = deviceIdOf(certificate.devicePublicKey)
        devices.set(deviceId, { deviceId, address: me, certificate: body.certificate, context: body.context })
        return { deviceId }
      },
    ],
    [
      'GET',
      /^\/jobs$/,
      async (request) => {
        const me = caller(request)
        const w = requireWorld()
        settleTxs()
        closeAuctions(w)
        await tickAll()
        const query = parse(ListJobsQuery, request.query ?? {})
        const jobs = [...w.jobs.values()]
          .filter((j) => query.state === undefined || j.state === query.state)
          .filter((j) => query.packageId === undefined || j.packageId === query.packageId)
          .filter((j) => query.mine !== 'true' || j.taker === me)
          .map(({ incidentDeclared: _, ...job }) => job)
        return { jobs }
      },
    ],
    [
      'GET',
      /^\/packages\/(0x[0-9a-f]{64})$/,
      async (request, [packageId]) => {
        caller(request)
        const pkg = requireWorld().packages.get(packageId as Hex) ?? fail('NOT_FOUND', 'Unknown package.')
        await tickAll()
        return {
          packageId: pkg.packageId,
          state: pkg.state,
          custodian: pkg.custodian,
          seq: pkg.seq,
          head: pkg.head,
          contentsRoot: rootOf(pkg.contents),
          activeJobId: pkg.activeJobId,
          links: pkg.links,
        }
      },
    ],
    [
      'POST',
      /^\/sessions$/,
      (request) => {
        const me = caller(request)
        const body = parse(OpenSessionRequest, request.json)
        const device = devices.get(body.deviceId)
        if (device === undefined || device.address !== me) fail('FORBIDDEN', DEVICE_NOT_CERTIFIED)
        const s = openSessionFor(requireWorld(), me, body)
        return { sessionId: s.sessionId, challenge: s.challenge.value, expiresAt: s.challenge.expiresAt, serverTime: now() }
      },
    ],
    [
      'GET',
      /^\/sessions\/([0-9a-f-]{36})$/,
      async (request, [id]) => {
        const { s, role } = await sessionFor(request, id)
        requireRole(role)
        return statusOf(s)
      },
    ],
    [
      'GET',
      /^\/sessions\/([0-9a-f-]{36})\/context$/,
      async (request, [id]) => {
        const { s, role } = await sessionFor(request, id)
        const r = requireRole(role)
        const pkg = packageOf(s)
        const context: Context = {
          sessionId: s.sessionId,
          kind: s.kind,
          packageId: s.packageId,
          role: r,
          from: (s.parties.SENDER ?? s.parties.REPORTER) as Address,
          to: s.kind === 'INCIDENT_REPORT' ? (s.parties.REPORTER as Address) : (s.parties.RECEIVER ?? null),
          toJobId: s.toJobId,
          challenge: s.challenge,
          contents: pkg.contents.map((c) => ({ itemId: c.itemId, description: c.description, declaredQuantity: c.quantity })),
          decision: s.decision,
          senderPosition: s.senderPosition,
        }
        return context
      },
    ],
    [
      'GET',
      /^\/sessions\/([0-9a-f-]{36})\/nonce$/,
      async (request, [id]) => {
        const { s, role } = await sessionFor(request, id)
        const r = requireRole(role)
        if (s.kind !== 'HANDOVER' || r === 'REPORTER') fail('INVALID_STATE', 'Incident reports use no QR code.')
        if (!['OPEN', 'PRESENCE_OK'].includes(s.state)) fail('INVALID_STATE', `The session is ${s.state}.`)
        const scanRole = r as ScanRole
        s.firstNonceShownAt[scanRole] ??= now()
        const nonce = currentNonce(s, scanRole)
        return { nonce: nonce.value, issuedAt: nonce.issuedAt, expiresAt: nonce.issuedAt + NONCE_TTL_MS }
      },
    ],
    [
      'POST',
      /^\/sessions\/([0-9a-f-]{36})\/presence$/,
      async (request, [id]) => {
        const { s, me, role } = await sessionFor(request, id)
        const w = requireWorld()
        const body = parse(PresenceRequest, request.json)
        const { statement } = body
        if (s.kind !== 'HANDOVER') fail('INVALID_STATE', 'Incident reports use no QR code.')
        if (!['OPEN', 'PRESENCE_OK'].includes(s.state)) fail('INVALID_STATE', `The session is ${s.state}.`)
        if (statement.sessionId !== s.sessionId) fail('VALIDATION_FAILED', 'The statement names another session.')
        const device = devices.get(body.deviceId)
        if (device === undefined || device.address !== me) fail('FORBIDDEN', DEVICE_NOT_CERTIFIED)
        if (!verifyDeviceSignature(device.certificate.devicePublicKey, deviceMessage.presence(statement), body.deviceSignature))
          fail('SIGNATURE_INVALID', 'The device signature does not verify.')
        let scanRole = role
        if (scanRole === null) {
          if (statement.scannerRole !== 'RECEIVER' || s.parties.RECEIVER !== undefined) fail('FORBIDDEN', 'You are not a participant of this session.')
          if (expectedReceiver(s) !== me) fail('FORBIDDEN', 'You are not the winner of the next leg nor the beneficiary.')
          s.parties.RECEIVER = me
          scanRole = 'RECEIVER'
        }
        if (statement.scannerRole !== scanRole) fail('VALIDATION_FAILED', `You scan as ${scanRole}.`)
        const other: ScanRole = scanRole === 'SENDER' ? 'RECEIVER' : 'SENDER'
        const nonce = s.nonces[other].find((n) => n.value === statement.nonce) ?? fail('VALIDATION_FAILED', 'The nonce is not the code of the other phone.')
        if (nonce.used) fail('INVALID_STATE', 'This code was already used. Scan the new code.')
        if (now() > nonce.issuedAt + NONCE_TTL_MS) fail('EXPIRED', 'The code expired. Scan the new code.')
        nonce.used = true
        s.signals.push({ statement, nonceIssuedAt: nonce.issuedAt, receivedAt: now(), deviceId: body.deviceId, deviceSignature: body.deviceSignature })
        s.devices.push({ role: scanRole, declaredTime: statement.scannedAt, serverTime: now() })
        updatePresenceState(s)
        const proximity = proximityOf(s)
        return { accepted: true, level: proximity.level, locationStatus: proximity.locationStatus }
      },
    ],
    [
      'POST',
      /^\/sessions\/([0-9a-f-]{36})\/evidence$/,
      async (request, [id]) => {
        const { s, me, role } = await sessionFor(request, id)
        requireRole(role)
        if (!['OPEN', 'PRESENCE_OK', 'DECIDED'].includes(s.state)) fail('INVALID_STATE', `The session is ${s.state}: evidence is closed.`)
        const multipart = request.multipart ?? fail('VALIDATION_FAILED', 'Expected multipart/form-data.')
        let metadataJson: unknown
        try {
          metadataJson = JSON.parse(multipart.fields.metadata ?? '')
        } catch {
          fail('VALIDATION_FAILED', 'metadata is not JSON.')
        }
        const fields = parse(EvidenceUploadFields, { ...multipart.fields, metadata: metadataJson })
        const { metadata } = fields
        if (metadata.sessionId !== s.sessionId || metadata.challenge !== s.challenge.value)
          fail('VALIDATION_FAILED', 'The metadata names another session or challenge.')
        const device = devices.get(fields.deviceId)
        if (device === undefined || device.address !== me) fail('FORBIDDEN', DEVICE_NOT_CERTIFIED)
        if (!verifyDeviceSignature(device.certificate.devicePublicKey, deviceMessage.evidence(metadata), fields.deviceSignature))
          fail('SIGNATURE_INVALID', 'The device signature does not verify.')
        const bytes = await options.readFile(multipart.file.uri)
        if (fileHash(bytes) !== metadata.sha256 || bytes.length !== metadata.sizeBytes) fail('HASH_MISMATCH', 'The file does not match its SHA-256 or size.')
        if (knownFiles.has(metadata.sha256)) fail('INVALID_STATE', 'This file was already stored.')
        store(s, { metadata, deviceId: fields.deviceId, deviceSignature: fields.deviceSignature, receivedAt: now() }, bytes)
        if (roleOf(s, me) === 'SENDER') s.at.senderPhoto = now()
        return { receipt: s.receipts[s.receipts.length - 1] }
      },
    ],
    [
      'POST',
      /^\/sessions\/([0-9a-f-]{36})\/decision$/,
      async (request, [id]) => {
        const { s, role } = await sessionFor(request, id)
        const r = requireRole(role)
        const body = parse(DecisionRequest, request.json)
        const pkg = packageOf(s)
        if (r === 'REPORTER') {
          if (s.state !== 'OPEN') fail('INVALID_STATE', `The session is ${s.state}.`)
          if (body.decision !== 'REPORT_INCIDENT') fail('VALIDATION_FAILED', 'A reporter sends REPORT_INCIDENT.')
        } else if (r === 'RECEIVER') {
          if (s.state === 'OPEN') fail('PROXIMITY_INSUFFICIENT', 'Scan each other first: PL2 is required.')
          if (s.state !== 'PRESENCE_OK') fail('INVALID_STATE', `The session is ${s.state}.`)
          if (body.decision === 'REPORT_INCIDENT') fail('VALIDATION_FAILED', 'A receiver accepts, accepts with exception or rejects.')
          if (body.decision === 'REJECT' && s.transferKind === 'FINAL_DELIVERY') fail('VALIDATION_FAILED', 'Reject the delivery with an exception instead.')
        } else fail('FORBIDDEN', 'The sender does not decide.')
        const needsCounts = body.decision === 'ACCEPT_WITH_EXCEPTION' || body.decision === 'REPORT_INCIDENT'
        if (needsCounts) {
          const ids = body.received.map((x) => x.itemId).sort()
          const expected = pkg.contents.map((c) => c.itemId).sort()
          if (ids.join() !== expected.join()) fail('VALIDATION_FAILED', 'received must list every item once.')
          if (body.exception === null) fail('VALIDATION_FAILED', 'An exception is required.')
        } else if (body.received.length > 0) fail('VALIDATION_FAILED', 'received must be empty for this decision.')
        if ((body.decision === 'REJECT') !== (body.rejection !== null)) fail('VALIDATION_FAILED', 'A rejection is required only for REJECT.')
        if (!needsCounts && body.exception !== null) fail('VALIDATION_FAILED', 'An exception is only for ACCEPT_WITH_EXCEPTION and REPORT_INCIDENT.')
        const known = new Set(s.evidence.map((e) => e.metadata.evidenceId))
        for (const evidenceId of [...(body.exception?.evidenceIds ?? []), ...(body.rejection?.evidenceIds ?? [])]) {
          if (!known.has(evidenceId)) fail('EVIDENCE_MISSING', `Unknown evidence ${evidenceId}.`)
        }
        recordDecision(s, body)
        const counted = new Map(body.received.map((x) => [x.itemId, x.quantity]))
        return { state: s.state, contentsRootAfter: rootOf(pkg.contents.map((c) => ({ ...c, quantity: counted.get(c.itemId) ?? c.quantity }))) }
      },
    ],
    [
      'POST',
      /^\/sessions\/([0-9a-f-]{36})\/sender-position$/,
      async (request, [id]) => {
        const { s, role } = await sessionFor(request, id)
        if (requireRole(role) !== 'SENDER') fail('FORBIDDEN', 'Only the sender answers an exception.')
        if (s.state !== 'DECIDED' || s.decision?.decision !== 'ACCEPT_WITH_EXCEPTION' || s.senderPosition !== null)
          fail('INVALID_STATE', 'There is no open exception.')
        const body = parse(SenderPosition, request.json)
        const known = new Set(s.evidence.map((e) => e.metadata.evidenceId))
        for (const evidenceId of body.evidenceIds) if (!known.has(evidenceId)) fail('EVIDENCE_MISSING', `Unknown evidence ${evidenceId}.`)
        s.senderPosition = body
        ready(s)
        return statusOf(s)
      },
    ],
    [
      'GET',
      /^\/sessions\/([0-9a-f-]{36})\/manifest$/,
      async (request, [id]) => {
        const { s, role } = await sessionFor(request, id)
        requireRole(role)
        if (!['READY_TO_SIGN', 'SIGNED', 'SUBMITTED', 'CONFIRMED'].includes(s.state))
          fail('INVALID_STATE', `The manifest is not ready: the session is ${s.state}.`)
        const w = requireWorld()
        const issued = issueManifest(s)
        const manifest = clone(issued.manifest)
        if (options.settings().tamperManifest && manifest.contents.length > 0) {
          // SIMULATED tampering: the API changes a quantity after hashing and announces the old hash.
          manifest.contents[0].receivedQuantity += 1
        }
        return {
          manifest,
          manifestHash: issued.manifestHash,
          record: recordToJson(issued.record),
          domain: poaDomain(w.chainId, w.contract),
          digest: issued.digest,
        }
      },
    ],
    [
      'POST',
      /^\/sessions\/([0-9a-f-]{36})\/signatures$/,
      async (request, [id]) => {
        const { s, me, role } = await sessionFor(request, id)
        const r = requireRole(role)
        const body = parse(SignaturesRequest, request.json)
        if (s.state !== 'READY_TO_SIGN' || s.issued === null) fail('INVALID_STATE', `The session is ${s.state}.`)
        const issued = s.issued as NonNullable<MockSession['issued']>
        if (body.role !== r) fail('VALIDATION_FAILED', `You sign as ${r}.`)
        if (!requiredSigners(s).includes(r)) fail('INVALID_STATE', `No ${r} signature is needed.`)
        if (s.signatures[r] !== undefined) fail('INVALID_STATE', 'Already signed.')
        const signer = (await recoverAddress({ hash: issued.digest, signature: body.participantSignature })).toLowerCase()
        if (signer !== me) fail('SIGNATURE_INVALID', 'The participant signature does not recover to your account.')
        const device = devices.get(body.deviceId)
        if (device === undefined || device.address !== me) fail('FORBIDDEN', DEVICE_NOT_CERTIFIED)
        if (!verifyDeviceSignature(device.certificate.devicePublicKey, deviceMessage.approval(issued.digest), body.deviceSignature))
          fail('SIGNATURE_INVALID', 'The device approval does not verify.')
        if (body.viewedAt > body.signedAt) fail('VALIDATION_FAILED', 'viewedAt is after signedAt.')
        s.signatures[r] = { participantSignature: body.participantSignature, deviceSignature: body.deviceSignature, deviceId: body.deviceId }
        await tick(s)
        return statusOf(s)
      },
    ],
  ]

  async function handle(request: TransportRequest): Promise<TransportResponse> {
    const safe: TransportRequest = { ...request, json: request.json === undefined ? undefined : clone(request.json) }
    for (const [method, pattern, handler] of handlers) {
      const match = method === request.method ? pattern.exec(request.path) : null
      if (match === null) continue
      try {
        const body = await handler(safe, match.slice(1))
        return { status: 200, body: clone(body) }
      } catch (error) {
        if (error instanceof Failure) return { status: API_ERRORS[error.code], body: { error: { code: error.code, message: error.message } } }
        return { status: 500, body: { error: { code: 'CHAIN_REVERTED', message: `Mock failure: ${error instanceof Error ? error.message : String(error)}` } } }
      }
    }
    return { status: 404, body: { error: { code: 'NOT_FOUND', message: `The mock API has no route ${request.method} ${request.path}.` } } }
  }

  // ─── Mock-only controls for the screens: they stand in for a camera pointed at the other phone.

  /** QR text that the other phone shows now. The app reads it as if the camera scanned it. */
  async function peerQrText(sessionId: string, me: Address): Promise<string | null> {
    const s = sessions.get(sessionId)
    const w = world
    if (s === undefined || w === null || s.kind !== 'HANDOVER') return null
    await tick(s)
    const myRole = roleOf(s, me)
    const peerRole: ScanRole | null = myRole === 'SENDER' ? 'RECEIVER' : myRole === 'RECEIVER' ? 'SENDER' : null
    if (peerRole === null) return null
    if (peerRole === 'RECEIVER' && s.parties.RECEIVER === undefined) {
      // The simulated receiver has not scanned yet: it joins now, as the winner of the next leg or the beneficiary.
      const receiver = expectedReceiver(s)
      if (receiver === null || !isSimulated(receiver)) return null
      s.parties.RECEIVER = receiver
    }
    return encodeQr(s.sessionId, currentNonce(s, peerRole).value)
  }

  /** Handovers that a simulated custodian can start towards `me`. */
  function incomingHandovers(me: Address): { packageId: Hex; name: string; from: string; jobId: Hex }[] {
    const w = world
    if (w === null) return []
    closeAuctions(w)
    const result: { packageId: Hex; name: string; from: string; jobId: Hex }[] = []
    for (const pkg of w.packages.values()) {
      if (pkg.state !== 'IN_CUSTODY' || !isSimulated(pkg.custodian)) continue
      const next = [...w.jobs.values()].find((j) => j.packageId === pkg.packageId && j.state === 'AWARDED' && j.taker === me)
      if (next !== undefined) result.push({ packageId: pkg.packageId, name: pkg.name, from: party(pkg.custodian)?.name ?? pkg.custodian, jobId: next.jobId })
    }
    return result
  }

  /** The simulated custodian opens a handover session and shows its QR code. Returns the QR text. */
  function startIncomingHandover(packageId: Hex, me: Address): string {
    const w = requireWorld()
    const offer = incomingHandovers(me).find((o) => o.packageId === packageId) ?? fail('NOT_FOUND', 'No simulated handover for this package.')
    const pkg = w.packages.get(packageId) as MockPackage
    const s = openSessionFor(w, pkg.custodian, { packageId, kind: 'HANDOVER', toJobId: offer.jobId, deviceId: certificateOf(pkg.custodian).deviceId })
    peerEvidence(s, 'SENDER', 'mock photo: load before the handover')
    return encodeQr(s.sessionId, currentNonce(s, 'SENDER').value)
  }

  return {
    handle,
    chain,
    /** Account of a bearer token, for the HTTP mock server. */
    accountOf: (token: string): Address | null => tokens.get(token) ?? null,
    peerQrText,
    incomingHandovers,
    startIncomingHandover,
    /** Test and diagnostics access. */
    world: () => world,
    fileBytes: (sha: Hex) => fileBytes.get(sha) ?? null,
  }
}

export type MockBackend = ReturnType<typeof createMockBackend>

export type { MockJob }
