import { randomBytes, randomUUID } from 'node:crypto'
import { DeleteBucketCommand, DeleteObjectCommand, ListObjectVersionsCommand, S3Client } from '@aws-sdk/client-s3'
import type { FastifyInstance } from 'fastify'
import postgres from 'postgres'
import {
  AuthChallengeResponse,
  AuthSessionResponse,
  JobKind,
  JobState,
  ManifestResponse,
  NonceResponse,
  OpenSessionResponse,
  Outcome,
  PackageState,
  ROLES,
  SessionStatus,
  TERMS_SCHEMA,
  ZERO_ADDRESS,
  ZERO_HASH,
  contentsRoot,
  deviceCertificateTypes,
  deviceIdOf,
  deviceMessage,
  devicePublicKey,
  fileHash,
  hashJson,
  poaDomain,
  recordFromJson,
  signAsDevice,
  transferRecordDigest,
  transferRecordTypes,
  type DeviceContext,
  type EvidenceMetadata,
  type JobTerms,
  type Location,
  type PresenceStatement,
  type TransferRecord,
} from '@poa/protocol'
import { hexToBytes, keccak256, recoverAddress, stringToBytes, type Address, type Hex } from 'viem'
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts'
import { buildApp } from '../../src/app.ts'
import { ChainRevert, type Chain, type JobView, type PackageView } from '../../src/chain.ts'
import { connect } from '../../src/db/index.ts'
import { jobs, packageItems, packages } from '../../src/db/schema.ts'
import { createEvidenceStore } from '../../src/evidence.ts'

const BASE_URL = process.env.DATABASE_URL || 'postgres://poa:poa@localhost:5432/poa'

export const label = (text: string): Hex => keccak256(stringToBytes(text))

/** A new, migrated database for one test file. Test files run in parallel, so they never share one. */
export async function freshDatabase() {
  const name = `test_${randomUUID().replaceAll('-', '')}`
  const admin = postgres(BASE_URL, { max: 1, onnotice: () => {} })
  await admin.unsafe(`create database ${name}`)
  const url = new URL(BASE_URL)
  url.pathname = `/${name}`
  const db = await connect(url.toString())
  return {
    db,
    async drop() {
      await db.$client.end()
      await admin.unsafe(`drop database ${name}`)
      await admin.end()
    },
  }
}

export type ChainState = {
  /** Set it to make the contract disagree on the digest. */
  digest?: Hex
  /** Set it to make the next recordTransfer revert with this custom error. */
  revert?: string
  orgs?: Record<Address, Hex>
  roles?: Array<[Hex, Address]>
  packages?: Record<Hex, PackageView>
  jobs?: Record<Hex, JobView>
  transfers?: Array<{ record: TransferRecord; fromSig: Hex; toSig: Hex; notarySig: Hex }>
  closed?: Hex[]
}

/** Test notary: a public test key, never funded. */
export const NOTARY = privateKeyToAccount(label('poa-test/notary'))

const signedBy = async (digest: Hex, signature: Hex, account: Address) =>
  signature !== '0x' && (await recoverAddress({ hash: digest, signature })).toLowerCase() === account

/**
 * In-memory stand-in for the ProofOfAid contract. Tests set, and change, the state that they need.
 * recordTransfer checks the parts of the real contract that the API controls: chain position, signature slots
 * and the notary role. Then it moves the package as the contract does.
 */
