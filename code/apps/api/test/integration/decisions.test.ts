import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import { ApiError, DecisionResponse, EvidenceUploadResponse, SessionStatus, ZERO_HASH, contentsRoot } from '@poa/protocol'
import {
  FOOD,
  ITEMS,
  KITS,
  PACKAGE,
  T0,
  call,
  openSession,
  photo,
  presenceOk,
  scan,
  scenario,
  stock,
  upload,
  type Party,
  type Scenario,
} from './support.ts'

let s: Scenario

before(async () => {
  s = await scenario()
  await stock(s)
})
after(() => s.drop())
beforeEach(() => {
  s.clock.now = T0
})

const errorCode = (payload: string) => ApiError.parse(JSON.parse(payload)).error.code
const decide = (who: Party, sessionId: string, payload: object) => call(s, who, 'POST', `/sessions/${sessionId}/decision`, payload)
const position = (who: Party, sessionId: string, payload: object) =>
  call(s, who, 'POST', `/sessions/${sessionId}/sender-position`, payload)

const BEFORE = contentsRoot(ITEMS)
const FOUR_OF_FIVE = [
  { itemId: FOOD, quantity: 4 },
  { itemId: KITS, quantity: 2 },
]
const AFTER = contentsRoot(ITEMS.map((item) => ({ ...item, quantity: item.itemId === FOOD ? 4 : 2 })))
const accept = { decision: 'ACCEPT', received: [], exception: null, rejection: null }
const missing = (evidenceIds: string[], notTaken: string[] = []) => ({
  reasonClass: 'MISSING',
  description: 'One food box is missing at handover.',
  notTaken,
  evidenceIds,
  affectedSeq: null,
})

async function evidenceOf(who: Party, session: { sessionId: string; challenge: `0x${string}` }) {
  const response = await upload(s, who, session, photo('empty slot'))
  assert.equal(response.statusCode, 200, response.payload)
  const { receipt } = EvidenceUploadResponse.parse(response.json())
  return (await s.database.db.query.evidence.findFirst({ where: (e, { eq }) => eq(e.sha256, receipt.sha256) }))!.evidenceId
}

test('a clean acceptance after PL2 is ready to sign with the same contents root', async () => {
  const { sessionId } = await presenceOk(s)
  const response = await decide(s.receiver, sessionId, accept)
  assert.equal(response.statusCode, 200, response.payload)
  assert.deepEqual(DecisionResponse.parse(response.json()), { state: 'READY_TO_SIGN', contentsRootAfter: BEFORE })
})

test('a decision needs PL2 first', async () => {
  const { sessionId } = await openSession(s)
  await scan(s, sessionId, s.receiver, s.sender, { location: null })
  const response = await decide(s.receiver, sessionId, accept)
  assert.equal(response.statusCode, 422)
  assert.equal(errorCode(response.payload), 'PROXIMITY_INSUFFICIENT')
})

test('only the receiver decides a handover, once', async () => {
  const { sessionId } = await presenceOk(s)
  assert.equal((await decide(s.sender, sessionId, accept)).statusCode, 403)
  assert.equal((await decide(s.receiver, sessionId, accept)).statusCode, 200)
  const again = await decide(s.receiver, sessionId, accept)
  assert.equal(again.statusCode, 409)
  assert.equal(errorCode(again.payload), 'INVALID_STATE')
})

test('an exception moves the baseline to the received quantities and waits for the sender', async () => {
  const session = await presenceOk(s)
  const evidenceId = await evidenceOf(s.receiver, session)
  const response = await decide(s.receiver, session.sessionId, {
    decision: 'ACCEPT_WITH_EXCEPTION',
    received: FOUR_OF_FIVE,
    exception: missing([evidenceId]),
    rejection: null,
  })
  assert.equal(response.statusCode, 200, response.payload)
  assert.deepEqual(DecisionResponse.parse(response.json()), { state: 'DECIDED', contentsRootAfter: AFTER })

  // The receiver cannot answer for the sender. The sender contests with its own evidence.
  assert.equal((await position(s.receiver, session.sessionId, { position: 'ACKNOWLEDGED', statement: '', evidenceIds: [] })).statusCode, 403)
  const own = await evidenceOf(s.sender, session)
  const reply = await position(s.sender, session.sessionId, { position: 'CONTESTED', statement: 'Five boxes were loaded.', evidenceIds: [own] })
  assert.equal(reply.statusCode, 200, reply.payload)
  const status = SessionStatus.parse(reply.json())
  assert.equal(status.state, 'READY_TO_SIGN')
  assert.equal(status.decision, 'ACCEPT_WITH_EXCEPTION')
})

