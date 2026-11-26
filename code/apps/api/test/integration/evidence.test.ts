import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import { GetObjectRetentionCommand } from '@aws-sdk/client-s3'
import { ApiError, EvidenceUploadResponse, SessionStatus, fileHash } from '@poa/protocol'
import { eq, sql } from 'drizzle-orm'
import { sha256 } from 'viem'
import { evidence } from '../../src/db/schema.ts'
import { openFile } from '../../src/evidence.ts'
import { T0, call, openSession, photo, s3, scan, scenario, upload, type Scenario } from './support.ts'

let s: Scenario

before(async () => {
  s = await scenario()
})
after(() => s.drop())
beforeEach(() => {
  s.clock.now = T0
})

const errorCode = (payload: string) => ApiError.parse(JSON.parse(payload)).error.code

/** Opens a handover session and binds the receiver with one scan. */
async function started() {
  const session = await openSession(s)
  const bound = await scan(s, session.sessionId, s.receiver, s.sender)
  assert.equal(bound.statusCode, 200, bound.payload)
  return session
}

test('the API encrypts the file, stores it under retention and returns a storage receipt', async () => {
  const session = await started()
  const bytes = photo('four boxes')
  s.clock.now = T0 + 5_000
  const response = await upload(s, s.receiver, session, bytes)
  assert.equal(response.statusCode, 200, response.payload)
  const { receipt } = EvidenceUploadResponse.parse(response.json())

  assert.equal(receipt.sha256, fileHash(bytes))
  assert.equal(receipt.objectKey, `sha256/${fileHash(bytes).slice(2)}`)
  assert.equal(receipt.storedAt, T0 + 5_000)
  assert.equal(receipt.retainUntil, receipt.storedAt + 86_400_000)

  // The store holds only the ciphertext. The wrapped data key in the database opens it.
  const { body: stored } = await s.store.get(receipt.objectKey, receipt.versionId)
  assert.equal(sha256(stored), receipt.ciphertextSha256)
  assert.equal(stored.includes(Buffer.from(bytes)), false)
  const [row] = await s.database.db.select().from(evidence).where(eq(evidence.sha256, receipt.sha256))
  const wrappedKey = Buffer.from(row!.wrappedKey, 'base64')
  assert.deepEqual(openFile({ ciphertext: stored, wrappedKey }, receipt.sha256, s.masterKey), Buffer.from(bytes))

  const retention = await s3.send(new GetObjectRetentionCommand({ Bucket: s.store.bucket, Key: receipt.objectKey, VersionId: receipt.versionId }))
  assert.equal(retention.Retention?.Mode, 'GOVERNANCE')
})

test('the sender uploads with its own device before presence; the session counts the evidence', async () => {
  const session = await openSession(s)
  assert.equal((await upload(s, s.sender, session, photo('label'))).statusCode, 200)
  const status = SessionStatus.parse((await call(s, s.sender, 'GET', `/sessions/${session.sessionId}`)).json())
  assert.equal(status.evidenceCount, 1)
})

test('bytes that differ from the signed hash or size are a HASH_MISMATCH', async () => {
  const session = await started()
  for (const metadata of [{ sha256: fileHash(photo('other')) }, { sizeBytes: 1 }]) {
    const response = await upload(s, s.receiver, session, photo('boxes'), { metadata })
    assert.equal(response.statusCode, 422)
    assert.equal(errorCode(response.payload), 'HASH_MISMATCH')
  }
})

test('metadata must carry this session and its challenge', async () => {
  const session = await started()
  const other = { sessionId: '00000000-0000-4000-8000-000000000001' }
  for (const metadata of [other, { challenge: `0x${'00'.repeat(32)}` as const }]) {
    const response = await upload(s, s.receiver, session, photo('boxes'), { metadata })
    assert.equal(response.statusCode, 400)
  }
})

test('the device of the caller must sign the metadata as uploaded', async () => {
  const session = await started()
  const foreign = await upload(s, s.receiver, session, photo('boxes'), { signer: s.stranger })
  assert.equal(foreign.statusCode, 403)
  const tampered = await upload(s, s.receiver, session, photo('boxes'), { tamper: { mime: 'image/png' } })
  assert.equal(tampered.statusCode, 422)
  assert.equal(errorCode(tampered.payload), 'SIGNATURE_INVALID')
})

test('a file hash is stored once', async () => {
  const session = await started()
  const bytes = photo('same photo')
  assert.equal((await upload(s, s.receiver, session, bytes)).statusCode, 200)
  const again = await upload(s, s.receiver, session, bytes)
  assert.equal(again.statusCode, 409)
  assert.equal(errorCode(again.payload), 'INVALID_STATE')
})

test('only participants upload evidence', async () => {
  const session = await started()
  assert.equal((await upload(s, s.stranger, session, photo('boxes'))).statusCode, 403)
})

test('each stored file adds an EVIDENCE_STORED milestone to the session log', async () => {
  const session = await started()
  await upload(s, s.receiver, session, photo('one'))
  await upload(s, s.receiver, session, photo('two'))
  const rows = await s.database.db.execute(
    sql`select count(*)::int as n from session_log where session_id = ${session.sessionId} and event = 'EVIDENCE_STORED'`,
  )
  assert.equal(rows[0]!.n, 2)
})