export function fakeChain(state: ChainState = {}): Chain {
  const notary = NOTARY.address.toLowerCase() as Address
  return {
    orgOf: async (account) => state.orgs?.[account] ?? ZERO_HASH,
    hasRole: async (role, account) =>
      (role === ROLES.NOTARY && account === notary) || (state.roles ?? []).some(([r, a]) => r === role && a === account),
    getPackage: async (packageId) => state.packages?.[packageId] ?? packageView({ state: PackageState.NONE, custodian: ZERO_ADDRESS }),
    getJob: async (jobId) => state.jobs?.[jobId] ?? jobView({ state: JobState.NONE, kind: JobKind.NONE }),
    // The contract frees a leg when its auction expires or is cancelled, or when the winner renounces.
    jobOfLeg: async (packageId, leg) =>
      (Object.entries(state.jobs ?? {}).find(
        ([, job]) =>
          job.kind === JobKind.CUSTODY && job.packageId === packageId && job.leg === leg && !([JobState.EXPIRED, JobState.CANCELLED, JobState.ABANDONED] as number[]).includes(job.state),
      )?.[0] as Hex | undefined) ?? ZERO_HASH,
    hashTransferRecord: async (record) => state.digest ?? transferRecordDigest(DOMAIN, record),
    notary,
    signDigest: (digest) => NOTARY.sign({ hash: digest }),
    async submitTransfer(record, fromSig, toSig, notarySig) {
      const name = state.revert
      state.revert = undefined
      if (name) throw new ChainRevert(name)
      const pkg = state.packages![record.packageId]!
      const digest = transferRecordDigest(DOMAIN, record)
      if (record.seq !== pkg.seq + 1n) throw new ChainRevert('WrongSequence')
      if (record.prevHead !== pkg.head) throw new ChainRevert('WrongPrevHead')
      const moves = record.outcome === Outcome.ACCEPTED || record.outcome === Outcome.ACCEPTED_WITH_EXCEPTION
      const needsFrom = record.outcome !== Outcome.REJECTED
      const needsTo = record.outcome !== Outcome.INCIDENT_REPORTED
      if (needsFrom && !(await signedBy(digest, fromSig, record.from))) throw new ChainRevert(`BadSignature(${record.from})`)
      if (needsTo && !(await signedBy(digest, toSig, record.to))) throw new ChainRevert(`BadSignature(${record.to})`)
      if (!(await signedBy(digest, notarySig, notary))) throw new ChainRevert('BadSignature(notary)')
      state.packages![record.packageId] = {
        ...pkg,
        seq: record.seq,
        head: digest,
        contentsRoot: record.contentsRoot,
        custodian: moves ? record.to : pkg.custodian,
        activeJobId: moves ? record.jobId : pkg.activeJobId,
        state: moves && record.to === pkg.beneficiary ? PackageState.DELIVERED : pkg.state,
      }
      ;(state.transfers ??= []).push({ record, fromSig, toSig, notarySig })
      return keccak256(digest)
    },
    async closeAuction(jobId) {
      const job = state.jobs![jobId]!
      state.jobs![jobId] = { ...job, state: job.taker === ZERO_ADDRESS ? JobState.EXPIRED : JobState.AWARDED }
      ;(state.closed ??= []).push(jobId)
    },
    waitForTransfer: async () => ({ status: 'success', blockNumber: BigInt(100 + (state.transfers?.length ?? 0)), blockTimeSec: Math.floor(T0 / 1000) + 12 }),
  }
}


export const packageView = (fields: Partial<PackageView>): PackageView => ({
  custodian: ZERO_ADDRESS,
  seq: 0n,
  state: PackageState.IN_CUSTODY,
  head: label('head/0'),
  contentsRoot: label('contents/0'),
  beneficiary: ZERO_ADDRESS,
  receiptCommitment: ZERO_HASH,
  activeJobId: ZERO_HASH,
  verificationJobIds: [ZERO_HASH, ZERO_HASH],
  ...fields,
})

export const jobView = (fields: Partial<JobView>): JobView => ({
  packageId: ZERO_HASH,
  kind: JobKind.CUSTODY,
  state: JobState.AWARDED,
  leg: 1,
  ngo: ZERO_ADDRESS,
  termsHash: label('terms'),
  budget: 3_000_000_000_000_000n,
  requiredStake: 1_000_000_000_000_000n,
  biddingEnds: 0n,
  deadline: 0n,
  taker: ZERO_ADDRESS,
  takerOrg: ZERO_HASH,
  reward: 2_000_000_000_000_000n,
  incidentDeclared: false,
  frozenAmount: 0n,
  commitment: ZERO_HASH,
  ...fields,
})

export const CONTRACT: Address = '0x1111111111111111111111111111111111111111'
/** Start of the test clock: the real time, in whole seconds. The evidence store rejects retention dates in the past. */
export const T0 = Math.floor(Date.now() / 1000) * 1000

