import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ZERO_HASH } from '@poa/protocol'
import type { Hex } from 'viem'
import { ApiRequestError, DEVICE_NOT_CERTIFIED, isDeviceNotCertified } from '../src/core/api-client.ts'
import { deviceKeyFromSecret, generateDeviceSecret } from '../src/core/device-key.ts'
import {
  buildDecision,
  buildSenderPosition,
  evidenceIdsFor,
  expectationsFor,
  joinByQr,
  openSession,
  readSessionQr,
  sendPresence,
  signReviewedRecord,
  submitSignature,
} from '../src/core/flows.ts'
import { reviewManifest } from '../src/core/review.ts'
import { sessionStage, type LocalSession } from '../src/core/session-state.ts'
import { BLOCK_MS, PEER_DELAY_MS, fixtures, mockPhone } from './helpers.ts'

// End-to-end flows of the handoff "Definition of done", run against the SIMULATED API.
// They call the same use cases as the screens.

const [LEG_1, LEG_2] = fixtures.jobs.jobs.map((j: { jobId: Hex }) => j.jobId) as Hex[]
const PACKAGE = fixtures.manifestResponse.manifest.package.packageId as Hex

type Phone = Awaited<ReturnType<typeof mockPhone>>

async function reviewAndSign(phone: Phone, session: LocalSession) {
  const raw = await phone.api.getManifestRaw(session.sessionId)
  const review = await reviewManifest(raw, expectationsFor(session, phone.signer.address, phone.target), phone.now())
  assert.deepEqual(
    review.checks.filter((c) => !c.passed).map((c) => `${c.id}: ${c.detail}`),
    [],
  )
  const pending = await signReviewedRecord(phone.signer, phone.key, review, phone.now(), phone.now)
  const status = await submitSignature(phone.api, session, phone.key, pending)
  assert.ok(status.signedBy.includes(session.role))
  return review
}

async function waitForChain(phone: Phone, session: LocalSession) {
  phone.advance(PEER_DELAY_MS)
  let status = await phone.api.getSession(session.sessionId)
  assert.equal(status.state, 'SUBMITTED')
  assert.equal(sessionStage(session, status), 'wait-signatures')
  phone.advance(BLOCK_MS)
  status = await phone.api.getSession(session.sessionId)
  assert.equal(status.state, 'CONFIRMED')
  assert.match(status.txHash ?? '', /^0x[0-9a-f]{64}$/)
  return status
}

/** Sender side of a handover up to the receiver's decision. */
async function handOver(phone: Phone) {
  const session = await openSession(phone.api, { packageId: PACKAGE, kind: 'HANDOVER', toJobId: LEG_2, deviceId: phone.key.deviceId }, phone.now())
  assert.equal(session.role, 'SENDER')
  const mine = await phone.api.getNonce(session.sessionId)
  assert.equal(mine.expiresAt - mine.issuedAt, 15_000)

  phone.advance(PEER_DELAY_MS)
  let status = await phone.api.getSession(session.sessionId)
  assert.equal(status.proximity?.level, 'PL1', 'the simulated receiver scanned this phone')

  const peerText = await phone.mock.peerQrText(session.sessionId)
  assert.ok(peerText)
  const read = readSessionQr(peerText, session.sessionId, [mine.nonce])
  assert.ok('nonce' in read)
  const presence = await sendPresence(phone.api, phone.key, {
    sessionId: session.sessionId,
    scannerRole: 'SENDER',
    nonce: read.nonce,
    location: null,
    scannedAt: phone.now(),
  })
  assert.deepEqual(presence, { accepted: true, level: 'PL2', locationStatus: 'UNAVAILABLE' })
  session.scannedPeer = true

  await phone.photo(session)
  phone.advance(PEER_DELAY_MS)
  status = await phone.api.getSession(session.sessionId)
  const context = await phone.api.getSessionContext(session.sessionId)
  session.seenDecision = context.decision
  return { session, status, context }
}

