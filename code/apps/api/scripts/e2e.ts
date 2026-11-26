// End-to-end run on Anvil: the real ProofOfAid contract, the API over HTTP, PostgreSQL and RustFS.
// Simulated phones: software P-256 device keys, and EIP-712 signatures from Anvil test keys, as MetaMask signs them.
// Needs: docker compose --profile local up -d --wait, then docker compose run --rm deploy.
// Scenario: auction → warehouse to carrier (clean) → carrier to distributor (exception, 4 of 5)
//           → arbiter decision → distributor to beneficiary (clean, payout) → audit bundle → replay → tamper.
import { createCipheriv, createDecipheriv, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3'
import {
  AuditBundle,
  AuthChallengeResponse,
  AuthSessionResponse,
  DecisionResponse,
  EvidenceUploadResponse,
  JobStateNames,
  ManifestResponse,
  NonceResponse,
  OpenSessionResponse,
  PresenceResponse,
  RegisterDeviceResponse,
  SessionStatus,
  ZERO_HASH,
  deviceCertificateTypes,
  deviceIdOf,
  deviceMessage,
  devicePublicKey,
  fileHash,
  hashJson,
  initialHead,
  poaDomain,
  proofOfAidAbi,
  recordFromJson,
  signAsDevice,
  transferRecordDigest,
  transferRecordTypes,
  type EvidenceMetadata,
  type Location,
  type PresenceStatement,
} from '@poa/protocol'
import { eq } from 'drizzle-orm'
import postgres from 'postgres'
import { createPublicClient, createTestClient, defineChain, formatEther, hexToBytes, http, toHex, type Address, type Hex } from 'viem'
import { mnemonicToAccount, type HDAccount } from 'viem/accounts'
import type { z } from 'zod'
import { buildApp } from '../src/app.ts'
import { closeExpiredAuctions } from '../src/auctions.ts'
import { ChainRevert, createChain } from '../src/chain.ts'
import { connect } from '../src/db/index.ts'
import { evidence, sessions } from '../src/db/schema.ts'
import { createEvidenceStore } from '../src/evidence.ts'
import { manifestViolations } from '../src/manifest.ts'
import { BIDDING_SECONDS, STAKE, seed, signer } from './seed.ts'

const RPC_URL = 'http://127.0.0.1:8545'
const CHAIN_ID = 31337
const MNEMONIC = 'test test test test test test test test test test test junk'
const DATABASE_URL = process.env.DATABASE_URL || 'postgres://poa:poa@localhost:5432/poa'
const S3 = {
  endpoint: process.env.S3_ENDPOINT || 'http://localhost:9000',
  region: process.env.S3_REGION || 'us-east-1',
  accessKeyId: process.env.S3_ACCESS_KEY || 'rustfsadmin',
  secretAccessKey: process.env.S3_SECRET_KEY || 'rustfsadmin',
  bucket: process.env.S3_BUCKET || 'evidence',
}
const OUT = new URL('../../../../.scratch/e2e/', import.meta.url)
const ETH = (wei: bigint) => `${formatEther(wei)} ETH`
const short = (hex: string) => `${hex.slice(0, 10)}…`

let step = 0
const done = (text: string) => console.log(`✓ ${++step}. ${text}`)
function check(ok: boolean, what: string): asserts ok {
  if (!ok) throw new Error(`✗ ${what}`)
}

// ─── Chain, accounts and the deployment of contracts/script/Deploy.s.sol

const deploymentFile = new URL('../../../contracts/deployments/31337.json', import.meta.url)
let deployment: { proofOfAid: Address; roles: { notary: Address; ngo: Address; arbiter: Address; identityAttester: Address } }
try {
  deployment = JSON.parse(readFileSync(deploymentFile, 'utf8'))
} catch {
  throw new Error('No local deployment. Run: docker compose --profile local up -d --wait && docker compose run --rm deploy')
}
const contract = deployment.proofOfAid.toLowerCase() as Address
const anvil = defineChain({
  id: CHAIN_ID,
  name: 'Anvil',
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: [RPC_URL] } },
})
const client = createPublicClient({ chain: anvil, transport: http(RPC_URL), pollingInterval: 100 })
const testClient = createTestClient({ chain: anvil, mode: 'anvil', transport: http(RPC_URL) })
check((await client.getChainId()) === CHAIN_ID, 'the local chain is Anvil (31337)')
check((await client.getCode({ address: contract })) !== undefined, `ProofOfAid is deployed at ${contract}`)