test('exception evidence must be stored in this session first', async () => {
  const { sessionId } = await presenceOk(s)
  const response = await decide(s.receiver, sessionId, {
    decision: 'ACCEPT_WITH_EXCEPTION',
    received: FOUR_OF_FIVE,
    exception: missing(['00000000-0000-4000-8000-00000000abcd']),
    rejection: null,
  })
  assert.equal(response.statusCode, 422)
  assert.equal(errorCode(response.payload), 'EVIDENCE_MISSING')
})

test('received quantities list every item once, never above the baseline; items not taken are received as zero', async () => {
  const { sessionId } = await presenceOk(s)
  const exception = (received: object[], notTaken: string[] = []) => ({
    decision: 'ACCEPT_WITH_EXCEPTION',
    received,
    exception: missing([], notTaken),
    rejection: null,
  })
  for (const payload of [
    exception([{ itemId: FOOD, quantity: 4 }]),
    exception([...FOUR_OF_FIVE, { itemId: KITS, quantity: 2 }]),
    exception([{ itemId: FOOD, quantity: 6 }, { itemId: KITS, quantity: 2 }]),
    exception([{ itemId: FOOD, quantity: 4 }, { itemId: ZERO_HASH, quantity: 2 }]),
    exception(FOUR_OF_FIVE, [KITS]),
  ]) {
    const response = await decide(s.receiver, sessionId, payload)
    assert.equal(response.statusCode, 400, JSON.stringify(payload))
    assert.equal(errorCode(response.payload), 'VALIDATION_FAILED')
  }
  const partial = await decide(s.receiver, sessionId, exception([{ itemId: FOOD, quantity: 5 }, { itemId: KITS, quantity: 0 }], [KITS]))
  assert.equal(partial.statusCode, 200, partial.payload)
})

test('each decision carries exactly its own details', async () => {
  const { sessionId } = await presenceOk(s)
  const rejection = { reasonClass: 'DAMAGED', description: 'Water damage.', evidenceIds: [] }
  for (const payload of [
    { ...accept, exception: missing([]) },
    { ...accept, received: FOUR_OF_FIVE },
    { decision: 'REJECT', received: [], exception: null, rejection: null },
    { decision: 'ACCEPT_WITH_EXCEPTION', received: FOUR_OF_FIVE, exception: null, rejection: null },
    { decision: 'REPORT_INCIDENT', received: FOUR_OF_FIVE, exception: missing([]), rejection: null },
  ]) {
    const response = await decide(s.receiver, sessionId, payload)
    assert.equal(response.statusCode, 400, JSON.stringify(payload))
  }
  const rejected = await decide(s.receiver, sessionId, { decision: 'REJECT', received: [], exception: null, rejection })
  assert.deepEqual(DecisionResponse.parse(rejected.json()), { state: 'READY_TO_SIGN', contentsRootAfter: BEFORE })
})

test('the custodian reports an incident without presence; the baseline drops', async () => {
  const session = await openSession(s, { kind: 'INCIDENT_REPORT', toJobId: ZERO_HASH })
  const evidenceId = await evidenceOf(s.sender, session)
  const report = { decision: 'REPORT_INCIDENT', received: FOUR_OF_FIVE, exception: missing([evidenceId]), rejection: null }
  assert.equal((await decide(s.receiver, session.sessionId, report)).statusCode, 403)
  const response = await decide(s.sender, session.sessionId, report)
  assert.equal(response.statusCode, 200, response.payload)
  assert.deepEqual(DecisionResponse.parse(response.json()), { state: 'READY_TO_SIGN', contentsRootAfter: AFTER })
})

test('a report cites only an earlier link of the package', async () => {
  const session = await openSession(s, { kind: 'INCIDENT_REPORT', toJobId: ZERO_HASH })
  const report = (affectedSeq: number) => ({
    decision: 'REPORT_INCIDENT',
    received: FOUR_OF_FIVE,
    exception: { ...missing([]), affectedSeq },
    rejection: null,
  })
  assert.equal((await decide(s.sender, session.sessionId, report(2))).statusCode, 400)
  assert.equal((await decide(s.sender, session.sessionId, report(1))).statusCode, 200)
})

test('the decision is recorded in the session log', async () => {
  const { sessionId } = await presenceOk(s)
  await decide(s.receiver, sessionId, accept)
  const events = await s.database.db.query.sessionLog.findMany({ where: (log, { eq }) => eq(log.sessionId, sessionId) })
  assert.ok(events.some((event) => event.event === 'DECISION_RECORDED'))
  assert.equal(PACKAGE, (await s.database.db.query.sessions.findFirst({ where: (x, { eq }) => eq(x.sessionId, sessionId) }))!.packageId)
})
