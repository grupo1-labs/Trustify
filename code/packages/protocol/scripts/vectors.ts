// Generates vectors/golden.json and fixtures/*.json from deterministic test keys.
// Every implementation of the protocol (Solidity tests, API, app) must reproduce these values.
// The keys below are public test keys derived from labels. Never use them outside tests.
import { mkdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { domainSeparator, hashStruct, hexToBytes, keccak256, sha256, stringToBytes, type Hex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import {
  CustodyManifest,
  JobSummary,
  ListJobsResponse,
  ManifestResponse,
  Outcome,
  SEPOLIA_CHAIN_ID,
  TERMS_SCHEMA,
  TRANSFER_RECORD_TYPE,
  Verdict,
  ZERO_HASH,
  assessmentCommitment,
  canonicalJson,
  contentsRoot,
  deviceCertificateTypes,
  deviceIdOf,
  deviceMessage,
  devicePublicKey,
  evidenceRoot,
  fileHash,
  hashJson,
  initialHead,
  poaDomain,
  receiptCommitment,
  recordToJson,
  signAsDevice,
  transferRecordDigest,
  transferRecordTypes,
  type ContentItem,
  type EvidenceMetadata,
  type JobTerms,
  type PresenceStatement,
  type TransferRecord,
} from '../src/index.ts'

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url))
export const GOLDEN = path('../vectors/golden.json')
export const MANIFEST_FIXTURE = path('../fixtures/manifest.exception.json')
export const MANIFEST_RESPONSE_FIXTURE = path('../fixtures/api.manifest-response.json')
export const JOBS_FIXTURE = path('../fixtures/api.jobs.json')

