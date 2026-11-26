import {
  ManifestResponse,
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
  transferRecordDigest,
  verifyDeviceSignature,
  type CustodyManifest,
  type SenderPosition,
} from '@poa/protocol'
import { recoverTypedDataAddress, type Address, type Hex } from 'viem'
import type { Decision } from './api-client.ts'
import { zodIssues } from './api-client.ts'

// Review of GET /sessions/:id/manifest before any signature.
// The app never asks MetaMask to sign a hash that it cannot recompute from the manifest, and it
// names each check that passed: "verified" alone never appears.

export type Role = 'SENDER' | 'RECEIVER' | 'REPORTER'

export type CheckId =
  | 'schema'
  | 'manifestHash'
  | 'recordManifestHash'
  | 'digest'
  | 'domain'
  | 'recordFields'
  | 'session'
  | 'signer'
  | 'contents'
  | 'evidence'
  | 'myEvidence'
  | 'myDecision'
  | 'deadline'
  | 'certificates'
  | 'deviceSignatures'

export type Check = { id: CheckId; label: string; passed: boolean; detail: string }

export type Expected = {
  sessionId: string
  packageId: Hex
  role: Role
  /** Lowercase MetaMask account of this phone. */
  account: Address
  chainId: number
  contract: Address
  /** Job that the receiver starts, as the sender chose it. Null when this phone did not choose it. */
  toJobId: Hex | null
  /** SHA-256 of every photo that this phone uploaded in the session. */
  myEvidence: Hex[]
  /** Decision that this phone sent (receiver, reporter) or showed to its user (sender). */
  decision: Decision | null
  /** Sender position that this phone sent. */
  mySenderPosition: SenderPosition | null
}

export type ReviewSummary = {
  packageId: Hex
  seq: number
  kind: CustodyManifest['transfer']['kind']
  outcome: CustodyManifest['transfer']['outcome']
  from: Address
  to: Address
  completedJobId: Hex
  startedJobId: Hex
  items: { itemId: Hex; description: string; declared: number; received: number }[]
  exception: CustodyManifest['exception']
  rejection: CustodyManifest['rejection']
  senderPosition: CustodyManifest['senderPosition']
  proximity: { level: string; locationStatus: string; distanceM: number | null; signals: number }
  evidenceCount: number
  deadlineSec: number
}

export type Review = {
  /** True only when every check passed. The app refuses to sign otherwise. */
  ok: boolean
  checks: Check[]
  summary: ReviewSummary | null
  response: ManifestResponse | null
}

const DEADLINE_MARGIN_MS = 60_000

const check = (id: CheckId, label: string, passed: boolean, detail: string): Check => ({ id, label, passed, detail })

const short = (hex: string) => (hex.length > 14 ? `${hex.slice(0, 8)}…${hex.slice(-4)}` : hex)

const OUTCOME_OF_DECISION = {
  ACCEPT: 'ACCEPTED',
  ACCEPT_WITH_EXCEPTION: 'ACCEPTED_WITH_EXCEPTION',
  REJECT: 'REJECTED',
  REPORT_INCIDENT: 'INCIDENT_REPORTED',
} as const

const sameJson = (a: unknown, b: unknown) => hashJson(a) === hashJson(b)