const hd = (index: number) => mnemonicToAccount(MNEMONIC, { addressIndex: index })
const accounts = {
  notary: hd(1),
  ngo: hd(2),
  arbiter: hd(3),
  attester: hd(4),
  warehouse: hd(5),
  carrierX: hd(6),
  carrierZ: hd(7),
  distributorD: hd(8),
  beneficiary: hd(9),
  driver: hd(10), // member of carrier X; no ETH needed: custodians sign data, not transactions
}
const lower = (account: HDAccount) => account.address.toLowerCase() as Address
check(deployment.roles.notary.toLowerCase() === lower(accounts.notary), 'the notary of the deployment is Anvil account 1')
const tx = (account: HDAccount) => signer(client, account, RPC_URL)
const read = <T>(functionName: string, args: readonly unknown[]) =>
  client.readContract({ address: contract, abi: proofOfAidAbi, functionName, args } as never) as Promise<T>
type JobView = { state: number; taker: Address; reward: bigint; frozenAmount: bigint }
const jobState = async (jobId: Hex) => JobStateNames[(await read<JobView>('getJob', [jobId])).state - 1]
const balanceOf = (account: HDAccount) => client.getBalance({ address: account.address })

// The API clock follows the chain clock: Anvil time jumps forward to close the auctions, and keeps the jump.
// A new block carries the current chain time; the latest block can be minutes old.
let offsetMs = 0
const now = () => Date.now() + offsetMs
async function syncClock() {
  await testClient.mine({ blocks: 1 })
  const block = await client.getBlock()
  offsetMs = Number(block.timestamp) * 1000 - Date.now()
}
await syncClock()

// ─── The API with a fresh database, the local evidence store and the notary key of the deployment

const admin = postgres(DATABASE_URL, { max: 1, onnotice: () => {} })
await admin.unsafe('drop database if exists poa_e2e with (force)')
await admin.unsafe('create database poa_e2e')
await admin.end()
const databaseUrl = new URL(DATABASE_URL)
databaseUrl.pathname = '/poa_e2e'
const db = await connect(databaseUrl.toString())
const store = createEvidenceStore(S3)
await store.ensureBucket()
const masterKey = randomBytes(32)
const deps = {
  config: { chainId: CHAIN_ID, contract },
  now,
  db,
  chain: createChain(RPC_URL, CHAIN_ID, contract, toHex(accounts.notary.getHdKey().privateKey!)),
  evidence: { store, masterKey },
}
const app = buildApp(deps)
const base = await app.listen({ host: '127.0.0.1', port: 0 })
console.log(`Trustify end-to-end run. Contract ${contract} on Anvil. API ${base}.`)

// ─── Simulated phones: sign-in (SIWE), device key and device certificate

type Phone = { name: string; account: HDAccount; address: Address; deviceKey: Uint8Array; deviceId: Hex; token: string }

