import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import {
  ApiError,
  EvidenceUploadResponse,
  ManifestResponse,
  Outcome,
  ZERO_HASH,
  hashJson,
  recordFromJson,
  transferRecordDigest,
} from '@poa/protocol'
import { manifestViolations } from '../../src/manifest.ts'
import {
  FOOD,
  JOB_1,
  JOB_2,
  KITS,
  PACKAGE,
  RECEIVER_ORG,
  T0,
  call,
  label,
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
  s.state.digest = undefined
})

const errorCode = (payload: string) => ApiError.parse(JSON.parse(payload)).error.code
const decide = (who: Party, sessionId: string, payload: object) => call(s, who, 'POST', `/sessions/${sessionId}/decision`, payload)
const accept = { decision: 'ACCEPT', received: [], exception: null, rejection: null }

async function manifestOf(sessionId: string, who: Party = s.sender) {
  const response = await call(s, who, 'GET', `/sessions/${sessionId}/manifest`)
  assert.equal(response.statusCode, 200, response.payload)
  return ManifestResponse.parse(response.json())
}

/** The checks that each app runs before it asks MetaMask to sign. */
function recompute({ manifest, manifestHash, record, domain, digest }: ManifestResponse) {
  assert.equal(hashJson(manifest), manifestHash)
  assert.equal(record.manifestHash, manifestHash)
  assert.equal(transferRecordDigest(domain, recordFromJson(record)), digest)
}

test('a clean handover: the record chains to the contract head and both participants get the same bytes', async () => {
  const session = await presenceOk(s)
  s.clock.now = T0 + 30_000
  assert.equal((await decide(s.receiver, session.sessionId, accept)).statusCode, 200)
  s.clock.now = T0 + 40_000
  const response = await manifestOf(session.sessionId)
  recompute(response)

  const { manifest, record } = response
  const pkg = s.state.packages![PACKAGE]!
  assert.deepEqual(
    { seq: record.seq, prevHead: record.prevHead, from: record.from, to: record.to, jobId: record.jobId, outcome: record.outcome },
    { seq: 2, prevHead: pkg.head, from: s.sender.address, to: s.receiver.address, jobId: JOB_2, outcome: Outcome.ACCEPTED },
  )
  assert.equal(record.contentsRoot, pkg.contentsRoot)
  assert.equal(record.challenge, session.challenge)
  assert.equal(record.deadline, Math.floor((T0 + 40_000) / 1000) + 3_600)
  assert.deepEqual(manifest.job, { completedJobId: JOB_1, startedJobId: JOB_2 })
  assert.equal(manifest.transfer.kind, 'HANDOVER')
  assert.deepEqual(
    manifest.participants.map((p) => [p.role, p.address, p.orgId]),
    [
      ['SENDER', s.sender.address, ZERO_HASH],
      ['RECEIVER', s.receiver.address, RECEIVER_ORG],
    ],
  )
  assert.equal(manifest.proximity.level, 'PL2')
  assert.deepEqual(
    manifest.clock.milestones.map((m) => m.name),
    ['SESSION_OPENED', 'PROXIMITY_VERIFIED', 'DECISION_RECORDED', 'MANIFEST_ISSUED'],
  )
  assert.deepEqual(await manifestViolations(manifest, pkg.contentsRoot), [])

  // Composed once: the receiver, later, gets the same record and digest.
  s.clock.now = T0 + 90_000
  assert.deepEqual(await manifestOf(session.sessionId, s.receiver), response)
})