test('sender: a handover with an exception (4 of 5) moves custody and freezes the leg', async () => {
  const phone = await mockPhone('carrier')
  const mine = await phone.api.listJobs({ mine: 'true' })
  assert.deepEqual(
    mine.jobs.map((j) => [j.jobId, j.state]),
    [[LEG_1, 'IN_PROGRESS']],
  )

  const { session, status, context } = await handOver(phone)
  assert.equal(status.state, 'DECIDED')
  assert.equal(sessionStage(session, status), 'position')
  assert.equal(context.decision?.exception?.reasonClass, 'MISSING')
  assert.deepEqual(
    context.decision?.received.map((r) => r.quantity),
    [4, 2],
  )

  const photo = await phone.photo(session, 'POSITION')
  session.senderPosition = buildSenderPosition('CONTESTED', 'Five boxes were loaded at the warehouse.', evidenceIdsFor(session, ['POSITION']))
  assert.deepEqual(session.senderPosition.evidenceIds, [photo])
  const after = await phone.api.postSenderPosition(session.sessionId, session.senderPosition)
  assert.equal(after.state, 'READY_TO_SIGN')

  const review = await reviewAndSign(phone, session)
  assert.equal(review.summary?.outcome, 'ACCEPTED_WITH_EXCEPTION')
  await waitForChain(phone, session)

  const timeline = await phone.api.getPackage(PACKAGE)
  const link = timeline.links[timeline.links.length - 1]
  assert.equal(link.seq, 2)
  assert.equal(link.outcome, 'ACCEPTED_WITH_EXCEPTION')
  assert.deepEqual(link.exception, { reasonClass: 'MISSING', declared: 7, received: 6 })
  assert.equal(timeline.custodian, fixtures.manifestResponse.manifest.transfer.to)
  assert.equal(timeline.head, review.response?.digest, 'the new head is the digest this phone signed')

  const leg1 = (await phone.api.listJobs({ mine: 'true' })).jobs.find((j) => j.jobId === LEG_1)
  assert.equal(leg1?.state, 'DISPUTED')
  assert.equal(leg1?.frozenWei, '3000000000000000', 'winning bid 0.002 ETH + stake 0.001 ETH')
})

test('sender: a clean handover completes the leg (payout of bid and stake)', async () => {
  const phone = await mockPhone('carrier', { counterpartDecision: 'ACCEPT' })
  const { session, status } = await handOver(phone)
  assert.equal(status.state, 'READY_TO_SIGN')
  assert.equal(sessionStage(session, status), 'review')
  const review = await reviewAndSign(phone, session)
  assert.equal(review.summary?.outcome, 'ACCEPTED')
  await waitForChain(phone, session)
  const jobs = (await phone.api.listJobs({})).jobs
  assert.equal(jobs.find((j) => j.jobId === LEG_1)?.state, 'COMPLETED')
  assert.equal(jobs.find((j) => j.jobId === LEG_2)?.state, 'IN_PROGRESS')
})

test('the app refuses to sign when the API tampers with the manifest', async () => {
  const phone = await mockPhone('carrier', { counterpartDecision: 'ACCEPT', tamperManifest: true })
  const { session } = await handOver(phone)
  const raw = await phone.api.getManifestRaw(session.sessionId)
  const review = await reviewManifest(raw, expectationsFor(session, phone.signer.address, phone.target), phone.now())
  assert.equal(review.ok, false)
  assert.equal(review.checks.find((c) => c.id === 'manifestHash')?.passed, false)
  await assert.rejects(signReviewedRecord(phone.signer, phone.key, review, phone.now(), phone.now), /does not sign/)

  phone.settings.tamperManifest = false
  await reviewAndSign(phone, session)
})

