import { and, asc, eq, inArray, isNull } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import {
  CustodyManifest,
  MANIFEST_SCHEMA,
  MILESTONES,
  Outcome,
  ZERO_HASH,
  contentsRoot,
  deviceCertificateTypes,
  deviceIdOf,
  deviceMessage,
  evidenceRoot,
  hashJson,
  poaDomain,
  recordFromJson,
  routes,
  transferRecordDigest,
  verifyDeviceSignature,
  type ContentItem,
  type ManifestResponse,
} from '@poa/protocol'
import { recoverTypedDataAddress, type Hex } from 'viem'
import type { Deps } from './app.ts'
import { devices, evidence, sessionLog, sessions } from './db/schema.ts'
import { packageContents } from './decisions.ts'
import { ApiFailure, handle } from './http.ts'
import { THRESHOLDS, proximity } from './proximity.ts'
import { loadSession, logEvent, requireState, sessionSignals, type Session } from './sessions.ts'

/** The record must reach the chain within this time. Sepolia needs about 12 s per block. */
const RECORD_TTL_SEC = 3_600

const OUTCOMES = {
  ACCEPT: 'ACCEPTED',
  ACCEPT_WITH_EXCEPTION: 'ACCEPTED_WITH_EXCEPTION',
  REJECT: 'REJECTED',
  REPORT_INCIDENT: 'INCIDENT_REPORTED',
} as const

const leaves = (contents: ContentItem[], quantity: 'declaredQuantity' | 'receivedQuantity') =>
  contents.map((item) => ({ itemId: item.itemId, quantity: item[quantity], description: item.description, salt: item.salt }))

/**
 * The invariants of CustodyManifest v0 (packages/protocol/src/manifest.ts). An empty list means that all hold.
 * `onChainContentsRoot` is the contents root of the package on the contract before this link.
 */
export async function manifestViolations(m: CustodyManifest, onChainContentsRoot: Hex): Promise<string[]> {
  const violations: string[] = []
  const outcome = m.transfer.outcome
  const counted = outcome === 'ACCEPTED_WITH_EXCEPTION' || outcome === 'INCIDENT_REPORTED'

  if (contentsRoot(leaves(m.contents, 'declaredQuantity')) !== m.package.contentsRootBefore) {
    violations.push('contentsRootBefore does not match the declared quantities.')
  }
  if (m.package.contentsRootBefore !== onChainContentsRoot) {
    violations.push('contentsRootBefore differs from the contents root on the contract.')
  }
  if (contentsRoot(leaves(m.contents, 'receivedQuantity')) !== m.package.contentsRootAfter) {
    violations.push('contentsRootAfter does not match the received quantities.')
  }
  if (!counted && m.package.contentsRootAfter !== m.package.contentsRootBefore) violations.push(`${outcome} must keep the baseline.`)

  const items = m.evidence.items
  if (evidenceRoot(items.map((i) => ({ sha256: i.metadata.sha256, metadataHash: hashJson(i.metadata) }))) !== m.evidence.root) {
    violations.push('The evidence root does not match the evidence items.')
  }
  const receipts = new Set(m.storage.receipts.map((receipt) => receipt.sha256))
  for (const { metadata } of items) {
    if (!receipts.has(metadata.sha256)) violations.push(`Evidence ${metadata.evidenceId} has no storage receipt.`)
    if (metadata.sessionId !== m.transfer.sessionId || metadata.challenge !== m.challenge.value) {
      violations.push(`Evidence ${metadata.evidenceId} belongs to another session or challenge.`)
    }
  }

  if ((m.rejection !== null) !== (outcome === 'REJECTED')) violations.push('A rejection is set only for REJECTED.')
  if ((m.exception !== null) !== counted) violations.push('An exception is set only for ACCEPTED_WITH_EXCEPTION and INCIDENT_REPORTED.')
  if ((m.senderPosition !== null) !== (outcome === 'ACCEPTED_WITH_EXCEPTION')) {
    violations.push('A senderPosition is set only for ACCEPTED_WITH_EXCEPTION.')
  }

  // Each participant signs its device certificate (EIP-712). Every device signature verifies against one of them.
  const domain = poaDomain(m.chainId, m.contract)
  const keys = new Map<Hex, Hex>()
  for (const participant of m.participants) {
    const { signature, ...certificate } = participant.certificate
    const signer = await recoverTypedDataAddress({
      domain,
      types: deviceCertificateTypes,
      primaryType: 'DeviceCertificate',
      message: { ...certificate, issuedAt: BigInt(certificate.issuedAt) },
      signature,
    }).catch(() => null)
    if (certificate.participant !== participant.address || signer?.toLowerCase() !== participant.address) {
      violations.push(`The certificate of ${participant.role} is not signed by its participant.`)
    } else {
      keys.set(deviceIdOf(certificate.devicePublicKey), certificate.devicePublicKey)
    }
  }
  const verifies = (deviceId: Hex, message: Uint8Array, signature: Hex) => {
    const key = keys.get(deviceId)
    return key !== undefined && verifyDeviceSignature(key, message, signature)
  }
  for (const item of items) {
    if (!verifies(item.deviceId, deviceMessage.evidence(item.metadata), item.deviceSignature)) {
      violations.push(`The device signature of evidence ${item.metadata.evidenceId} does not verify.`)
    }
  }
  for (const signal of m.proximity.signals) {
    if (!verifies(signal.deviceId, deviceMessage.presence(signal.statement), signal.deviceSignature)) {
      violations.push(`The device signature of the ${signal.statement.scannerRole} scan does not verify.`)
    }
  }
  return violations
}