test('an exception: 4 of 5 received, with evidence, the sender position and a new baseline', async () => {
  const session = await presenceOk(s)
  const stored = EvidenceUploadResponse.parse((await upload(s, s.receiver, session, photo('empty slot'))).json())
  const evidenceId = (await s.database.db.query.evidence.findFirst({ where: (e, { eq }) => eq(e.sha256, stored.receipt.sha256) }))!.evidenceId
  const exception = { reasonClass: 'MISSING', description: 'One box is missing.', notTaken: [], evidenceIds: [evidenceId], affectedSeq: null }
  await decide(s.receiver, session.sessionId, {
    decision: 'ACCEPT_WITH_EXCEPTION',
    received: [
      { itemId: FOOD, quantity: 4 },
      { itemId: KITS, quantity: 2 },
    ],
    exception,
    rejection: null,
  })
  const senderPosition = { position: 'CONTESTED', statement: 'Five boxes were loaded.', evidenceIds: [] }
  assert.equal((await call(s, s.sender, 'POST', `/sessions/${session.sessionId}/sender-position`, senderPosition)).statusCode, 200)

  const response = await manifestOf(session.sessionId, s.receiver)
  recompute(response)
  const { manifest, record } = response
  assert.equal(record.outcome, Outcome.ACCEPTED_WITH_EXCEPTION)
  assert.equal(record.contentsRoot, manifest.package.contentsRootAfter)
  assert.notEqual(manifest.package.contentsRootAfter, manifest.package.contentsRootBefore)
  assert.deepEqual(
    manifest.contents.map((c) => [c.declaredQuantity, c.receivedQuantity]),
    [
      [5, 4],
      [2, 2],
    ],
  )
  assert.deepEqual(manifest.exception, exception)
  assert.deepEqual(manifest.senderPosition, senderPosition)
  assert.deepEqual(manifest.storage.receipts, [stored.receipt])
  assert.equal(record.evidenceRoot, manifest.evidence.root)
  assert.notEqual(record.evidenceRoot, ZERO_HASH)
  assert.deepEqual(await manifestViolations(manifest, s.state.packages![PACKAGE]!.contentsRoot), [])
})

test('an incident report: the custodian alone, custody stays, no job starts', async () => {
  const session = await openSession(s, { kind: 'INCIDENT_REPORT', toJobId: ZERO_HASH })
  await decide(s.sender, session.sessionId, {
    decision: 'REPORT_INCIDENT',
    received: [
      { itemId: FOOD, quantity: 3 },
      { itemId: KITS, quantity: 2 },
    ],
    exception: { reasonClass: 'DAMAGED', description: 'Two boxes crushed.', notTaken: [], evidenceIds: [], affectedSeq: null },
    rejection: null,
  })
  const response = await manifestOf(session.sessionId)
  recompute(response)
  const { manifest, record } = response
  assert.deepEqual([record.from, record.to, record.jobId, record.outcome], [s.sender.address, s.sender.address, ZERO_HASH, Outcome.INCIDENT_REPORTED])
  assert.deepEqual(manifest.job, { completedJobId: ZERO_HASH, startedJobId: ZERO_HASH })
  assert.equal(manifest.transfer.kind, 'INCIDENT_REPORT')
  assert.deepEqual(manifest.participants.map((p) => p.role), ['REPORTER'])
  assert.deepEqual([manifest.proximity.level, manifest.proximity.signals], ['PL0', []])
})

test('a final delivery starts no job', async () => {
  const session = await openSession(s, { toJobId: ZERO_HASH })
  await scan(s, session.sessionId, s.beneficiary, s.sender, { location: null })
  await scan(s, session.sessionId, s.sender, s.beneficiary, { location: null })
  await decide(s.beneficiary, session.sessionId, accept)
  const { manifest, record } = await manifestOf(session.sessionId, s.beneficiary)
  assert.equal(manifest.transfer.kind, 'FINAL_DELIVERY')
  assert.equal(record.jobId, ZERO_HASH)
  assert.equal(record.to, s.beneficiary.address)
})

test('no manifest before the session is ready to sign', async () => {
  const session = await presenceOk(s)
  const response = await call(s, s.sender, 'GET', `/sessions/${session.sessionId}/manifest`)
  assert.equal(response.statusCode, 409)
  assert.equal(errorCode(response.payload), 'INVALID_STATE')
})

test('no manifest when the contract computes another digest', async () => {
  const session = await presenceOk(s)
  await decide(s.receiver, session.sessionId, accept)
  s.state.digest = label('another domain')
  const response = await call(s, s.sender, 'GET', `/sessions/${session.sessionId}/manifest`)
  assert.equal(response.statusCode, 409)
  assert.match(ApiError.parse(response.json()).error.message, /another digest/)
})
