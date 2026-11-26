import assert from 'node:assert/strict'
import { test } from 'node:test'
import { hashJson, recordFromJson, transferRecordDigest } from '@poa/protocol'
import type { Hex } from 'viem'
import { reviewManifest, type Expected } from '../src/core/review.ts'
import { manifestFixture } from './helpers.ts'

// The fixture is a real manifest: 4 of 5 food boxes, contested exception, signatures from public test keys.
// Its receiver took both photos, so the review runs as the receiver's phone.

const fixture = manifestFixture()
const NOW = fixture.manifest.challenge.issuedAt + 130_000

const receiverExpectation = (): Expected => ({
  sessionId: fixture.manifest.transfer.sessionId,
  packageId: fixture.manifest.package.packageId,
  role: 'RECEIVER',
  account: fixture.manifest.transfer.to,
  chainId: fixture.domain.chainId,
  contract: fixture.domain.verifyingContract,
  toJobId: null,
  myEvidence: fixture.manifest.evidence.items.map((i: { metadata: { sha256: Hex } }) => i.metadata.sha256),
  decision: {
    decision: 'ACCEPT_WITH_EXCEPTION',
    received: fixture.manifest.contents.map((c: { itemId: Hex; receivedQuantity: number }) => ({ itemId: c.itemId, quantity: c.receivedQuantity })),
    exception: fixture.manifest.exception,
    rejection: null,
  },
  mySenderPosition: null,
})

const failed = (review: Awaited<ReturnType<typeof reviewManifest>>) => review.checks.filter((c) => !c.passed).map((c) => c.id)

/** An API that lies consistently: it re-hashes the changed manifest and recomputes the record digest. */
function relabel(response: ReturnType<typeof manifestFixture>) {
  response.manifestHash = hashJson(response.manifest)
  response.record.manifestHash = response.manifestHash
  response.digest = transferRecordDigest(response.domain, recordFromJson(response.record))
  return response
}

test('the fixture manifest passes every check', async () => {
  const review = await reviewManifest(manifestFixture(), receiverExpectation(), NOW)
  assert.deepEqual(failed(review), [])
  assert.equal(review.ok, true)
  assert.equal(review.checks.length, 15)
  assert.equal(review.summary?.outcome, 'ACCEPTED_WITH_EXCEPTION')
  assert.deepEqual(
    review.summary?.items.map((i) => [i.declared, i.received]),
    [
      [5, 4],
      [2, 2],
    ],
  )
})

test('a manifest changed after hashing is refused: the recomputed hash differs', async () => {
  const response = manifestFixture()
  response.manifest.session.errors = 1
  const review = await reviewManifest(response, receiverExpectation(), NOW)
  assert.equal(review.ok, false)
  assert.deepEqual(failed(review), ['manifestHash', 'recordManifestHash'])
})

test('a digest that is not the digest of the record is refused', async () => {
  const response = manifestFixture()
  response.digest = `0x${'ab'.repeat(32)}`
  const review = await reviewManifest(response, receiverExpectation(), NOW)
  assert.deepEqual(failed(review), ['digest'])
})

test('a record field that differs from the manifest is refused', async () => {
  const response = manifestFixture()
  response.record.jobId = `0x${'00'.repeat(32)}`
  const review = await reviewManifest(relabel(response), receiverExpectation(), NOW)
  assert.deepEqual(failed(review), ['recordFields'])
})

test('a response that breaks the schema is refused before any other check', async () => {
  const response = manifestFixture()
  response.manifest.transfer.from = response.manifest.transfer.from.toUpperCase().replace('0X', '0x')
  const review = await reviewManifest(response, receiverExpectation(), NOW)
  assert.deepEqual(failed(review), ['schema'])
  assert.equal(review.checks.length, 1)
})

test('a consistent liar that changes the count is caught by the contents root and by the count of this phone', async () => {
  const response = manifestFixture()
  response.manifest.contents[0].receivedQuantity = 5
  const review = await reviewManifest(relabel(response), receiverExpectation(), NOW)
  assert.deepEqual(failed(review), ['contents', 'myDecision'])
})

test('a consistent liar that also recomputes the roots is still caught by the count of this phone', async () => {
  const { contentsRoot } = await import('@poa/protocol')
  const response = manifestFixture()
  response.manifest.contents[0].receivedQuantity = 5
  const leaves = response.manifest.contents.map((c: { itemId: Hex; receivedQuantity: number; description: string; salt: Hex }) => ({
    itemId: c.itemId,
    quantity: c.receivedQuantity,
    description: c.description,
    salt: c.salt,
  }))
  response.manifest.package.contentsRootAfter = contentsRoot(leaves)
  response.record.contentsRoot = response.manifest.package.contentsRootAfter
  const review = await reviewManifest(relabel(response), receiverExpectation(), NOW)
  assert.deepEqual(failed(review), ['myDecision'])
})

test('a forged device signature is caught even when the hashes are consistent', async () => {
  const response = manifestFixture()
  const item = response.manifest.evidence.items[0]
  item.deviceSignature = response.manifest.evidence.items[1].deviceSignature
  const review = await reviewManifest(relabel(response), receiverExpectation(), NOW)
  assert.deepEqual(failed(review), ['deviceSignatures'])
})

test('another chain, another account, a missing photo and an expired deadline are each refused', async () => {
  const cases: [Partial<Expected>, string[], number][] = [
    [{ chainId: 1 }, ['domain'], NOW],
    [{ contract: `0x${'22'.repeat(20)}` }, ['domain'], NOW],
    [{ account: fixture.manifest.transfer.from }, ['signer'], NOW],
    [{ myEvidence: [`0x${'cd'.repeat(32)}`] }, ['myEvidence'], NOW],
    [{ sessionId: '00000000-0000-4000-8000-0000000000ff' }, ['session'], NOW],
    [{}, ['deadline'], fixture.record.deadline * 1000],
  ]
  for (const [override, expected, now] of cases) {
    const review = await reviewManifest(manifestFixture(), { ...receiverExpectation(), ...override }, now)
    assert.deepEqual(failed(review), expected, JSON.stringify(override))
    assert.equal(review.ok, false)
  }
})

test('the sender checks its own position and the exception it was shown', async () => {
  const expectation: Expected = {
    ...receiverExpectation(),
    role: 'SENDER',
    account: fixture.manifest.transfer.from,
    toJobId: fixture.record.jobId,
    myEvidence: [],
    mySenderPosition: fixture.manifest.senderPosition,
  }
  assert.deepEqual(failed(await reviewManifest(manifestFixture(), expectation, NOW)), [])
  const other = { ...expectation, mySenderPosition: { ...fixture.manifest.senderPosition, position: 'ACKNOWLEDGED' } }
  assert.deepEqual(failed(await reviewManifest(manifestFixture(), other, NOW)), ['myDecision'])
  const silent = { ...expectation, mySenderPosition: null }
  assert.deepEqual(failed(await reviewManifest(manifestFixture(), silent, NOW)), ['myDecision'])
})