type Call = { route: string; status: number; code?: string }

/** errors: failed calls. interruptions: calls that failed because a TTL ran out. retries: a success after a failure of the same step. */
export function sessionCounts(calls: Call[]) {
  const counts = { errors: 0, interruptions: 0, retries: 0 }
  const failed = new Set<string>()
  for (const { route, status, code } of calls) {
    if (status >= 400) {
      counts.errors++
      if (code === 'EXPIRED') counts.interruptions++
      failed.add(route)
    } else if (failed.delete(route)) {
      counts.retries++
    }
  }
  return counts
}

/** Builds the manifest, the record and the digest from the session. The chain gives seq and prevHead. */
async function composeManifest(deps: Deps, session: Session, issuedAt: number): Promise<ManifestResponse> {
  const { db, chain, config } = deps
  const decision = session.decision!
  const report = session.kind === 'INCIDENT_REPORT'
  const outcome = OUTCOMES[decision.decision]
  const packageId = session.packageId as Hex
  const pkg = await chain.getPackage(packageId)

  const received = new Map(decision.received.map((r) => [r.itemId, r.quantity]))
  const contents = (await packageContents(db, session.packageId)).map((item) => ({
    itemId: item.itemId,
    description: item.description,
    salt: item.salt,
    declaredQuantity: item.quantity,
    receivedQuantity: received.get(item.itemId) ?? item.quantity,
  }))

  const certified = await db
    .select()
    .from(devices)
    .where(inArray(devices.deviceId, [session.senderDevice, session.receiverDevice ?? session.senderDevice]))
  const participant = async (role: 'SENDER' | 'RECEIVER' | 'REPORTER', address: string, deviceId: string) => {
    const device = certified.find((row) => row.deviceId === deviceId)!
    return { role, address, orgId: await chain.orgOf(address as Hex), certificate: device.certificate, context: device.context }
  }
  const participants = report
    ? [await participant('REPORTER', session.sender, session.senderDevice)]
    : [await participant('SENDER', session.sender, session.senderDevice), await participant('RECEIVER', session.receiver!, session.receiverDevice!)]

  const stored = (await db.select().from(evidence).where(eq(evidence.sessionId, session.sessionId))).sort(
    (a, b) => a.item.receivedAt - b.item.receivedAt || a.evidenceId.localeCompare(b.evidenceId),
  )
  const items = stored.map((row) => row.item)
  const signals = await sessionSignals(db, session.sessionId)

  const log = await db.select().from(sessionLog).where(eq(sessionLog.sessionId, session.sessionId)).orderBy(asc(sessionLog.id))
  const milestones = MILESTONES.flatMap((name) => {
    const serverTime = name === 'MANIFEST_ISSUED' ? issuedAt : log.filter((entry) => entry.event === name).at(-1)?.at
    return serverTime === undefined ? [] : [{ name, serverTime }]
  }).sort((a, b) => a.serverTime - b.serverTime)
  // Declared device time: the first message that each device signed in the session (a scan or a photo).
  const deviceTimes = participants.flatMap(({ role }) => {
    const deviceId = role === 'RECEIVER' ? session.receiverDevice : session.senderDevice
    const scan = signals.find((signal) => signal.deviceId === deviceId)
    const photo = items.find((item) => item.deviceId === deviceId)
    const first = [
      scan && { declaredTime: scan.statement.scannedAt, serverTime: scan.receivedAt },
      photo && { declaredTime: photo.metadata.capturedAt, serverTime: photo.receivedAt },
    ]
      .filter((time) => time !== undefined)
      .sort((a, b) => a.serverTime - b.serverTime)[0]
    return first ? [{ role, ...first }] : []
  })

  const manifest = CustodyManifest.parse({
    schema: MANIFEST_SCHEMA,
    chainId: config.chainId,
    contract: config.contract,
    package: {
      packageId,
      contentsRootBefore: contentsRoot(leaves(contents, 'declaredQuantity')),
      contentsRootAfter: contentsRoot(leaves(contents, 'receivedQuantity')),
    },
    transfer: {
      sessionId: session.sessionId,
      seq: Number(pkg.seq) + 1,
      prevHead: pkg.head,
      from: session.sender,
      to: report ? session.sender : session.receiver,
      outcome,
      kind: report ? 'INCIDENT_REPORT' : session.toJobId === ZERO_HASH ? 'FINAL_DELIVERY' : 'HANDOVER',
    },
    job: {
      // The sender's job closes only when custody moves.
      completedJobId: outcome === 'ACCEPTED' || outcome === 'ACCEPTED_WITH_EXCEPTION' ? pkg.activeJobId : ZERO_HASH,
      startedJobId: session.toJobId,
    },
    contents,
    rejection: decision.rejection,
    exception: decision.exception,
    senderPosition: session.senderPosition,
    challenge: { value: session.challenge, issuedAt: session.openedAt, expiresAt: session.expiresAt },
    participants,
    evidence: {
      root: evidenceRoot(items.map((item) => ({ sha256: item.metadata.sha256, metadataHash: hashJson(item.metadata) }))),
      items,
    },
    storage: { receipts: stored.map((row) => row.receipt) },
    proximity: report
      ? { level: 'PL0', signals: [], locationStatus: 'UNAVAILABLE', distanceM: null, thresholds: THRESHOLDS }
      : proximity(signals),
    clock: { milestones, devices: deviceTimes },
    session: sessionCounts(log.filter((entry) => entry.event === 'CALL').map((entry) => entry.detail as Call)),
  })

  const violations = await manifestViolations(manifest, pkg.contentsRoot)
  if (violations.length > 0) throw new ApiFailure('INVALID_STATE', `The manifest breaks its invariants: ${violations.join(' ')}`)

  const manifestHash = hashJson(manifest)
  const record = {
    packageId,
    seq: manifest.transfer.seq,
    prevHead: manifest.transfer.prevHead,
    from: manifest.transfer.from,
    to: manifest.transfer.to,
    jobId: manifest.job.startedJobId,
    outcome: Outcome[outcome],
    contentsRoot: manifest.package.contentsRootAfter,
    manifestHash,
    evidenceRoot: manifest.evidence.root,
    challenge: manifest.challenge.value,
    deadline: Math.floor(issuedAt / 1000) + RECORD_TTL_SEC,
  }
  const domain = poaDomain(config.chainId, config.contract)
  const digest = transferRecordDigest(domain, recordFromJson(record))
  if ((await chain.hashTransferRecord(recordFromJson(record))) !== digest) {
    throw new ApiFailure('INVALID_STATE', 'The contract computes another digest. Check CHAIN_ID and PROOF_OF_AID_ADDRESS.')
  }
  return { manifest, manifestHash, record, domain, digest }
}

export function manifestRoutes(app: FastifyInstance, deps: Deps): void {
  const { db, now } = deps

  // The manifest is composed once, when a participant first asks for it. Both sign the same bytes.
  handle(app, routes.getManifest, async ({ params, caller }) => {
    const session = await loadSession(deps, params.sessionId, caller.address)
    if (session.manifest) return session.manifest
    requireState(session, ['READY_TO_SIGN'])
    const issuedAt = now()
    const composed = await composeManifest(deps, session, issuedAt)
    const [fixed] = await db
      .update(sessions)
      .set({ manifest: composed })
      .where(and(eq(sessions.sessionId, session.sessionId), isNull(sessions.manifest)))
      .returning()
    if (!fixed) return (await loadSession(deps, params.sessionId, caller.address)).manifest!
    await logEvent(db, session.sessionId, issuedAt, 'MANIFEST_ISSUED')
    return composed
  })
}
