// What the NGO can still change on a package: withdraw it, replace it, or publish a free leg again.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { PackageDetail, TERMS_SCHEMA, type JobTerms, type Leg } from '@poa/protocol'
import type { Hex } from 'viem'
import { canPublishAgain, correctionForm, packageChange, placeId, type PackageForm } from '../src/lib/changes.ts'
import { PLACES, placeText } from '../src/lib/places.ts'

const packageB = PackageDetail.parse(JSON.parse(readFileSync(new URL('./fixtures/package-b.json', import.meta.url), 'utf8')).detail)
const id = (n: number) => `0x${n.toString(16).padStart(64, '0')}` as Hex

function leg(n: number, state: Leg['state'], bids = 0): Leg {
  return {
    ...packageB.legs[0]!,
    leg: n,
    jobId: id(n),
    kind: 'CUSTODY',
    state,
    bids: Array.from({ length: bids }, () => packageB.legs[0]!.bids[0]!),
    budgetWei: '3000000000000000',
    requiredStakeWei: '1000000000000000',
  }
}

/** A package that the NGO still holds, with these legs. */
const atOrigin = (legs: Leg[]): PackageDetail => ({ ...packageB, summary: { ...packageB.summary, state: 'IN_CUSTODY', seq: 0 }, legs, links: [] })

test('a package at the warehouse whose auctions have no bids can change: the open auctions are cancelled first', () => {
  const change = packageChange(atOrigin([leg(1, 'EXPIRED'), leg(2, 'OPEN'), leg(3, 'CANCELLED')]))
  assert.deepEqual(change, { allowed: true, cancel: [{ leg: 2, jobId: id(2) }] })
})

test('a package with bids, with a winner, or that moved cannot change', () => {
  const bids = packageChange(atOrigin([leg(1, 'OPEN', 2)]))
  assert.equal(bids.allowed, false)
  assert.match(!bids.allowed ? bids.reason : '', /Leg 1 has bids/)

  const winner = packageChange(atOrigin([leg(1, 'EXPIRED'), leg(2, 'AWARDED')]))
  assert.match(!winner.allowed ? winner.reason : '', /Leg 2 has a winner/)

  const moved = packageChange(packageB)
  assert.match(!moved.allowed ? moved.reason : '', /already moved/)
})

test('an expired, cancelled or renounced leg can be published again while the package is in custody', () => {
  const detail = atOrigin([leg(1, 'EXPIRED')])
  for (const state of ['EXPIRED', 'CANCELLED', 'ABANDONED'] as const) assert.equal(canPublishAgain(detail, leg(1, state)), true)
  for (const state of ['OPEN', 'AWARDED', 'COMPLETED', 'DISPUTED'] as const) assert.equal(canPublishAgain(detail, leg(1, state)), false)
  const delivered = { ...detail, summary: { ...detail.summary, state: 'DELIVERED' as const } }
  assert.equal(canPublishAgain(delivered, leg(1, 'EXPIRED')), false)
})

const defaults: PackageForm = {
  reference: 'PKG-D',
  items: [{ description: 'Food box, 12 kg', quantity: 6 }],
  origin: 'warehouse',
  stops: ['antequera-hub'],
  beneficiary: '0x0000000000000000000000000000000000000001',
  budget: '0.003',
  stake: '0.001',
  instructions: 'Keep the boxes dry.',
}

test('a correction starts from the old values: labels, chain amounts and beneficiary', () => {
  const [warehouse, mercamalaga] = PLACES
  const detail = atOrigin([{ ...leg(1, 'EXPIRED'), budgetWei: '5000000000000000', requiredStakeWei: '2000000000000000' }])
  const label = { name: 'ESP32-donation', legs: [`${placeText(warehouse!)} → ${placeText(mercamalaga!)}`], contents: ['2 × esp32-lora', '1 × esp32'] }
  assert.deepEqual(correctionForm(detail, label, [], defaults), {
    reference: 'ESP32-donation',
    items: [
      { description: 'esp32-lora', quantity: 2 },
      { description: 'esp32', quantity: 1 },
    ],
    origin: 'warehouse',
    stops: ['mercamalaga'],
    beneficiary: detail.summary.beneficiary,
    budget: '0.005',
    stake: '0.002',
    instructions: 'Keep the boxes dry.',
  })
})

test('API terms win over the labels; unknown places keep the defaults; unknown items stay empty', () => {
  const detail = atOrigin([leg(1, 'CANCELLED'), leg(2, 'EXPIRED')])
  const terms: Array<{ leg: number; terms: JobTerms }> = [
    { leg: 1, terms: { schema: TERMS_SCHEMA, kind: 'TRANSPORT', origin: 'NonGovOrg warehouse', destination: 'Hospital de Antequera', instructions: 'Fragile.' } },
    { leg: 2, terms: { schema: TERMS_SCHEMA, kind: 'LAST_MILE', origin: 'Hospital de Antequera', destination: 'A place we do not know', instructions: '' } },
  ]
  const form = correctionForm(detail, { name: 'PKG-X', legs: ['a → b', 'b → c'], contents: [] }, terms, defaults)
  assert.deepEqual([form.origin, form.stops, form.instructions], ['warehouse', ['antequera-hospital', 'antequera-hub'], 'Fragile.'])
  // Unknown items are typed again, never replaced by the defaults of a new package.
  assert.deepEqual(form.items, [{ description: '', quantity: 1 }])
  assert.equal(placeId(undefined, 'warehouse'), 'warehouse')
})