export const DOMAIN = poaDomain(31337, CONTRACT)
export const CONTEXT: DeviceContext = { platform: 'android', osVersion: '16', appVersion: '0.1.0', model: 'Pixel 9', connectivity: 'WIFI' }

/** Signs in through the API and returns the bearer token. */
export async function tokenFor(app: FastifyInstance, account: PrivateKeyAccount): Promise<string> {
  const challenge = await app.inject({ method: 'POST', url: '/auth/challenge', payload: { address: account.address } })
  const { message } = AuthChallengeResponse.parse(challenge.json())
  const session = await app.inject({
    method: 'POST',
    url: '/auth/session',
    payload: { message, signature: await account.signMessage({ message }) },
  })
  return AuthSessionResponse.parse(session.json()).token
}

/** A device certificate for `deviceKey`, signed by `account` with MetaMask semantics (EIP-712). */
export async function certify(account: PrivateKeyAccount, deviceKey: Uint8Array, domain = DOMAIN) {
  const message = {
    participant: account.address.toLowerCase() as Address,
    devicePublicKey: devicePublicKey(deviceKey),
    platform: 'android',
    attestationHash: ZERO_HASH,
    issuedAt: BigInt(T0 / 1000),
  }
  const signature = await account.signTypedData({ domain, types: deviceCertificateTypes, primaryType: 'DeviceCertificate', message })
  return { ...message, issuedAt: Number(message.issuedAt), signature }
}

// ─── A handover scenario: the sender holds PACKAGE; the receiver is a member of the winner of JOB_2.

export const PACKAGE = label('package/1')
export const JOB_1 = label('job/leg-1')
export const JOB_2 = label('job/leg-2')
export const RECEIVER_ORG = label('org/receiver')

export type Party = { account: PrivateKeyAccount; address: Address; deviceKey: Uint8Array; deviceId: Hex; token: string }

const S3 = {
  endpoint: process.env.S3_ENDPOINT || 'http://localhost:9000',
  region: process.env.S3_REGION || 'us-east-1',
  accessKeyId: process.env.S3_ACCESS_KEY || 'rustfsadmin',
  secretAccessKey: process.env.S3_SECRET_KEY || 'rustfsadmin',
}
export const s3 = new S3Client({
  endpoint: S3.endpoint,
  region: S3.region,
  forcePathStyle: true,
  credentials: { accessKeyId: S3.accessKeyId, secretAccessKey: S3.secretAccessKey },
})

/** A new bucket with Object Lock for one test file. */
export async function freshStore() {
  const store = createEvidenceStore({ ...S3, bucket: `test-${randomUUID()}` })
  await store.ensureBucket()
  return {
    store,
    // Test cleanup only: GOVERNANCE retention yields to the bypass header.
    async drop() {
      const Bucket = store.bucket
      const listing = await s3.send(new ListObjectVersionsCommand({ Bucket }))
      for (const entry of [...(listing.Versions ?? []), ...(listing.DeleteMarkers ?? [])]) {
        await s3.send(new DeleteObjectCommand({ Bucket, Key: entry.Key, VersionId: entry.VersionId, BypassGovernanceRetention: true }))
      }
      await s3.send(new DeleteBucketCommand({ Bucket }))
    },
  }
}

export async function scenario() {
  const database = await freshDatabase()
  const evidence = await freshStore()
  const masterKey = randomBytes(32)
  const clock = { now: T0 }
  const [sender, receiver, beneficiary, stranger] = Array.from({ length: 4 }, () => privateKeyToAccount(generatePrivateKey()))
  const lower = (account: PrivateKeyAccount) => account.address.toLowerCase() as Address
  const state: ChainState = {
    orgs: { [lower(receiver)]: RECEIVER_ORG },
    packages: {
      [PACKAGE]: packageView({ custodian: lower(sender), seq: 1n, activeJobId: JOB_1, beneficiary: lower(beneficiary) }),
    },
    jobs: {
      [JOB_2]: jobView({ packageId: PACKAGE, leg: 2, state: JobState.AWARDED, taker: lower(receiver), takerOrg: RECEIVER_ORG }),
    },
  }
  const chain = fakeChain(state)
  const app = buildApp({
    config: { chainId: 31337, contract: CONTRACT },
    now: () => clock.now,
    db: database.db,
    chain,
    evidence: { store: evidence.store, masterKey },
  })

  async function party(account: PrivateKeyAccount): Promise<Party> {
    const token = await tokenFor(app, account)
    const deviceKey = hexToBytes(generatePrivateKey())
    const certificate = await certify(account, deviceKey)
    const response = await app.inject({
      method: 'POST',
      url: '/devices',
      headers: { authorization: `Bearer ${token}` },
      payload: { certificate, context: CONTEXT },
    })
    if (response.statusCode !== 200) throw new Error(response.payload)
    return { account, address: lower(account), deviceKey, deviceId: deviceIdOf(certificate.devicePublicKey), token }
  }

  return {
    app,
    database,
    store: evidence.store,
    masterKey,
    clock,
    state,
    chain,
    drop: () => Promise.all([database.drop(), evidence.drop()]),
    sender: await party(sender),
    receiver: await party(receiver),
    beneficiary: await party(beneficiary),
    stranger: await party(stranger),
  }
}

