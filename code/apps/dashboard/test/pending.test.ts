// The events of the dashboard's own receipts, applied before the index has them, with the indexer's derivation.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { PackageDetail, type StoredEvent } from '@poa/protocol'
import { buildIndex, detail as deriveDetail } from '@poa/protocol/derive'
import type { Hex } from 'viem'
import { patchOverview, withPending } from '../src/lib/pending.ts'

const packageB = PackageDetail.parse(JSON.parse(readFileSync(new URL('./fixtures/package-b.json', import.meta.url), 'utf8')).detail)
const id = packageB.summary.packageId
const NOW = 1_790_300_000

const derive = (events: StoredEvent[]) => {
  const index = buildIndex(events)
  return deriveDetail(index.packages.get(id)!, index, NOW)
}
// The index as it was just before the auction of leg 1 closed; the rest only in the receipts.
const closing = packageB.activity.findIndex((event) => event.event === 'AuctionClosed')
const before = packageB.activity.slice(0, closing)
const after = packageB.activity.slice(closing)
const full = derive(packageB.activity)

test('the activity of the index derives the same package: the merge starts from complete data', () => {
  const { alerts: _a, ...summary } = full.summary
  const { alerts: _b, ...fixture } = packageB.summary
  assert.deepEqual(summary, fixture)
  assert.deepEqual([full.legs, full.route, full.links], [packageB.legs, packageB.route, packageB.links])
})

test('receipt events not yet indexed update the package at once, and are marked as confirming', () => {
  const indexed = derive(before)
  assert.equal(indexed.legs.find((leg) => leg.leg === 1)!.state, 'OPEN')
  const merged = withPending(indexed, id, after, before.at(-1)!.blockNumber, NOW)
  assert.deepEqual(merged.detail, full)
  assert.deepEqual(merged.confirming, after)
  assert.notEqual(merged.detail!.legs.find((leg) => leg.leg === 1)!.state, 'OPEN')
})

test('once the index holds the events, or synced past their block, the index alone is the truth', () => {
  assert.deepEqual(withPending(full, id, after, null, NOW), { detail: full, confirming: [] })
  const indexed = derive(before)
  const synced = Math.max(...after.map((event) => event.blockNumber))
  assert.deepEqual(withPending(indexed, id, after, synced, NOW), { detail: indexed, confirming: [] })
})

test('events of other packages change nothing', () => {
  const other = `0x${'ab'.repeat(32)}` as Hex
  const foreign = packageB.activity.slice(0, 2).map((event) => ({ ...event, txHash: `0x${'cd'.repeat(32)}` as Hex, blockNumber: event.blockNumber + 10_000, args: { ...event.args, packageId: other } }))
  assert.deepEqual(withPending(full, id, foreign, null, NOW), { detail: full, confirming: [] })
})

test('a package that the index does not know yet derives from its receipts alone', () => {
  const registration = packageB.activity.filter((event) => event.event === 'PackageRegistered' || event.event === 'JobCreated')
  const merged = withPending(null, id, registration, null, NOW)
  assert.equal(merged.detail?.summary.packageId, id)
  assert.equal(merged.detail?.legs.length, 2)
  assert.equal(merged.confirming.length, registration.length)
  assert.deepEqual(withPending(null, id, [], null, NOW), { detail: null, confirming: [] })
})

test('the overview takes the re-derived row of a package, and adds a package that only the receipts know', () => {
  const indexed = derive(before).summary
  const other = { ...full.summary, packageId: `0x${'ef'.repeat(32)}` as Hex, registeredAtSec: full.summary.registeredAtSec + 60 }
  const all = () => true
  const { rows, overview } = patchOverview([indexed], [full.summary, other], all, all)
  assert.deepEqual(rows, [other, full.summary])
  assert.equal(overview.totals.packages, 2)
  assert.equal(overview.totals.frozenWei, (BigInt(full.summary.frozenWei) * 2n).toString())

  const hidden = patchOverview([indexed], [full.summary, other], (row) => row.packageId !== other.packageId, (row) => row.packageId !== full.summary.packageId)
  assert.deepEqual(hidden.rows, [full.summary])
  assert.equal(hidden.overview.totals.packages, 0)
})
