import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { ApiError, FinalizationRecord, SessionStatus, ZERO_HASH, contentsRoot } from '@poa/protocol'
import { recoverAddress } from 'viem'
import { packageContents } from '../../src/decisions.ts'
import {
  FOOD,
  ITEMS,
  KITS,
  NOTARY,
  PACKAGE,
  T0,
  call,
  manifestFor,
  openSession,
  presenceOk,
  scenario,
  settled,
  sign,
  stock,
  type Party,
  type Scenario,
} from './support.ts'

let s: Scenario

// Each test starts from a fresh scenario: a confirmed link moves the package on the fake contract.
beforeEach(async () => {
  s = await scenario()
  await stock(s)
  s.clock.now = T0
})

const errorCode = (payload: string) => ApiError.parse(JSON.parse(payload)).error.code
const decide = (who: Party, sessionId: string, payload: object) => call(s, who, 'POST', `/sessions/${sessionId}/decision`, payload)
const accept = { decision: 'ACCEPT', received: [], exception: null, rejection: null }

async function readyToSign(decision: object = accept) {
  const session = await presenceOk(s)
  assert.equal((await decide(s.receiver, session.sessionId, decision)).statusCode, 200)
  return manifestFor(s, s.sender, session.sessionId)
}

test('both signatures and the notary record a clean handover on the contract', async (t) => {
  t.after(() => s.drop())
  const response = await readyToSign()
  const sessionId = response.manifest.transfer.sessionId

  const first = await sign(s, s.sender, 'SENDER', response)
  assert.equal(first.statusCode, 200, first.payload)
  assert.deepEqual(SessionStatus.parse(first.json()).signedBy, ['SENDER'])
  assert.equal(SessionStatus.parse(first.json()).state, 'READY_TO_SIGN')

  const second = await sign(s, s.receiver, 'RECEIVER', response)
  assert.equal(second.statusCode, 200, second.payload)
  const status = await settled(s, s.receiver, sessionId)
  assert.equal(status.state, 'CONFIRMED')
  assert.deepEqual(status.signedBy, ['SENDER', 'RECEIVER'])
  assert.ok(status.txHash)

  // The relayer put each signature in its slot; the contract moved the package.
  const [transfer] = s.state.transfers!
  assert.deepEqual(transfer!.record.seq, 2n)
  assert.equal((await recoverAddress({ hash: response.digest, signature: transfer!.notarySig })).toLowerCase(), NOTARY.address.toLowerCase())
  assert.equal(s.state.packages![PACKAGE]!.custodian, s.receiver.address)
  assert.equal(s.state.packages![PACKAGE]!.head, response.digest)

  // The finalization record keeps what each participant saw and when.
  const row = await s.database.db.query.sessions.findFirst({ where: (x, { eq }) => eq(x.sessionId, sessionId) })
  const finalization = FinalizationRecord.parse(row!.finalization)
  assert.equal(finalization.digest, response.digest)
  assert.equal(finalization.txHash, status.txHash)
  assert.deepEqual(finalization.approvals.map((a) => [a.role, a.address]), [
    ['SENDER', s.sender.address],
    ['RECEIVER', s.receiver.address],
  ])
})

test('a signature must come from the participant, over this digest, with its session device', async (t) => {
  t.after(() => s.drop())
  const response = await readyToSign()
  const other = { ...response, digest: ZERO_HASH, record: { ...response.record, deadline: response.record.deadline + 1 } }

  const wrongRecord = await sign(s, s.sender, 'SENDER', other)
  assert.equal(wrongRecord.statusCode, 422)
  assert.equal(errorCode(wrongRecord.payload), 'SIGNATURE_INVALID')
  const wrongRole = await sign(s, s.receiver, 'SENDER', response)
  assert.equal(wrongRole.statusCode, 403)
  const stranger = await sign(s, s.stranger, 'RECEIVER', response)
  assert.equal(stranger.statusCode, 403)
})

test('each role signs once, and only after the manifest exists', async (t) => {
  t.after(() => s.drop())
  const early = await presenceOk(s)
  await decide(s.receiver, early.sessionId, accept)
  const noManifest = await call(s, s.sender, 'POST', `/sessions/${early.sessionId}/signatures`, {
    role: 'SENDER',
    participantSignature: `0x${'11'.repeat(65)}`,
    deviceId: s.sender.deviceId,
    deviceSignature: `0x${'11'.repeat(64)}`,
    viewedAt: T0,
    signedAt: T0,
  })
  assert.equal(noManifest.statusCode, 409)

  const response = await manifestFor(s, s.sender, early.sessionId)
  assert.equal((await sign(s, s.sender, 'SENDER', response)).statusCode, 200)
  const twice = await sign(s, s.sender, 'SENDER', response)
  assert.equal(twice.statusCode, 409)
  assert.equal(errorCode(twice.payload), 'INVALID_STATE')
})

test('a rejection needs only the receiver; custody stays', async (t) => {
  t.after(() => s.drop())
  const response = await readyToSign({
    decision: 'REJECT',
    received: [],
    exception: null,
    rejection: { reasonClass: 'DAMAGED', description: 'Soaked boxes.', evidenceIds: [] },
  })
  assert.equal((await sign(s, s.sender, 'SENDER', response)).statusCode, 409)
  await sign(s, s.receiver, 'RECEIVER', response)
  assert.equal((await settled(s, s.receiver, response.manifest.transfer.sessionId)).state, 'CONFIRMED')
  assert.equal(s.state.transfers![0]!.fromSig, '0x')
  assert.equal(s.state.packages![PACKAGE]!.custodian, s.sender.address)
})

test('an incident report needs only the custodian; the new baseline reaches the database', async (t) => {
  t.after(() => s.drop())
  const session = await openSession(s, { kind: 'INCIDENT_REPORT', toJobId: ZERO_HASH })
  const received = [
    { itemId: FOOD, quantity: 3 },
    { itemId: KITS, quantity: 2 },
  ]
  await decide(s.sender, session.sessionId, {
    decision: 'REPORT_INCIDENT',
    received,
    exception: { reasonClass: 'DAMAGED', description: 'Two boxes crushed.', notTaken: [], evidenceIds: [], affectedSeq: null },
    rejection: null,
  })
  const response = await manifestFor(s, s.sender, session.sessionId)
  await sign(s, s.sender, 'REPORTER', response)
  assert.equal((await settled(s, s.sender, session.sessionId)).state, 'CONFIRMED')
  assert.equal(s.state.transfers![0]!.toSig, '0x')

  const baseline = await packageContents(s.database.db, PACKAGE)
  assert.deepEqual(baseline.map((item) => item.quantity), [3, 2])
  assert.equal(contentsRoot(baseline), s.state.packages![PACKAGE]!.contentsRoot)
  assert.notEqual(contentsRoot(baseline), contentsRoot(ITEMS))
})

test('a revert fails the session with the custom error of the contract', async (t) => {
  t.after(() => s.drop())
  const response = await readyToSign()
  s.state.revert = 'UnauthorizedReceiver'
  await sign(s, s.sender, 'SENDER', response)
  await sign(s, s.receiver, 'RECEIVER', response)
  const status = await settled(s, s.sender, response.manifest.transfer.sessionId)
  assert.equal(status.state, 'FAILED')
  assert.deepEqual(status.error, { code: 'CHAIN_REVERTED', message: 'UnauthorizedReceiver' })
  assert.equal(s.state.packages![PACKAGE]!.custodian, s.sender.address)
})
