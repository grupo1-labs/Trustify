import assert from 'node:assert/strict'
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { after, before, test } from 'node:test'
import { PutObjectCommand } from '@aws-sdk/client-s3'
import {
  AUDIT_BUNDLE_SCHEMA,
  ApiError,
  AuditBundle,
  EvidenceUploadResponse,
  ROLES,
  fileHash,
  hashJson,
  recordFromJson,
  transferRecordDigest,
  type StorageReceipt,
} from '@poa/protocol'
import { sql } from 'drizzle-orm'
import { hexToBytes } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import {
  CONTRACT,
  DOMAIN,
  FOOD,
  KITS,
  PACKAGE,
  call,
  manifestFor,
  photo,
  presenceOk,
  s3,
  scenario,
  settled,
  sign,
  stock,
  tokenFor,
  upload,
  type Scenario,
} from './support.ts'

let s: Scenario
let receipt: StorageReceipt
let original: Uint8Array
let ngoToken: string

before(async () => {
  s = await scenario()
  await stock(s)
  const ngo = privateKeyToAccount(generatePrivateKey())
  s.state.roles = [[ROLES.NGO, ngo.address.toLowerCase() as `0x${string}`]]
  ngoToken = await tokenFor(s.app, ngo)

  // One confirmed link with an exception and one photo.
  const session = await presenceOk(s)
  original = photo('empty slot')
  receipt = EvidenceUploadResponse.parse((await upload(s, s.receiver, session, original)).json()).receipt
  const evidenceId = (await s.database.db.query.evidence.findFirst({ where: (e, { eq }) => eq(e.sha256, receipt.sha256) }))!.evidenceId
  await call(s, s.receiver, 'POST', `/sessions/${session.sessionId}/decision`, {
    decision: 'ACCEPT_WITH_EXCEPTION',
    received: [
      { itemId: FOOD, quantity: 4 },
      { itemId: KITS, quantity: 2 },
    ],
    exception: { reasonClass: 'MISSING', description: 'One box is missing.', notTaken: [], evidenceIds: [evidenceId], affectedSeq: null },
    rejection: null,
  })
  await call(s, s.sender, 'POST', `/sessions/${session.sessionId}/sender-position`, { position: 'CONTESTED', statement: 'Five boxes.', evidenceIds: [] })
  const manifest = await manifestFor(s, s.sender, session.sessionId)
  await sign(s, s.sender, 'SENDER', manifest)
  await sign(s, s.receiver, 'RECEIVER', manifest)
  assert.equal((await settled(s, s.sender, session.sessionId)).state, 'CONFIRMED')
})
after(() => s.drop())

const download = (token: string, query = '') =>
  s.app.inject({ method: 'GET', url: `/evidence/${receipt.sha256}${query}`, headers: { authorization: `Bearer ${token}` } })
const errorCode = (payload: string) => ApiError.parse(JSON.parse(payload)).error.code
const accessRows = () => s.database.db.execute(sql`select address, sha256, version_id from evidence_access_log order by id`)

test('the audit bundle holds the record, the manifest and the finalization of each confirmed link', async () => {
  const response = await call(s, s.receiver, 'GET', `/packages/${PACKAGE}/audit-bundle`)
  assert.equal(response.statusCode, 200, response.payload)
  const bundle = AuditBundle.parse(response.json())
  assert.deepEqual([bundle.schema, bundle.chainId, bundle.contract, bundle.packageId], [AUDIT_BUNDLE_SCHEMA, 31337, CONTRACT, PACKAGE])
  assert.equal(bundle.links.length, 1)
  const [link] = bundle.links
  assert.equal(hashJson(link!.manifest), link!.record.manifestHash)
  assert.equal(transferRecordDigest(DOMAIN, recordFromJson(link!.record)), link!.finalization.digest)
  assert.equal(link!.manifest.transfer.outcome, 'ACCEPTED_WITH_EXCEPTION')
  assert.deepEqual(link!.manifest.storage.receipts, [receipt])
  assert.deepEqual(link!.finalization.approvals.map((a) => a.role), ['SENDER', 'RECEIVER'])
})

test('the NGO reads the audit bundle; an account outside the package cannot', async () => {
  assert.equal((await s.app.inject({ method: 'GET', url: `/packages/${PACKAGE}/audit-bundle`, headers: { authorization: `Bearer ${ngoToken}` } })).statusCode, 200)
  const response = await call(s, s.stranger, 'GET', `/packages/${PACKAGE}/audit-bundle`)
  assert.equal(response.statusCode, 403)
})

test('a participant downloads the original bytes, and the download enters the access log', async () => {
  const response = await download(s.sender.token)
  assert.equal(response.statusCode, 200)
  assert.equal(response.headers['content-type'], 'image/jpeg')
  assert.deepEqual(new Uint8Array(response.rawPayload), original)
  const rows = await accessRows()
  assert.deepEqual(rows.at(-1), { address: s.sender.address, sha256: receipt.sha256, version_id: receipt.versionId })
})

test('an account outside the package cannot download; an unknown file is NOT_FOUND', async () => {
  const before = (await accessRows()).length
  assert.equal((await download(s.stranger.token)).statusCode, 403)
  assert.equal((await accessRows()).length, before)
  const unknown = await call(s, s.sender, 'GET', `/evidence/${fileHash(new Uint8Array([7]))}`)
  assert.equal(unknown.statusCode, 404)
})

test('the access log refuses updates and deletes', async () => {
  const appendOnly = (error: { cause?: Error }) => /evidence_access_log is append-only/.test(error.cause?.message ?? '')
  await assert.rejects(s.database.db.execute(sql`update evidence_access_log set at = 0`), appendOnly)
  await assert.rejects(s.database.db.execute(sql`delete from evidence_access_log`), appendOnly)
})

test('tamper: a new version changes what the API serves; the original stays readable by its version id', async () => {
  // An insider with the master key re-encrypts another photo under the same data key and uploads a new version.
  const [row] = await s.database.db.execute(sql`select wrapped_key from evidence where sha256 = ${receipt.sha256}`)
  const wrapped = Buffer.from(row!.wrapped_key as string, 'base64')
  const aad = hexToBytes(receipt.sha256)
  const unwrap = createDecipheriv('aes-256-gcm', s.masterKey, wrapped.subarray(0, 12)).setAAD(aad)
  unwrap.setAuthTag(wrapped.subarray(wrapped.length - 16))
  const dataKey = Buffer.concat([unwrap.update(wrapped.subarray(12, wrapped.length - 16)), unwrap.final()])
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', dataKey, iv).setAAD(aad)
  const forged = photo('a staged photo')
  const body = Buffer.concat([iv, cipher.update(forged), cipher.final(), cipher.getAuthTag()])
  await s3.send(new PutObjectCommand({ Bucket: s.store.bucket, Key: receipt.objectKey, Body: body }))

  const latest = await download(s.receiver.token)
  assert.equal(latest.statusCode, 200)
  assert.notEqual(fileHash(new Uint8Array(latest.rawPayload)), receipt.sha256)
  const kept = await download(s.receiver.token, `?versionId=${encodeURIComponent(receipt.versionId)}`)
  assert.deepEqual(new Uint8Array(kept.rawPayload), original)

  // An outsider without the keys can only upload bytes that do not decrypt.
  await s3.send(new PutObjectCommand({ Bucket: s.store.bucket, Key: receipt.objectKey, Body: Buffer.from('not a ciphertext') }))
  const garbage = await download(s.receiver.token)
  assert.equal(garbage.statusCode, 422)
  assert.equal(errorCode(garbage.payload), 'HASH_MISMATCH')
})