const label = (text: string): Hex => keccak256(stringToBytes(text))
const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`
const lower = (address: string) => address.toLowerCase() as Hex

const T0 = 1_790_000_000_000 // 2026-09-21T13:33:20Z, in milliseconds
const CONTRACT = '0x1111111111111111111111111111111111111111'
const domain = poaDomain(SEPOLIA_CHAIN_ID, CONTRACT)

const sender = privateKeyToAccount(label('poa-test/sender'))
const receiver = privateKeyToAccount(label('poa-test/receiver'))
const notary = privateKeyToAccount(label('poa-test/notary'))
const senderDeviceKey = hexToBytes(label('poa-test/sender-device'))
const receiverDeviceKey = hexToBytes(label('poa-test/receiver-device'))

async function certificate(account: typeof sender, deviceKey: Uint8Array) {
  const message = {
    participant: lower(account.address),
    devicePublicKey: devicePublicKey(deviceKey),
    platform: 'android',
    attestationHash: ZERO_HASH,
    issuedAt: BigInt(T0 / 1000 - 86_400),
  }
  const signature = await account.signTypedData({
    domain,
    types: deviceCertificateTypes,
    primaryType: 'DeviceCertificate',
    message,
  })
  return { ...message, issuedAt: Number(message.issuedAt), signature }
}

function presence(statement: PresenceStatement, deviceKey: Uint8Array, nonceIssuedAt: number) {
  return {
    statement,
    nonceIssuedAt,
    receivedAt: statement.scannedAt + 180,
    deviceId: deviceIdOf(devicePublicKey(deviceKey)),
    deviceSignature: signAsDevice(deviceMessage.presence(statement), deviceKey),
  }
}

function evidence(n: number, bytes: Uint8Array, capturedAt: number) {
  const metadata: EvidenceMetadata = {
    evidenceId: uuid(10 + n),
    sessionId: uuid(1),
    challenge: label('challenge/1'),
    type: 'PHOTO',
    sha256: fileHash(bytes),
    sizeBytes: bytes.length,
    mime: 'image/jpeg',
    capturedAt,
    location: { latE7: 367_213_000, lonE7: -44_214_000, accuracyM: 8, source: 'FUSED', observedAt: capturedAt - 900, mocked: false },
  }
  return {
    metadata,
    deviceId: deviceIdOf(devicePublicKey(receiverDeviceKey)),
    deviceSignature: signAsDevice(deviceMessage.evidence(metadata), receiverDeviceKey),
    receivedAt: capturedAt + 2_400,
  }
}

export async function buildVectors() {
  const contents: ContentItem[] = [
    { itemId: label('item/food-box'), description: 'Food box, 12 kg', salt: label('salt/food-box'), declaredQuantity: 5, receivedQuantity: 4 },
    { itemId: label('item/hygiene-kit'), description: 'Hygiene kit', salt: label('salt/hygiene-kit'), declaredQuantity: 2, receivedQuantity: 2 },
  ]
  const declared = contents.map((c) => ({ itemId: c.itemId, quantity: c.declaredQuantity, description: c.description, salt: c.salt }))
  const received = contents.map((c) => ({ itemId: c.itemId, quantity: c.receivedQuantity, description: c.description, salt: c.salt }))
  const rootBefore = contentsRoot(declared)
  const rootAfter = contentsRoot(received)

  const items = [evidence(1, stringToBytes('photo-1: four food boxes and two hygiene kits'), T0 + 60_000), evidence(2, stringToBytes('photo-2: empty slot of the fifth box'), T0 + 75_000)]
  const leaves = items.map((i) => ({ sha256: i.metadata.sha256, metadataHash: hashJson(i.metadata) }))
  const packageId = label('poa-test/package')
  const qrLocation = { latE7: 367_213_010, lonE7: -44_214_020, accuracyM: 9, source: 'FUSED' as const, observedAt: T0 + 20_000, mocked: false }

  const manifest = CustodyManifest.parse({
    schema: 'poa.custody-manifest/0',
    chainId: SEPOLIA_CHAIN_ID,
    contract: CONTRACT,
    package: { packageId, contentsRootBefore: rootBefore, contentsRootAfter: rootAfter },
    transfer: {
      sessionId: uuid(1),
      seq: 2,
      prevHead: label('poa-test/head-1'),
      from: lower(sender.address),
      to: lower(receiver.address),
      outcome: 'ACCEPTED_WITH_EXCEPTION',
      kind: 'HANDOVER',
    },
    job: { completedJobId: label('job/leg-1'), startedJobId: label('job/leg-2') },
    contents,
    rejection: null,
    exception: { reasonClass: 'MISSING', description: 'One food box is missing at handover.', notTaken: [], evidenceIds: [uuid(12)], affectedSeq: null },
    senderPosition: { position: 'CONTESTED', statement: 'Five boxes were loaded at the warehouse.', evidenceIds: [] },
    challenge: { value: label('challenge/1'), issuedAt: T0, expiresAt: T0 + 600_000 },
    participants: [
      { role: 'SENDER', address: lower(sender.address), orgId: label('org/carrier-y'), certificate: await certificate(sender, senderDeviceKey), context: { platform: 'android', osVersion: '16', appVersion: '0.1.0', model: 'Pixel 9', connectivity: 'CELLULAR' } },
      { role: 'RECEIVER', address: lower(receiver.address), orgId: label('org/distributor-b'), certificate: await certificate(receiver, receiverDeviceKey), context: { platform: 'android', osVersion: '15', appVersion: '0.1.0', model: 'Galaxy A55', connectivity: 'WIFI' } },
    ],
    evidence: { root: evidenceRoot(leaves), items },
    storage: {
      receipts: items.map((i, n) => ({
        sha256: i.metadata.sha256,
        objectKey: `sha256/${i.metadata.sha256.slice(2)}`,
        versionId: `v-${n + 1}`,
        storedAt: i.receivedAt + 300,
        retainUntil: i.receivedAt + 86_400_000,
        ciphertextSha256: label(`ciphertext/${n + 1}`),
      })),
    },
    proximity: {
      level: 'PL3',
      signals: [
        presence({ sessionId: uuid(1), method: 'QR', scannerRole: 'RECEIVER', nonce: label('nonce/sender-1'), scannedAt: T0 + 21_000, location: qrLocation }, receiverDeviceKey, T0 + 18_000),
        presence({ sessionId: uuid(1), method: 'QR', scannerRole: 'SENDER', nonce: label('nonce/receiver-1'), scannedAt: T0 + 27_000, location: { ...qrLocation, latE7: 367_213_090, accuracyM: 7 } }, senderDeviceKey, T0 + 24_000),
      ],
      locationStatus: 'CONSISTENT',
      distanceM: 9,
      thresholds: { maxAccuracyM: 50, maxDistanceM: 100 },
    },
    clock: {
      milestones: [
        { name: 'SESSION_OPENED', serverTime: T0 },
        { name: 'PROXIMITY_VERIFIED', serverTime: T0 + 27_180 },
        { name: 'EVIDENCE_STORED', serverTime: T0 + 78_000 },
        { name: 'DECISION_RECORDED', serverTime: T0 + 90_000 },
        { name: 'MANIFEST_ISSUED', serverTime: T0 + 120_000 },
      ],
      devices: [
        { role: 'SENDER', declaredTime: T0 - 1_200, serverTime: T0 },
        { role: 'RECEIVER', declaredTime: T0 + 20_900, serverTime: T0 + 21_180 },
      ],
    },
    session: { errors: 0, interruptions: 1, retries: 1 },
  })

  const manifestHash = hashJson(manifest)
  const record: TransferRecord = {
    packageId,
    seq: 2n,
    prevHead: manifest.transfer.prevHead,
    from: manifest.transfer.from,
    to: manifest.transfer.to,
    jobId: manifest.job.startedJobId,
    outcome: Outcome.ACCEPTED_WITH_EXCEPTION,
    contentsRoot: rootAfter,
    manifestHash,
    evidenceRoot: manifest.evidence.root,
    challenge: manifest.challenge.value,
    deadline: BigInt(T0 / 1000 + 3_600),
  }
  const digest = transferRecordDigest(domain, record)
  const [senderSig, receiverSig, notarySig] = await Promise.all([sender, receiver, notary].map((a) => a.sign({ hash: digest })))

  const receiptToken = label('receipt-token/1')
  const salt = label('assessment-salt/1')
  const verificationJobId = label('job/verification-1')

  const golden = {
    description: 'Golden vectors for @poa/protocol v0. Regenerate with `pnpm contracts:generate`; never edit by hand.',
    knownAnswers: {
      sha256OfAbc: sha256(stringToBytes('abc')),
      keccak256OfEmpty: keccak256('0x'),
    },
    canonicalJson: [
      { input: { b: [3, { z: null, a: true }], a: 'é\n', '10': 1, '9': -0 }, output: canonicalJson({ b: [3, { z: null, a: true }], a: 'é\n', '10': 1, '9': -0 }) },
    ],
    eip712: {
      domain,
      domainSeparator: domainSeparator({ domain }),
      transferRecordType: TRANSFER_RECORD_TYPE,
      transferRecordTypehash: keccak256(stringToBytes(TRANSFER_RECORD_TYPE)),
      deviceCertificateType: `DeviceCertificate(${deviceCertificateTypes.DeviceCertificate.map((f) => `${f.type} ${f.name}`).join(',')})`,
      record: recordToJson(record),
      structHash: hashStruct({ data: record, primaryType: 'TransferRecord', types: transferRecordTypes }),
      digest,
      signers: { sender: sender.address, receiver: receiver.address, notary: notary.address },
      signatures: { sender: senderSig, receiver: receiverSig, notary: notarySig },
    },
    initialHead: { packageId, contentsRoot: rootBefore, initialCustodian: lower(sender.address), head: initialHead(packageId, rootBefore, lower(sender.address)) },
    contentsRoot: { declared, rootBefore, received, rootAfter },
    evidenceRoot: { leaves, root: manifest.evidence.root },
    receiptCommitment: { receiptToken, packageId, commitment: receiptCommitment(receiptToken, packageId) },
    assessmentCommitment: {
      verdict: Verdict.CONFIRMED,
      salt,
      evidenceRoot: manifest.evidence.root,
      jobId: verificationJobId,
      commitment: assessmentCommitment(Verdict.CONFIRMED, salt, manifest.evidence.root, verificationJobId),
    },
    manifest: { fixture: 'fixtures/manifest.exception.json', manifestHash },
    device: {
      publicKey: devicePublicKey(senderDeviceKey),
      deviceId: deviceIdOf(devicePublicKey(senderDeviceKey)),
      approvalMessage: digest,
      approvalSignature: signAsDevice(deviceMessage.approval(digest), senderDeviceKey),
    },
  }

  const manifestResponse = ManifestResponse.parse({ manifest, manifestHash, record: recordToJson(record), domain, digest })

  const terms = (kind: JobTerms['kind'], origin: string, destination: string): JobTerms => ({ schema: TERMS_SCHEMA, kind, origin, destination, instructions: 'Keep the boxes dry. Photograph the label at each handover.' })
  const leg1 = terms('TRANSPORT', 'NGO warehouse A', 'Distribution point B')
  const leg2 = terms('LAST_MILE', 'Distribution point B', 'Beneficiary (with phone)')
  const jobs = ListJobsResponse.parse({
    jobs: [
      JobSummary.parse({ jobId: label('job/leg-1'), packageId, kind: 'CUSTODY', state: 'IN_PROGRESS', leg: 1, terms: leg1, termsHash: hashJson(leg1), budgetWei: '3000000000000000', requiredStakeWei: '1000000000000000', rewardWei: '2000000000000000', taker: lower(sender.address), takerOrgId: label('org/carrier-y'), biddingEndsSec: T0 / 1000 - 7_200, deadlineSec: T0 / 1000 + 86_400, frozenWei: '0' }),
      JobSummary.parse({ jobId: label('job/leg-2'), packageId, kind: 'CUSTODY', state: 'OPEN', leg: 2, terms: leg2, termsHash: hashJson(leg2), budgetWei: '2000000000000000', requiredStakeWei: '1000000000000000', rewardWei: '1500000000000000', taker: lower(receiver.address), takerOrgId: label('org/distributor-b'), biddingEndsSec: T0 / 1000 + 3_600, deadlineSec: T0 / 1000 + 172_800, frozenWei: '0' }),
    ],
  })

  return { golden, manifest, manifestResponse, jobs }
}

export const toFile = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`

if (import.meta.main) {
  const { golden, manifest, manifestResponse, jobs } = await buildVectors()
  mkdirSync(path('../vectors'), { recursive: true })
  mkdirSync(path('../fixtures'), { recursive: true })
  writeFileSync(GOLDEN, toFile(golden))
  writeFileSync(MANIFEST_FIXTURE, toFile(manifest))
  writeFileSync(MANIFEST_RESPONSE_FIXTURE, toFile(manifestResponse))
  writeFileSync(JOBS_FIXTURE, toFile(jobs))
  console.log('wrote vectors/golden.json and fixtures/*.json')
}