export type Scenario = Awaited<ReturnType<typeof scenario>>

export const call = (s: Scenario, who: Party, method: 'GET' | 'POST', url: string, payload?: object) =>
  s.app.inject({ method, url, headers: { authorization: `Bearer ${who.token}` }, ...(payload ? { payload } : {}) })

export async function openSession(s: Scenario, fields: object = {}) {
  const payload = { packageId: PACKAGE, kind: 'HANDOVER', toJobId: JOB_2, deviceId: s.sender.deviceId, ...fields }
  const response = await call(s, s.sender, 'POST', '/sessions', payload)
  if (response.statusCode !== 200) throw new Error(response.payload)
  return OpenSessionResponse.parse(response.json())
}

export const here = (fields: Partial<Location> = {}): Location => ({
  latE7: 367_213_000,
  lonE7: -44_214_000,
  accuracyM: 8,
  source: 'FUSED',
  observedAt: T0,
  mocked: false,
  ...fields,
})

/** `scanner` reads the QR code of `owner` and posts the signed statement. */
export async function scan(
  s: Scenario,
  sessionId: string,
  scanner: Party,
  owner: Party,
  fields: { location?: Location | null; role?: 'SENDER' | 'RECEIVER'; nonce?: Hex; signer?: Party } = {},
) {
  const nonce = fields.nonce ?? NonceResponse.parse((await call(s, owner, 'GET', `/sessions/${sessionId}/nonce`)).json()).nonce
  const statement: PresenceStatement = {
    sessionId,
    method: 'QR',
    scannerRole: fields.role ?? (scanner === s.sender ? 'SENDER' : 'RECEIVER'),
    nonce,
    scannedAt: s.clock.now,
    location: fields.location === undefined ? here({ observedAt: s.clock.now }) : fields.location,
  }
  const signer = fields.signer ?? scanner
  const deviceSignature = signAsDevice(deviceMessage.presence(statement), signer.deviceKey)
  return call(s, scanner, 'POST', `/sessions/${sessionId}/presence`, { statement, deviceId: signer.deviceId, deviceSignature })
}

/** Uploads `bytes` as evidence of `session`, with metadata signed by the device of `who`. */
export async function upload(
  s: Scenario,
  who: Party,
  session: { sessionId: string; challenge: Hex },
  bytes: Uint8Array,
  options: { metadata?: Partial<EvidenceMetadata>; signer?: Party; tamper?: Partial<EvidenceMetadata> } = {},
) {
  const metadata: EvidenceMetadata = {
    evidenceId: randomUUID(),
    sessionId: session.sessionId,
    challenge: session.challenge,
    type: 'PHOTO',
    sha256: fileHash(bytes),
    sizeBytes: bytes.length,
    mime: 'image/jpeg',
    capturedAt: s.clock.now,
    location: here({ observedAt: s.clock.now }),
    ...options.metadata,
  }
  const signer = options.signer ?? who
  const form = new FormData()
  form.set('metadata', JSON.stringify({ ...metadata, ...options.tamper }))
  form.set('deviceId', signer.deviceId)
  form.set('deviceSignature', signAsDevice(deviceMessage.evidence(metadata), signer.deviceKey))
  form.set('file', new Blob([new Uint8Array(bytes)], { type: 'image/jpeg' }), 'photo.jpg')
  // The Fetch API serializes the form; inject sends the same bytes that a phone would send.
  const request = new Request('http://localhost/', { method: 'POST', body: form })
  return s.app.inject({
    method: 'POST',
    url: `/sessions/${session.sessionId}/evidence`,
    headers: { authorization: `Bearer ${who.token}`, 'content-type': request.headers.get('content-type')! },
    payload: Buffer.from(await request.arrayBuffer()),
  })
}