async function api<T>(who: Phone | null, method: 'GET' | 'POST', path: string, body: unknown, schema: z.ZodType<T>): Promise<T> {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: { ...(who ? { authorization: `Bearer ${who.token}` } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const payload = await response.json()
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${JSON.stringify(payload)}`)
  return schema.parse(payload)
}

async function phone(name: string, account: HDAccount): Promise<Phone> {
  const { message } = await api(null, 'POST', '/auth/challenge', { address: account.address }, AuthChallengeResponse)
  const { token } = await api(null, 'POST', '/auth/session', { message, signature: await account.signMessage({ message }) }, AuthSessionResponse)
  const jwk = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ format: 'jwk' })
  const deviceKey = new Uint8Array(Buffer.from(jwk.d!, 'base64url'))
  const message712 = {
    participant: account.address.toLowerCase() as Address,
    devicePublicKey: devicePublicKey(deviceKey),
    platform: 'android',
    attestationHash: ZERO_HASH,
    issuedAt: BigInt(Math.floor(now() / 1000)),
  }
  const signature = await account.signTypedData({
    domain: poaDomain(CHAIN_ID, contract),
    types: deviceCertificateTypes,
    primaryType: 'DeviceCertificate',
    message: message712,
  })
  const who = { name, account, address: lower(account), deviceKey, deviceId: deviceIdOf(message712.devicePublicKey), token }
  const context = { platform: 'android', osVersion: '16', appVersion: '0.1.0', model: `Simulated phone (${name})`, connectivity: 'WIFI' }
  await api(who, 'POST', '/devices', { certificate: { ...message712, issuedAt: Number(message712.issuedAt), signature }, context }, RegisterDeviceResponse)
  return who
}

// Two phones a few metres apart, near the University of Málaga.
const here = (dLatE7 = 0): Location => ({ latE7: 367_213_000 + dLatE7, lonE7: -44_214_000, accuracyM: 8, source: 'FUSED', observedAt: now(), mocked: false })

async function scan(sessionId: string, scanner: Phone, scannerRole: 'SENDER' | 'RECEIVER', owner: Phone) {
  const { nonce } = await api(owner, 'GET', `/sessions/${sessionId}/nonce`, undefined, NonceResponse)
  const statement: PresenceStatement = { sessionId, method: 'QR', scannerRole, nonce, scannedAt: now(), location: here(scannerRole === 'SENDER' ? 40 : 0) }
  const deviceSignature = signAsDevice(deviceMessage.presence(statement), scanner.deviceKey)
  return api(scanner, 'POST', `/sessions/${sessionId}/presence`, { statement, deviceId: scanner.deviceId, deviceSignature }, PresenceResponse)
}

/** A photo taken in the app: SHA-256 of the original bytes, metadata signed by the device key. The bytes are simulated. */
async function photo(session: { sessionId: string; challenge: Hex }, who: Phone, caption: string) {
  const bytes = new TextEncoder().encode(`simulated photo: ${caption} (${randomUUID()})`)
  const metadata: EvidenceMetadata = {
    evidenceId: randomUUID(),
    sessionId: session.sessionId,
    challenge: session.challenge,
    type: 'PHOTO',
    sha256: fileHash(bytes),
    sizeBytes: bytes.length,
    mime: 'image/jpeg',
    capturedAt: now(),
    location: here(),
  }
  const form = new FormData()
  form.set('metadata', JSON.stringify(metadata))
  form.set('deviceId', who.deviceId)
  form.set('deviceSignature', signAsDevice(deviceMessage.evidence(metadata), who.deviceKey))
  form.set('file', new Blob([bytes], { type: 'image/jpeg' }), 'photo.jpg')
  const response = await fetch(`${base}/sessions/${session.sessionId}/evidence`, { method: 'POST', headers: { authorization: `Bearer ${who.token}` }, body: form })
  if (!response.ok) throw new Error(`evidence upload: ${response.status} ${await response.text()}`)
  return { evidenceId: metadata.evidenceId, receipt: EvidenceUploadResponse.parse(await response.json()).receipt }
}

/** What the app checks before it asks MetaMask to sign: it recomputes every hash from the manifest. */
function review(m: z.output<typeof ManifestResponse>) {
  check(hashJson(m.manifest) === m.manifestHash && m.record.manifestHash === m.manifestHash, 'the manifest hash recomputes')
  check(transferRecordDigest(m.domain, recordFromJson(m.record)) === m.digest, 'the digest recomputes')
  check(m.record.from === m.manifest.transfer.from && m.record.to === m.manifest.transfer.to, 'the record names the parties of the manifest')
}

async function signLink(who: Phone, role: 'SENDER' | 'RECEIVER', sessionId: string) {
  const m = await api(who, 'GET', `/sessions/${sessionId}/manifest`, undefined, ManifestResponse)
  review(m)
  const participantSignature = await who.account.signTypedData({
    domain: m.domain,
    types: transferRecordTypes,
    primaryType: 'TransferRecord',
    message: recordFromJson(m.record),
  })
  const deviceSignature = signAsDevice(deviceMessage.approval(m.digest), who.deviceKey)
  const body = { role, participantSignature, deviceId: who.deviceId, deviceSignature, viewedAt: now() - 1_500, signedAt: now() }
  await api(who, 'POST', `/sessions/${sessionId}/signatures`, body, SessionStatus)
  return m
}

async function confirmed(sessionId: string, who: Phone) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const status = await api(who, 'GET', `/sessions/${sessionId}`, undefined, SessionStatus)
    if (status.state === 'CONFIRMED') return status
    check(status.state !== 'FAILED', `the link is recorded: ${status.error?.message}`)
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error('✗ the link was not confirmed in time')
}

type LinkOptions = {
  sender: Phone
  receiver: Phone
  toJobId: Hex
  exception?: { received: Array<{ itemId: Hex; quantity: number }>; description: string }
}

/** One handover through the API: session, mutual QR with location, photos, decision, review, three signatures. */
async function handover({ sender, receiver, toJobId, exception }: LinkOptions) {
  const session = await api(sender, 'POST', '/sessions', { packageId, kind: 'HANDOVER', toJobId, deviceId: sender.deviceId }, OpenSessionResponse)
  await scan(session.sessionId, receiver, 'RECEIVER', sender) // binds the receiver
  const { level, locationStatus } = await scan(session.sessionId, sender, 'SENDER', receiver)
  const label = await photo(session, sender, 'package label at handover')
  let decision: object = { decision: 'ACCEPT', received: [], exception: null, rejection: null }
  if (exception) {
    const proof = await photo(session, receiver, 'empty slot of the fifth box')
    decision = {
      decision: 'ACCEPT_WITH_EXCEPTION',
      received: exception.received,
      exception: { reasonClass: 'MISSING', description: exception.description, notTaken: [], evidenceIds: [proof.evidenceId], affectedSeq: null },
      rejection: null,
    }
  }
  await api(receiver, 'POST', `/sessions/${session.sessionId}/decision`, decision, DecisionResponse)
  if (exception) {
    const position = { position: 'CONTESTED', statement: 'Five boxes were loaded at the warehouse.', evidenceIds: [label.evidenceId] }
    await api(sender, 'POST', `/sessions/${session.sessionId}/sender-position`, position, SessionStatus)
  }
  const m = await signLink(sender, 'SENDER', session.sessionId)
  await signLink(receiver, 'RECEIVER', session.sessionId)
  const status = await confirmed(session.sessionId, sender)
  return { sessionId: session.sessionId, level, locationStatus, txHash: status.txHash!, digest: m.digest }
}

// ─── 1. Seed: organizations, members, package, auctions

const seeded = await seed(
  db,
  client,
  contract,
  {
    attester: tx(accounts.attester),
    ngo: tx(accounts.ngo),
    carrierX: tx(accounts.carrierX),
    carrierZ: tx(accounts.carrierZ),
    distributorD: tx(accounts.distributorD),
    warehouse: lower(accounts.warehouse),
    driver: lower(accounts.driver),
    beneficiary: lower(accounts.beneficiary),
  },
  Math.floor(now() / 1000),
)
const { packageId } = seeded
const [job1, job2] = seeded.jobIds as [Hex, Hex]
const [food, kits] = seeded.items
done(`Seed: package ${short(packageId)} with 5 food boxes and 2 hygiene kits at the NGO warehouse; two auctions of 0.003 ETH, stake 0.001 ETH.`)

// ─── 2. Reverse auctions

const bid = (who: HDAccount, jobId: Hex, amount: bigint) => tx(who).write({ address: contract, abi: proofOfAidAbi, functionName: 'placeBid', args: [jobId, amount], value: STAKE })
await bid(accounts.carrierZ, job1, 2_800_000_000_000_000n)
const zBefore = await balanceOf(accounts.carrierZ)
await bid(accounts.carrierX, job1, 2_500_000_000_000_000n)
check((await balanceOf(accounts.carrierZ)) === zBefore + STAKE, 'the outbid carrier Z gets its stake back')
await bid(accounts.distributorD, job2, 2_000_000_000_000_000n)
await testClient.increaseTime({ seconds: BIDDING_SECONDS + 1 })
await syncClock()
await closeExpiredAuctions(deps, console)
check((await jobState(job1)) === 'AWARDED' && (await jobState(job2)) === 'AWARDED', 'the relayer closed both auctions')
check((await read<JobView>('getJob', [job1])).taker === accounts.carrierX.address, 'carrier X wins leg 1')
done('Auctions: carrier X wins leg 1 at 0.0025 ETH; carrier Z was outbid and got its stake back. Distributor D wins leg 2 at 0.002 ETH.')

const warehouse = await phone('warehouse', accounts.warehouse)
const driver = await phone('driver of carrier X', accounts.driver)
const distributor = await phone('distributor D', accounts.distributorD)
const beneficiary = await phone('beneficiary', accounts.beneficiary)
type PackageView = { custodian: Address; seq: bigint; state: number; head: Hex; contentsRoot: Hex }
const pkg = () => read<PackageView>('getPackage', [packageId])

// ─── 3. Warehouse → carrier X, clean

const link1 = await handover({ sender: warehouse, receiver: driver, toJobId: job1 })
check((await pkg()).custodian === accounts.driver.address, 'the driver of carrier X holds the package')
check((await jobState(job1)) === 'IN_PROGRESS', 'leg 1 is in progress')
done(`Link 1, warehouse → carrier X: ACCEPTED at ${link1.level} (location ${link1.locationStatus}); sender, receiver and notary signed. Tx ${short(link1.txHash)}.`)

// Replay: the same record with the same signatures, sent again.
const [first] = await db.select().from(sessions).where(eq(sessions.sessionId, link1.sessionId))
const byRole = (role: string) => first!.finalization!.approvals.find((a) => a.role === role)!.participantSignature
const replay = await deps.chain
  .submitTransfer(recordFromJson(first!.manifest!.record), byRole('SENDER'), byRole('RECEIVER'), first!.finalization!.notarySignature)
  .catch((error: unknown) => error)
check(replay instanceof ChainRevert && replay.errorName === 'ChallengeUsed', 'the contract refuses a replayed record')
done('Replay: the contract refuses the same record again with ChallengeUsed.')

// ─── 4. Carrier X → distributor D, exception: 4 of 5 food boxes

const xBefore = await balanceOf(accounts.carrierX)
const link2 = await handover({
  sender: driver,
  receiver: distributor,
  toJobId: job2,
  exception: {
    received: [
      { itemId: food!.itemId, quantity: 4 },
      { itemId: kits!.itemId, quantity: 2 },
    ],
    description: 'One food box is missing at handover.',
  },
})
const leg1 = await read<JobView>('getJob', [job1])
check((await jobState(job1)) === 'DISPUTED', 'leg 1 is disputed')
check(leg1.frozenAmount === 2_500_000_000_000_000n + STAKE, 'bid and stake of leg 1 are frozen')
check((await balanceOf(accounts.carrierX)) === xBefore, 'carrier X is not paid')
check((await pkg()).custodian === accounts.distributorD.address, 'the package keeps moving: distributor D holds it')
done(`Link 2, carrier X → distributor D: ACCEPTED_WITH_EXCEPTION, 4 of 5 food boxes, sender contests. The package moves on; ${ETH(leg1.frozenAmount)} of leg 1 freezes.`)

// ─── 5. The arbiter decides: the bid to carrier X, the stake to the NGO

await tx(accounts.arbiter).write({ address: contract, abi: proofOfAidAbi, functionName: 'resolveDispute', args: [job1, 2_500_000_000_000_000n] })
check((await jobState(job1)) === 'RESOLVED', 'leg 1 is resolved')
check((await balanceOf(accounts.carrierX)) === xBefore + 2_500_000_000_000_000n, 'carrier X receives the amount that the arbiter assigned')
done('Arbiter: leg 1 RESOLVED; carrier X receives 0.0025 ETH, the NGO the 0.001 ETH stake.')

// ─── 6. Distributor D → beneficiary, clean: the payout of leg 2 in the same transaction

const dBefore = await balanceOf(accounts.distributorD)
const link3 = await handover({ sender: distributor, receiver: beneficiary, toJobId: ZERO_HASH })
check((await jobState(job2)) === 'COMPLETED', 'leg 2 is completed')
check((await balanceOf(accounts.distributorD)) === dBefore + 2_000_000_000_000_000n + STAKE, 'distributor D receives bid and stake')
check((await pkg()).state === 2, 'the package is DELIVERED')
done(`Link 3, distributor D → beneficiary: ACCEPTED. The package is DELIVERED; distributor D receives ${ETH(2_000_000_000_000_000n + STAKE)} (bid + stake). Tx ${short(link3.txHash)}.`)

// ─── 7. Audit bundle: rebuild the chain from head_0 and check every manifest and photo

const ngo = await phone('NGO', accounts.ngo)
const bundle = await api(ngo, 'GET', `/packages/${packageId}/audit-bundle`, undefined, AuditBundle)
mkdirSync(new URL('evidence/', OUT), { recursive: true })
writeFileSync(new URL('audit-bundle.json', OUT), `${JSON.stringify(bundle, null, 2)}\n`)
const download = async (sha256: Hex, versionId?: string) => {
  const query = versionId ? `?versionId=${encodeURIComponent(versionId)}` : ''
  const response = await fetch(`${base}/evidence/${sha256}${query}`, { headers: { authorization: `Bearer ${ngo.token}` } })
  return { status: response.status, bytes: new Uint8Array(await response.arrayBuffer()) }
}
let head = initialHead(packageId, seeded.root, lower(accounts.warehouse))
let root = seeded.root
let photos = 0
for (const { record, manifest, finalization } of bundle.links) {
  check(record.prevHead === head, `link ${record.seq} chains to the previous head`)
  const digest = transferRecordDigest(poaDomain(CHAIN_ID, contract), recordFromJson(record))
  check(digest === finalization.digest && hashJson(manifest) === record.manifestHash, `link ${record.seq}: digest and manifest hash`)
  check((await manifestViolations(manifest, root)).length === 0, `link ${record.seq}: manifest invariants`)
  for (const item of manifest.evidence.items) {
    const file = await download(item.metadata.sha256)
    check(file.status === 200 && fileHash(file.bytes) === item.metadata.sha256, `link ${record.seq}: photo ${item.metadata.evidenceId}`)
    writeFileSync(new URL(`evidence/${item.metadata.sha256}.jpg`, OUT), file.bytes)
    photos++
  }
  head = digest
  root = record.contentsRoot
}
check(head === (await pkg()).head, 'the last digest is the head on the contract')
done(`Audit bundle: ${bundle.links.length} links chain from head_0 to the on-chain head; manifests and ${photos} photos match. Saved to .scratch/e2e/.`)

// ─── 8. Tamper: an insider stores a new version of a photo of link 2

const target = bundle.links[1]!.manifest.storage.receipts.at(-1)!
const [row] = await db.select().from(evidence).where(eq(evidence.sha256, target.sha256))
const aad = hexToBytes(target.sha256)
const wrapped = Buffer.from(row!.wrappedKey, 'base64')
const unwrap = createDecipheriv('aes-256-gcm', masterKey, wrapped.subarray(0, 12)).setAAD(aad)
unwrap.setAuthTag(wrapped.subarray(wrapped.length - 16))
const dataKey = Buffer.concat([unwrap.update(wrapped.subarray(12, wrapped.length - 16)), unwrap.final()])
const iv = randomBytes(12)
const cipher = createCipheriv('aes-256-gcm', dataKey, iv).setAAD(aad)
const staged = Buffer.concat([iv, cipher.update(new TextEncoder().encode('a staged photo')), cipher.final(), cipher.getAuthTag()])
const s3 = new S3Client({ endpoint: S3.endpoint, region: S3.region, forcePathStyle: true, credentials: { accessKeyId: S3.accessKeyId, secretAccessKey: S3.secretAccessKey } })
await s3.send(new PutObjectCommand({ Bucket: S3.bucket, Key: target.objectKey, Body: staged }))
const served = await download(target.sha256)
check(served.status === 200 && fileHash(served.bytes) !== target.sha256, 'the API serves the new version')
console.log(`  ✗ link 2, photo ${short(target.sha256)}: the served bytes no longer match the hash committed on-chain. Tampering detected.`)
const kept = await download(target.sha256, target.versionId)
check(fileHash(kept.bytes) === target.sha256, 'the original version stays readable')
done(`Tamper: a new version of a stored photo fails the hash check; the original stays readable by version id ${short(target.versionId)}.`)

await app.close()
await db.$client.end()
console.log(`All checks passed. Package ${packageId}.`)
