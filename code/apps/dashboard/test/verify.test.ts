// The browser checks against real Sepolia data of PKG-B, and against tampered copies that must fail.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { AuditBundle, PackageDetail } from '@poa/protocol'
import type { Address, Hex } from 'viem'
import { checkChain, checkManifest, checkPhotos, checkRecord, checkSigners, overall, type OnChainRecord } from '../src/lib/verify.ts'

const fixture = JSON.parse(readFileSync(new URL('./fixtures/package-b.json', import.meta.url), 'utf8'))
const detail = PackageDetail.parse(fixture.detail)
const bundle = AuditBundle.parse(fixture.bundle)
const onChain = fixture.onChain as OnChainRecord[]
const photos = new Map<Hex, Uint8Array>(Object.entries(fixture.photos as Record<string, string>).map(([sha, b64]) => [sha as Hex, new Uint8Array(Buffer.from(b64, 'base64'))]))
const target = { chainId: bundle.chainId, contract: bundle.contract }
const NOTARY = '0x8c0a0b8f6a7bdb17e3ed214ea9fe9ca0396f9542'
const isNotary = async (address: Address) => address === NOTARY

const clone = <T>(value: T): T => structuredClone(value)
const exception = { link: detail.links[1]!, bundle: bundle.links[1]!, chain: onChain[1]! }
const pickup = { link: detail.links[0]!, bundle: bundle.links[0]!, chain: onChain[0]! }

test('the exception handover of PKG-B passes all five checks', async () => {
  const results = [
    checkRecord(exception.link, exception.chain, exception.bundle),
    checkManifest(exception.bundle, exception.chain),
    checkPhotos(exception.bundle, exception.chain, photos),
    await checkSigners(exception.bundle, exception.chain, target, isNotary),
    checkChain(exception.link, detail.links[0]!.head, exception.bundle),
  ]
  assert.deepEqual(results.map((r) => r.state), ['verified', 'verified', 'verified', 'verified', 'verified'], JSON.stringify(results))
  assert.equal(overall(results), 'verified')
  assert.equal(exception.bundle.manifest.transfer.outcome, 'ACCEPTED_WITH_EXCEPTION')
})

test('the pickup chains to head_0 of the registration', () => {
  assert.equal(checkChain(pickup.link, detail.headZero, pickup.bundle).state, 'verified')
  assert.equal(checkChain(pickup.link, detail.links[1]!.head, pickup.bundle).state, 'mismatch')
})

test('record: an index that differs from the chain is a mismatch; a missing event too', () => {
  const forged = { ...exception.link, manifestHash: `0x${'11'.repeat(32)}` as Hex }
  assert.equal(checkRecord(forged, exception.chain, exception.bundle).state, 'mismatch')
  assert.match(checkRecord(forged, exception.chain, exception.bundle).detail, /manifest hash/)
  assert.equal(checkRecord(exception.link, null, exception.bundle).state, 'mismatch')
})

test('manifest: one changed byte makes the hash differ from the chain', () => {
  const tampered = clone(exception.bundle)
  tampered.manifest.contents[0]!.receivedQuantity = 5
  assert.equal(checkManifest(tampered, exception.chain).state, 'mismatch')
  const statement = clone(exception.bundle)
  statement.manifest.senderPosition!.statement += '.'
  assert.equal(checkManifest(statement, exception.chain).state, 'mismatch')
  assert.equal(checkManifest(null, exception.chain).state, 'unavailable')
})

test('photos: a changed photo is a mismatch; a deleted one is erased; a failed download is unavailable', () => {
  const sha = exception.bundle.manifest.evidence.items[0]!.metadata.sha256
  const changed = new Map(photos)
  const bytes = new Uint8Array(photos.get(sha)!)
  bytes[bytes.length - 20] ^= 1
  changed.set(sha, bytes)
  assert.equal(checkPhotos(exception.bundle, exception.chain, changed).state, 'mismatch')

  const erased = new Map<Hex, Uint8Array | 'erased' | 'unavailable'>(photos)
  erased.set(sha, 'erased')
  assert.equal(checkPhotos(exception.bundle, exception.chain, erased).state, 'erased')
  erased.set(sha, 'unavailable')
  assert.equal(checkPhotos(exception.bundle, exception.chain, erased).state, 'unavailable')

  const hidden = clone(exception.bundle)
  hidden.manifest.evidence.items.pop()
  assert.equal(checkPhotos(hidden, exception.chain, photos).state, 'mismatch')
})

test('signers: a changed record, a forged signature or a notary without the role fail', async () => {
  const record = clone(exception.bundle)
  record.record.deadline += 1
  assert.equal((await checkSigners(record, exception.chain, target, isNotary)).state, 'mismatch')

  const swapped = clone(exception.bundle)
  const [first, second] = swapped.finalization.approvals
  ;[first!.participantSignature, second!.participantSignature] = [second!.participantSignature, first!.participantSignature]
  assert.equal((await checkSigners(swapped, exception.chain, target, isNotary)).state, 'mismatch')

  assert.equal((await checkSigners(exception.bundle, exception.chain, target, async () => false)).state, 'mismatch')
  assert.equal((await checkSigners(exception.bundle, exception.chain, { ...target, chainId: 1 }, isNotary)).state, 'mismatch')
})

test('overall: the worst state wins; green only when every check verified', () => {
  const v = { id: 'record' as const, detail: '' }
  assert.equal(overall([{ ...v, state: 'verified' }, { ...v, state: 'mismatch' }]), 'mismatch')
  assert.equal(overall([{ ...v, state: 'verified' }, { ...v, state: 'checking' }]), 'checking')
  assert.equal(overall([{ ...v, state: 'verified' }, { ...v, state: 'erased' }]), 'erased')
  assert.equal(overall([{ ...v, state: 'verified' }]), 'verified')
})
