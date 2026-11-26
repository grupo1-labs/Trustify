import assert from 'node:assert/strict'
import { test } from 'node:test'
import { encodeQr } from '@poa/protocol'
import type { Hex } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { createApiClient } from '../src/core/api-client.ts'
import type { Signer } from '../src/core/signer.ts'
import {
  buildDecision,
  buildSenderPosition,
  expectationsFor,
  joinByQr,
  openSession,
  readSessionQr,
  sendPresence,
  signIn,
  signReviewedRecord,
  submitSignature,
} from '../src/core/flows.ts'
import { reviewManifest } from '../src/core/review.ts'
import type { LocalSession } from '../src/core/session-state.ts'
import { BLOCK_MS, fixtures, twoPhones } from './helpers.ts'

// Two phones share one mock world (the setup of scripts/mock-server.ts). Both parties of the handover
// are real: nothing answers for them. The mock stands in only for the API, the notary and the contract.

const [LEG_1, LEG_2] = fixtures.jobs.jobs.map((j: { jobId: Hex }) => j.jobId) as Hex[]
const PACKAGE = fixtures.manifestResponse.manifest.package.packageId as Hex

type Phone = Awaited<ReturnType<typeof twoPhones>>['carrier']

async function sign(phone: Phone, session: LocalSession) {
  const review = await reviewManifest(
    await phone.api.getManifestRaw(session.sessionId),
    expectationsFor(session, phone.signer.address, phone.target),
    phone.now(),
  )
  assert.deepEqual(
    review.checks.filter((c) => !c.passed).map((c) => `${c.id}: ${c.detail}`),
    [],
  )
  return submitSignature(phone.api, session, phone.key, await signReviewedRecord(phone.signer, phone.key, review, phone.now(), phone.now))
}

test('two real phones: mutual QR, exception, sender position, both signatures, custody moves', async () => {
  const { carrier, distributor } = await twoPhones()

  const sent = await openSession(carrier.api, { packageId: PACKAGE, kind: 'HANDOVER', toJobId: LEG_2, deviceId: carrier.key.deviceId }, carrier.now())
  const carrierCode = await carrier.api.getNonce(sent.sessionId)

  // The distributor's camera reads the carrier's screen.
  const joined = await joinByQr(distributor.api, distributor.key, encodeQr(sent.sessionId, carrierCode.nonce), null, distributor.now())
  const received = joined.session
  assert.equal(joined.presence.level, 'PL1')

  // The carrier's camera reads the distributor's screen: mutual QR.
  const distributorCode = await distributor.api.getNonce(received.sessionId)
  const read = readSessionQr(encodeQr(received.sessionId, distributorCode.nonce), sent.sessionId, [carrierCode.nonce])
  assert.ok('nonce' in read)
  const presence = await sendPresence(carrier.api, carrier.key, {
    sessionId: sent.sessionId,
    scannerRole: 'SENDER',
    nonce: read.nonce,
    location: null,
    scannedAt: carrier.now(),
  })
  assert.equal(presence.level, 'PL2')

  // A replayed code is refused: each nonce works once.
  await assert.rejects(
    sendPresence(carrier.api, carrier.key, { sessionId: sent.sessionId, scannerRole: 'SENDER', nonce: read.nonce, location: null, scannedAt: carrier.now() }),
    /already used/,
  )

  // Nobody decides for the distributor: the session waits.
  carrier.advance(120_000)
  assert.equal((await carrier.api.getSession(sent.sessionId)).state, 'PRESENCE_OK')

  await carrier.photo(sent)
  const photo = await distributor.photo(received, 'EXCEPTION')
  const [food, kits] = joined.context.contents
  received.decision = buildDecision(joined.context.contents, {
    decision: 'ACCEPT_WITH_EXCEPTION',
    counts: { [food.itemId]: 4, [kits.itemId]: 2 },
    reasonClass: 'MISSING',
    description: 'One food box is missing at handover.',
    notTaken: [],
    evidenceIds: [photo],
    affectedSeq: null,
  })
  await distributor.api.postDecision(received.sessionId, received.decision)

  // The carrier sees the exception and contests it.
  sent.seenDecision = (await carrier.api.getSessionContext(sent.sessionId)).decision
  assert.equal(sent.seenDecision?.exception?.reasonClass, 'MISSING')
  sent.senderPosition = buildSenderPosition('CONTESTED', 'Five boxes were loaded at the warehouse.', [])
  assert.equal((await carrier.api.postSenderPosition(sent.sessionId, sent.senderPosition)).state, 'READY_TO_SIGN')

  // Nobody signs for the other phone either.
  assert.deepEqual((await sign(distributor, received)).signedBy, ['RECEIVER'])
  carrier.advance(60_000)
  assert.equal((await carrier.api.getSession(sent.sessionId)).state, 'READY_TO_SIGN')
  assert.equal((await sign(carrier, sent)).state, 'SUBMITTED')

  carrier.advance(BLOCK_MS)
  assert.equal((await distributor.api.getSession(received.sessionId)).state, 'CONFIRMED')
  const timeline = await distributor.api.getPackage(PACKAGE)
  assert.equal(timeline.custodian, distributor.signer.address)
  assert.deepEqual(timeline.links.at(-1)?.exception, { reasonClass: 'MISSING', declared: 7, received: 6 })
  const leg1 = (await carrier.api.listJobs({ mine: 'true' })).jobs.find((j) => j.jobId === LEG_1)
  assert.equal(leg1?.state, 'DISPUTED')
})

test('the shared world accepts only the test-key accounts', async () => {
  const { carrier } = await twoPhones()
  const stranger = privateKeyToAccount(generatePrivateKey())
  const signer: Signer = {
    kind: 'test-key',
    address: stranger.address.toLowerCase() as Signer['address'],
    ensureChain: async () => {},
    signMessage: (message) => stranger.signMessage({ message }),
    signTypedData: (definition) => stranger.signTypedData(definition),
  }
  const api = createApiClient({ transport: (request) => carrier.backend.handle(request), token: () => null })
  await assert.rejects(signIn(api, signer, carrier.target, carrier.now), /test-key accounts/)
})