export const photo = (text: string) => new TextEncoder().encode(`photo: ${text} ${randomUUID()}`)

/** The package of the scenario: 5 food boxes and 2 hygiene kits. The chain holds its contents root. */
export const ITEMS = [
  { itemId: label('item/food-box'), description: 'Food box, 12 kg', salt: label('salt/food-box'), quantity: 5 },
  { itemId: label('item/hygiene-kit'), description: 'Hygiene kit', salt: label('salt/hygiene-kit'), quantity: 2 },
]
export const [FOOD, KITS] = ITEMS.map((item) => item.itemId) as [Hex, Hex]

export async function stock(s: Scenario, items = ITEMS) {
  await s.database.db.insert(packages).values({ packageId: PACKAGE, beneficiary: s.beneficiary.address })
  await s.database.db.insert(packageItems).values(items.map((item, position) => ({ packageId: PACKAGE, position, ...item })))
  s.state.packages![PACKAGE] = { ...s.state.packages![PACKAGE]!, contentsRoot: contentsRoot(items) }
}

/** Opens a handover session and completes the mutual QR scan: PRESENCE_OK at PL2. */
export async function presenceOk(s: Scenario, fields: object = {}) {
  const session = await openSession(s, fields)
  for (const [scanner, owner] of [[s.receiver, s.sender], [s.sender, s.receiver]] as const) {
    const response = await scan(s, session.sessionId, scanner, owner, { location: null })
    if (response.statusCode !== 200) throw new Error(response.payload)
  }
  return session
}

/** Signs the record as MetaMask does (EIP-712) and the digest with the device key, then posts both. */
export async function sign(s: Scenario, who: Party, role: 'SENDER' | 'RECEIVER' | 'REPORTER', response: ManifestResponse) {
  const participantSignature = await who.account.signTypedData({
    domain: response.domain,
    types: transferRecordTypes,
    primaryType: 'TransferRecord',
    message: recordFromJson(response.record),
  })
  return call(s, who, 'POST', `/sessions/${response.manifest.transfer.sessionId}/signatures`, {
    role,
    participantSignature,
    deviceId: who.deviceId,
    deviceSignature: signAsDevice(deviceMessage.approval(response.digest), who.deviceKey),
    viewedAt: s.clock.now - 2_000,
    signedAt: s.clock.now - 1_000,
  })
}

export async function manifestFor(s: Scenario, who: Party, sessionId: string) {
  const response = await call(s, who, 'GET', `/sessions/${sessionId}/manifest`)
  if (response.statusCode !== 200) throw new Error(response.payload)
  return ManifestResponse.parse(response.json())
}

/** Polls the session until the relay ends, as the app does. */
export async function settled(s: Scenario, who: Party, sessionId: string) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const status = SessionStatus.parse((await call(s, who, 'GET', `/sessions/${sessionId}`)).json())
    if (status.state === 'CONFIRMED' || status.state === 'FAILED') return status
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error('The relay did not end.')
}

export const terms = (kind: JobTerms['kind'], origin: string, destination: string): JobTerms => ({
  schema: TERMS_SCHEMA,
  kind,
  origin,
  destination,
  instructions: 'Keep the boxes dry. Photograph the label at each handover.',
})

/** The NGO publishes the terms off-chain; the contract keeps their hash. */
export async function publish(s: Scenario, jobId: Hex, leg: number, jobTerms: JobTerms, fields: Partial<JobView> = {}) {
  await s.database.db.insert(jobs).values({ jobId, packageId: PACKAGE, leg, terms: jobTerms })
  s.state.jobs![jobId] = jobView({ packageId: PACKAGE, leg, termsHash: hashJson(jobTerms), ...fields })
}