export async function reviewManifest(raw: unknown, expected: Expected, nowMs: number): Promise<Review> {
  const parsed = ManifestResponse.safeParse(raw)
  if (!parsed.success) {
    return {
      ok: false,
      checks: [check('schema', 'Manifest follows the protocol schema (poa.custody-manifest/0)', false, zodIssues(parsed.error).join('; '))],
      summary: null,
      response: null,
    }
  }
  const response = parsed.data
  const { manifest, record, domain } = response
  const checks: Check[] = [check('schema', 'Manifest follows the protocol schema (poa.custody-manifest/0)', true, manifest.schema)]

  // 1. The hash that the record commits to is the hash of this manifest.
  const recomputedHash = hashJson(manifest)
  checks.push(
    check(
      'manifestHash',
      'Manifest hash recomputed on this phone matches the announced hash',
      recomputedHash === response.manifestHash,
      recomputedHash === response.manifestHash ? short(recomputedHash) : `computed ${short(recomputedHash)}, announced ${short(response.manifestHash)}`,
    ),
  )
  checks.push(
    check(
      'recordManifestHash',
      'The record to sign carries that manifest hash',
      record.manifestHash === recomputedHash,
      record.manifestHash === recomputedHash
        ? short(record.manifestHash)
        : `record has ${short(record.manifestHash)}, manifest hashes to ${short(recomputedHash)}`,
    ),
  )

  // 2. The digest that MetaMask and the device key sign is the digest of this record.
  const recomputedDigest = transferRecordDigest(domain, recordFromJson(record))
  checks.push(
    check(
      'digest',
      'EIP-712 digest recomputed on this phone matches the announced digest',
      recomputedDigest === response.digest,
      recomputedDigest === response.digest ? short(recomputedDigest) : `computed ${short(recomputedDigest)}, announced ${short(response.digest)}`,
    ),
  )

  const domainProblems: string[] = []
  if (domain.chainId !== expected.chainId) domainProblems.push(`domain chain ${domain.chainId}, app chain ${expected.chainId}`)
  if (domain.verifyingContract !== expected.contract)
    domainProblems.push(`domain contract ${short(domain.verifyingContract)}, app contract ${short(expected.contract)}`)
  if (manifest.chainId !== domain.chainId || manifest.contract !== domain.verifyingContract)
    domainProblems.push('manifest chain or contract differs from the domain')
  checks.push(
    check(
      'domain',
      `Signature domain is ProofOfAid on chain ${expected.chainId} at the app's contract`,
      domainProblems.length === 0,
      domainProblems.length === 0 ? `${domain.chainId} · ${short(domain.verifyingContract)}` : domainProblems.join('; '),
    ),
  )

  // 3. Every field of the record equals the manifest.
  const fieldProblems: string[] = []
  const expectField = (name: string, actual: unknown, wanted: unknown) => {
    if (actual !== wanted) fieldProblems.push(name)
  }
  expectField('packageId', record.packageId, manifest.package.packageId)
  expectField('seq', record.seq, manifest.transfer.seq)
  expectField('prevHead', record.prevHead, manifest.transfer.prevHead)
  expectField('from', record.from, manifest.transfer.from)
  expectField('to', record.to, manifest.transfer.to)
  expectField('jobId', record.jobId, manifest.job.startedJobId)
  expectField('outcome', record.outcome, Outcome[manifest.transfer.outcome])
  expectField('contentsRoot', record.contentsRoot, manifest.package.contentsRootAfter)
  expectField('evidenceRoot', record.evidenceRoot, manifest.evidence.root)
  expectField('challenge', record.challenge, manifest.challenge.value)
  checks.push(
    check(
      'recordFields',
      'Every field of the record equals the manifest',
      fieldProblems.length === 0,
      fieldProblems.length === 0 ? '12 fields' : `different: ${fieldProblems.join(', ')}`,
    ),
  )

  const sessionProblems: string[] = []
  if (manifest.transfer.sessionId !== expected.sessionId) sessionProblems.push(`session ${manifest.transfer.sessionId}`)
  if (manifest.package.packageId !== expected.packageId) sessionProblems.push(`package ${short(manifest.package.packageId)}`)
  const isReport = expected.role === 'REPORTER'
  if (isReport !== (manifest.transfer.kind === 'INCIDENT_REPORT')) sessionProblems.push(`kind ${manifest.transfer.kind}`)
  if (isReport !== (manifest.transfer.outcome === 'INCIDENT_REPORTED')) sessionProblems.push(`outcome ${manifest.transfer.outcome}`)
  checks.push(
    check(
      'session',
      'Manifest belongs to this session and package',
      sessionProblems.length === 0,
      sessionProblems.length === 0 ? `${expected.sessionId.slice(0, 8)} · ${short(expected.packageId)}` : `unexpected ${sessionProblems.join(', ')}`,
    ),
  )

  // 4. This account signs in the role that this phone plays.
  const signerProblems: string[] = []
  if (expected.role === 'SENDER' && record.from !== expected.account) signerProblems.push('from is not this account')
  if (expected.role === 'RECEIVER' && record.to !== expected.account) signerProblems.push('to is not this account')
  if (expected.role === 'REPORTER') {
    if (record.from !== expected.account || record.to !== expected.account) signerProblems.push('from and to must both be this account')
    if (record.jobId !== ZERO_HASH) signerProblems.push('an incident report starts no job')
  }
  if (expected.toJobId !== null && record.jobId !== expected.toJobId)
    signerProblems.push(`job ${short(record.jobId)} is not the chosen job ${short(expected.toJobId)}`)
  if (!manifest.participants.some((p) => p.role === expected.role && p.address === expected.account))
    signerProblems.push(`no ${expected.role} participant with this account`)
  checks.push(
    check(
      'signer',
      `This account signs as ${expected.role.toLowerCase()}`,
      signerProblems.length === 0,
      signerProblems.length === 0 ? short(expected.account) : signerProblems.join('; '),
    ),
  )

  // 5. The contents roots are the Merkle roots of the listed quantities.
  const leaves = (quantity: 'declaredQuantity' | 'receivedQuantity') =>
    manifest.contents.map((c) => ({ itemId: c.itemId, quantity: c[quantity], description: c.description, salt: c.salt }))
  const contentsProblems: string[] = []
  if (contentsRoot(leaves('declaredQuantity')) !== manifest.package.contentsRootBefore)
    contentsProblems.push('declared quantities do not give contentsRootBefore')
  if (contentsRoot(leaves('receivedQuantity')) !== manifest.package.contentsRootAfter)
    contentsProblems.push('received quantities do not give contentsRootAfter')
  const changesContents = manifest.transfer.outcome === 'ACCEPTED_WITH_EXCEPTION' || manifest.transfer.outcome === 'INCIDENT_REPORTED'
  if (!changesContents && manifest.package.contentsRootAfter !== manifest.package.contentsRootBefore)
    contentsProblems.push(`${manifest.transfer.outcome} must keep the contents root`)
  checks.push(
    check(
      'contents',
      'Contents roots recomputed from the item quantities',
      contentsProblems.length === 0,
      contentsProblems.length === 0 ? `${manifest.contents.length} items` : contentsProblems.join('; '),
    ),
  )

  // 6. The evidence root covers the listed items; every item is stored and bound to this session.
  const evidenceProblems: string[] = []
  const recomputedEvidenceRoot = evidenceRoot(manifest.evidence.items.map((i) => ({ sha256: i.metadata.sha256, metadataHash: hashJson(i.metadata) })))
  if (recomputedEvidenceRoot !== manifest.evidence.root) evidenceProblems.push('items do not give the evidence root')
  const receipts = new Set(manifest.storage.receipts.map((r) => r.sha256))
  for (const item of manifest.evidence.items) {
    if (!receipts.has(item.metadata.sha256)) evidenceProblems.push(`no storage receipt for ${short(item.metadata.sha256)}`)
    if (item.metadata.sessionId !== manifest.transfer.sessionId || item.metadata.challenge !== manifest.challenge.value) {
      evidenceProblems.push(`${short(item.metadata.sha256)} belongs to another session`)
    }
  }
  checks.push(
    check(
      'evidence',
      'Evidence root recomputed; every file has a storage receipt and this session',
      evidenceProblems.length === 0,
      evidenceProblems.length === 0 ? `${manifest.evidence.items.length} files, ${manifest.storage.receipts.length} receipts` : evidenceProblems.join('; '),
    ),
  )

  const listed = new Set(manifest.evidence.items.map((i) => i.metadata.sha256))
  const missing = expected.myEvidence.filter((sha) => !listed.has(sha))
  checks.push(
    check(
      'myEvidence',
      'Every photo taken on this phone is in the manifest',
      missing.length === 0,
      missing.length === 0 ? `${expected.myEvidence.length} of ${expected.myEvidence.length}` : `missing ${missing.map(short).join(', ')}`,
    ),
  )

  // 7. The manifest records what this phone declared.
  const decisionProblems: string[] = []
  if (expected.decision !== null) {
    const decision = expected.decision
    if (manifest.transfer.outcome !== OUTCOME_OF_DECISION[decision.decision])
      decisionProblems.push(`outcome ${manifest.transfer.outcome}, decision ${decision.decision}`)
    if (decision.received.length > 0) {
      const counted = new Map(decision.received.map((r) => [r.itemId, r.quantity]))
      for (const item of manifest.contents) {
        if (counted.get(item.itemId) !== item.receivedQuantity)
          decisionProblems.push(`${item.description}: manifest ${item.receivedQuantity}, counted ${counted.get(item.itemId) ?? 'none'}`)
      }
    } else if (manifest.contents.some((c) => c.receivedQuantity !== c.declaredQuantity)) {
      decisionProblems.push('received quantities differ from the baseline')
    }
    if (!sameJson(manifest.exception, decision.exception)) decisionProblems.push('exception differs')
    if (!sameJson(manifest.rejection, decision.rejection)) decisionProblems.push('rejection differs')
  }
  if (expected.mySenderPosition !== null && !sameJson(manifest.senderPosition, expected.mySenderPosition)) decisionProblems.push('sender position differs')
  if (expected.role === 'SENDER' && manifest.transfer.outcome === 'ACCEPTED_WITH_EXCEPTION' && expected.mySenderPosition === null) {
    decisionProblems.push('this phone sent no position on the exception')
  }
  const declaredSomething = expected.decision !== null || expected.mySenderPosition !== null
  checks.push(
    check(
      'myDecision',
      'The manifest records the decision and statements shown on this phone',
      decisionProblems.length === 0,
      decisionProblems.length === 0
        ? declaredSomething
          ? 'decision, quantities and statements match'
          : 'nothing declared or shown on this phone'
        : decisionProblems.join('; '),
    ),
  )

  const deadlineMs = record.deadline * 1000
  checks.push(
    check('deadline', 'The contract can still accept the record (deadline)', deadlineMs > nowMs + DEADLINE_MARGIN_MS, `${new Date(deadlineMs).toISOString()}`),
  )

  // 8. Device certificates and device signatures (off-chain checks; an auditor repeats them).
  const certificateDomain = poaDomain(manifest.chainId, manifest.contract)
  const keys = new Map<Hex, Hex>()
  const certificateProblems: string[] = []
  for (const participant of manifest.participants) {
    const { signature, ...certificate } = participant.certificate
    try {
      const signer = await recoverTypedDataAddress({
        domain: certificateDomain,
        types: deviceCertificateTypes,
        primaryType: 'DeviceCertificate',
        message: { ...certificate, issuedAt: BigInt(certificate.issuedAt) },
        signature,
      })
      if (signer.toLowerCase() !== participant.address || certificate.participant !== participant.address) {
        certificateProblems.push(`${participant.role} certificate is not signed by ${short(participant.address)}`)
      }
    } catch {
      certificateProblems.push(`${participant.role} certificate signature is malformed`)
    }
    keys.set(deviceIdOf(certificate.devicePublicKey), certificate.devicePublicKey)
  }
  checks.push(
    check(
      'certificates',
      'Device certificates recover to their participants',
      certificateProblems.length === 0,
      certificateProblems.length === 0 ? `${manifest.participants.length} certificates` : certificateProblems.join('; '),
    ),
  )

  const signatureProblems: string[] = []
  for (const item of manifest.evidence.items) {
    const key = keys.get(item.deviceId)
    if (key === undefined || !verifyDeviceSignature(key, deviceMessage.evidence(item.metadata), item.deviceSignature)) {
      signatureProblems.push(`photo ${short(item.metadata.sha256)}`)
    }
  }
  for (const signal of manifest.proximity.signals) {
    const key = keys.get(signal.deviceId)
    if (key === undefined || !verifyDeviceSignature(key, deviceMessage.presence(signal.statement), signal.deviceSignature)) {
      signatureProblems.push(`presence of ${signal.statement.scannerRole}`)
    }
  }
  checks.push(
    check(
      'deviceSignatures',
      'Device signatures on photos and QR scans verify',
      signatureProblems.length === 0,
      signatureProblems.length === 0
        ? `${manifest.evidence.items.length} photos, ${manifest.proximity.signals.length} scans`
        : `invalid: ${signatureProblems.join(', ')}`,
    ),
  )

  const summary: ReviewSummary = {
    packageId: manifest.package.packageId,
    seq: manifest.transfer.seq,
    kind: manifest.transfer.kind,
    outcome: manifest.transfer.outcome,
    from: manifest.transfer.from,
    to: manifest.transfer.to,
    completedJobId: manifest.job.completedJobId,
    startedJobId: manifest.job.startedJobId,
    items: manifest.contents.map((c) => ({ itemId: c.itemId, description: c.description, declared: c.declaredQuantity, received: c.receivedQuantity })),
    exception: manifest.exception,
    rejection: manifest.rejection,
    senderPosition: manifest.senderPosition,
    proximity: {
      level: manifest.proximity.level,
      locationStatus: manifest.proximity.locationStatus,
      distanceM: manifest.proximity.distanceM,
      signals: manifest.proximity.signals.length,
    },
    evidenceCount: manifest.evidence.items.length,
    deadlineSec: record.deadline,
  }

  return { ok: checks.every((c) => c.passed), checks, summary, response }
}
