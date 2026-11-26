import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import { ApiError, EvidenceUploadResponse, SessionContext, ZERO_HASH } from '@poa/protocol'
import { FOOD, ITEMS, JOB_2, KITS, PACKAGE, T0, call, openSession, photo, presenceOk, scan, scenario, stock, upload, type Scenario } from './support.ts'

// GET /sessions/:id/context: the receiver needs the challenge to sign its evidence and the baseline to count;
// the sender needs the exception before it answers. Contents are restricted: participants only.

let s: Scenario

before(async () => {
  s = await scenario()
  await stock(s)
})
after(() => s.drop())
beforeEach(() => {
  s.clock.now = T0
})

const context = (who: Scenario['sender'], sessionId: string) => call(s, who, 'GET', `/sessions/${sessionId}/context`)
const errorCode = (payload: string) => ApiError.parse(JSON.parse(payload)).error.code
const BASELINE = ITEMS.map(({ itemId, description, quantity }) => ({ itemId, description, declaredQuantity: quantity }))

test('the receiver reads the challenge and the baseline once its first scan binds it', async () => {
  const opened = await openSession(s)
  assert.equal((await context(s.receiver, opened.sessionId)).statusCode, 403, 'not a participant before the scan')

  const scanned = await scan(s, opened.sessionId, s.receiver, s.sender, { location: null })
  assert.equal(scanned.statusCode, 200, scanned.payload)
  const response = await context(s.receiver, opened.sessionId)
  assert.equal(response.statusCode, 200, response.payload)
  const read = SessionContext.parse(response.json())
  assert.equal(read.role, 'RECEIVER')
  assert.equal(read.from, s.sender.address)
  assert.equal(read.to, s.receiver.address)
  assert.equal(read.toJobId, JOB_2)
  assert.equal(read.packageId, PACKAGE)
  assert.deepEqual(read.challenge, { value: opened.challenge, issuedAt: T0, expiresAt: opened.expiresAt })
  assert.deepEqual(read.contents, BASELINE)
  assert.equal(read.decision, null)

  // The receiver signs its evidence with that challenge: the upload is accepted.
  const stored = await upload(s, s.receiver, { sessionId: opened.sessionId, challenge: read.challenge.value }, photo('label'))
  assert.equal(stored.statusCode, 200, stored.payload)
  EvidenceUploadResponse.parse(stored.json())
})

test('the sender reads the exception before it answers it; strangers read nothing', async () => {
  const session = await presenceOk(s)
  const upload1 = await upload(s, s.receiver, session, photo('empty slot'))
  const { receipt } = EvidenceUploadResponse.parse(upload1.json())
  const evidenceId = (await s.database.db.query.evidence.findFirst({ where: (e, { eq }) => eq(e.sha256, receipt.sha256) }))!.evidenceId
  const decision = {
    decision: 'ACCEPT_WITH_EXCEPTION',
    received: [
      { itemId: FOOD, quantity: 4 },
      { itemId: KITS, quantity: 2 },
    ],
    exception: { reasonClass: 'MISSING', description: 'One food box is missing.', notTaken: [], evidenceIds: [evidenceId], affectedSeq: null },
    rejection: null,
  }
  assert.equal((await call(s, s.receiver, 'POST', `/sessions/${session.sessionId}/decision`, decision)).statusCode, 200)

  const read = SessionContext.parse((await context(s.sender, session.sessionId)).json())
  assert.equal(read.role, 'SENDER')
  assert.deepEqual(read.decision, decision, 'the recorded decision, without server fields')
  assert.deepEqual(read.contents, BASELINE, 'the baseline changes only when the link is on-chain')
  assert.equal(read.senderPosition, null)

  const denied = await context(s.stranger, session.sessionId)
  assert.equal(denied.statusCode, 403)
  assert.equal(errorCode(denied.payload), 'FORBIDDEN')
})

test('an incident report names the custodian as reporter, sender and receiver', async () => {
  const { sessionId } = await openSession(s, { kind: 'INCIDENT_REPORT', toJobId: ZERO_HASH })
  const read = SessionContext.parse((await context(s.sender, sessionId)).json())
  assert.equal(read.role, 'REPORTER')
  assert.equal(read.from, s.sender.address)
  assert.equal(read.to, s.sender.address)
  assert.equal(read.toJobId, ZERO_HASH)
})