test('receiver and reporter: receive with an exception, then report an incident that joins the timeline', async () => {
  const phone = await mockPhone('distributor', { counterpartPosition: 'ACKNOWLEDGED' })
  const offers = await phone.mock.incomingHandovers()
  assert.deepEqual(
    offers.map((o) => o.packageId),
    [PACKAGE],
  )

  const qr = await phone.mock.startIncomingHandover(PACKAGE)
  const joined = await joinByQr(phone.api, phone.key, qr, null, phone.now())
  const session = joined.session
  assert.equal(joined.presence.level, 'PL1')
  assert.equal(joined.context.contents.length, 2)
  assert.equal(session.challenge, joined.context.challenge.value)

  const mine = await phone.api.getNonce(session.sessionId)
  assert.ok(mine.nonce)
  phone.advance(PEER_DELAY_MS)
  let status = await phone.api.getSession(session.sessionId)
  assert.equal(status.state, 'PRESENCE_OK')
  assert.equal(sessionStage(session, status), 'decide')

  const photo = await phone.photo(session, 'EXCEPTION')
  const [food, kits] = joined.context.contents
  session.decision = buildDecision(joined.context.contents, {
    decision: 'ACCEPT_WITH_EXCEPTION',
    counts: { [food.itemId]: food.declaredQuantity - 1, [kits.itemId]: kits.declaredQuantity },
    reasonClass: 'MISSING',
    description: 'One food box is missing.',
    notTaken: [],
    evidenceIds: [photo],
    affectedSeq: null,
  })
  const decided = await phone.api.postDecision(session.sessionId, session.decision)
  assert.equal(decided.state, 'DECIDED')
  status = await phone.api.getSession(session.sessionId)
  assert.equal(sessionStage(session, status), 'wait-position')

  phone.advance(PEER_DELAY_MS)
  status = await phone.api.getSession(session.sessionId)
  assert.equal(status.state, 'READY_TO_SIGN')
  const review = await reviewAndSign(phone, session)
  assert.equal(review.summary?.senderPosition?.position, 'ACKNOWLEDGED')
  await waitForChain(phone, session)
  assert.equal((await phone.api.getPackage(PACKAGE)).custodian, phone.signer.address)

  // Incident report on the leg of this phone.
  const report = await openSession(phone.api, { packageId: PACKAGE, kind: 'INCIDENT_REPORT', toJobId: ZERO_HASH, deviceId: phone.key.deviceId }, phone.now())
  assert.equal(report.role, 'REPORTER')
  assert.equal(sessionStage(report, await phone.api.getSession(report.sessionId)), 'decide')
  await assert.rejects(phone.api.getNonce(report.sessionId), /Incident reports use no QR code/)
  const damage = await phone.photo(report, 'INCIDENT')
  const context = await phone.api.getSessionContext(report.sessionId)
  report.decision = buildDecision(context.contents, {
    decision: 'REPORT_INCIDENT',
    counts: Object.fromEntries(context.contents.map((c, i) => [c.itemId, i === 0 ? c.declaredQuantity - 1 : c.declaredQuantity])),
    reasonClass: 'DAMAGED',
    description: 'One box was crushed during transport.',
    notTaken: [],
    evidenceIds: [damage],
    affectedSeq: null,
  })
  assert.equal((await phone.api.postDecision(report.sessionId, report.decision)).state, 'READY_TO_SIGN')
  const reportReview = await reviewAndSign(phone, report)
  assert.equal(reportReview.summary?.kind, 'INCIDENT_REPORT')
  phone.advance(BLOCK_MS)
  assert.equal((await phone.api.getSession(report.sessionId)).state, 'CONFIRMED')

  const timeline = await phone.api.getPackage(PACKAGE)
  assert.deepEqual(
    timeline.links.map((l) => l.outcome),
    ['ACCEPTED', 'ACCEPTED_WITH_EXCEPTION', 'INCIDENT_REPORTED'],
  )
  assert.deepEqual(timeline.links[2].exception, { reasonClass: 'DAMAGED', declared: 6, received: 5 })
  assert.equal(timeline.custodian, phone.signer.address, 'an incident report keeps custody')
})

test('the API refuses a decision before the phones scan each other', async () => {
  const phone = await mockPhone('distributor')
  const qr = await phone.mock.startIncomingHandover(PACKAGE)
  const { session } = await joinByQr(phone.api, phone.key, qr, null, phone.now())
  await assert.rejects(phone.api.postDecision(session.sessionId, buildDecision([], { decision: 'ACCEPT' })), /PL2 is required/)
  assert.deepEqual(readSessionQr('poa:1:not-a-session', session.sessionId, []), { problem: 'This is not a Trustify session code.' })
})

test('a device key that the API does not know is refused, and the app recognises the refusal', async () => {
  const phone = await mockPhone('carrier')
  // The phone kept a device record, but the API lost the certificate (for example a new database).
  const unknown = deviceKeyFromSecret(generateDeviceSecret())
  const refused = await openSession(phone.api, { packageId: PACKAGE, kind: 'HANDOVER', toJobId: LEG_2, deviceId: unknown.deviceId }, phone.now()).then(
    () => null,
    (e: unknown) => e,
  )
  assert.ok(isDeviceNotCertified(refused), `refused with ${String(refused)}`)
  assert.equal(isDeviceNotCertified(new ApiRequestError('openSession', 403, 'FORBIDDEN', 'Only the current custodian opens a session.')), false)
  assert.equal(isDeviceNotCertified(new Error(DEVICE_NOT_CERTIFIED)), false)
})
