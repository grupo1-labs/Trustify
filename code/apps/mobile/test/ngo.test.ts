import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { JobSummary } from '@poa/protocol'
import type { Address, Hex } from 'viem'
import { bidBlocker, jobMoney, jobOfLeg, totalMoney, warehouseStep, type Viewer } from '../src/core/ngo.ts'
import { fixtures } from './helpers.ts'

// The NGO and its warehouse: no bid form for them, the next step of each package in the warehouse, the money of the auctions.

const NGO = '0x00000000000000000000000000000000000000aa' as Address
const CARRIER = '0x00000000000000000000000000000000000000bb' as Address
const ORG = `0x${'11'.repeat(32)}` as Hex
const PKG = `0x${'22'.repeat(32)}` as Hex
const base = fixtures.jobs.jobs[0] as JobSummary
const job = (patch: Partial<JobSummary>): JobSummary => ({
  ...base,
  kind: 'CUSTODY',
  packageId: PKG,
  leg: 1,
  budgetWei: '3000',
  rewardWei: '2500',
  frozenWei: '0',
  ...patch,
})

const ngo: Viewer = { address: NGO, orgId: null, roles: ['NGO', 'BENEFICIARY'] }
const carrier: Viewer = { address: CARRIER, orgId: ORG, roles: ['MEMBER'] }

test('the NGO does not bid: its own auctions, and any auction', () => {
  assert.equal(bidBlocker(ngo, NGO), 'OWN_AUCTION')
  assert.equal(bidBlocker(ngo, CARRIER), 'NGO_ACCOUNT')
  assert.equal(bidBlocker(ngo, null), 'NGO_ACCOUNT')
})

test('an account without an organization cannot bid; a member can', () => {
  assert.equal(bidBlocker({ address: CARRIER, orgId: null, roles: [] }, NGO), 'NO_ORGANIZATION')
  assert.equal(bidBlocker(carrier, NGO), null)
  assert.equal(bidBlocker(carrier, null), null)
})

test('the next step of a package in the warehouse follows the auction of leg 1', () => {
  const now = 1_000
  assert.equal(warehouseStep(PKG, [], now).kind, 'NO_AUCTION')
  assert.equal(warehouseStep(PKG, [job({ leg: 2, state: 'OPEN' })], now).kind, 'NO_AUCTION', 'only leg 1 starts at the warehouse')
  assert.equal(warehouseStep(PKG, [job({ state: 'OPEN', biddingEndsSec: now + 60 })], now).kind, 'AUCTION_OPEN')
  assert.equal(warehouseStep(PKG, [job({ state: 'OPEN', biddingEndsSec: now })], now).kind, 'AUCTION_CLOSING')
  assert.equal(warehouseStep(PKG, [job({ state: 'AWARDED', taker: CARRIER })], now).kind, 'HAND_OVER')
  for (const state of ['EXPIRED', 'CANCELLED', 'ABANDONED'] as const) assert.equal(warehouseStep(PKG, [job({ state })], now).kind, 'NO_WINNER', state)
})

test('a new auction of the same leg replaces the expired one', () => {
  const expired = job({ jobId: `0x${'01'.repeat(32)}` as Hex, state: 'EXPIRED' })
  const again = job({ jobId: `0x${'02'.repeat(32)}` as Hex, state: 'OPEN', biddingEndsSec: 2_000 })
  assert.equal(jobOfLeg([again, expired], PKG, 1)?.jobId, again.jobId)
  assert.equal(warehouseStep(PKG, [expired, again], 1_000).kind, 'AUCTION_OPEN')
})

test('the money of each auction: in escrow, paid, frozen, returned', () => {
  assert.deepEqual(jobMoney(job({ state: 'OPEN' })), { escrowWei: 3000n, paidWei: 0n, frozenWei: 0n, returnedWei: 0n, arbiterSplit: false })
  assert.deepEqual(jobMoney(job({ state: 'AWARDED' })), { escrowWei: 2500n, paidWei: 0n, frozenWei: 0n, returnedWei: 500n, arbiterSplit: false })
  assert.deepEqual(jobMoney(job({ state: 'COMPLETED' })), { escrowWei: 0n, paidWei: 2500n, frozenWei: 0n, returnedWei: 500n, arbiterSplit: false })
  assert.deepEqual(jobMoney(job({ state: 'DISPUTED', frozenWei: '3500' })), { escrowWei: 0n, paidWei: 0n, frozenWei: 3500n, returnedWei: 500n, arbiterSplit: false })
  assert.deepEqual(jobMoney(job({ state: 'EXPIRED', rewardWei: null })), { escrowWei: 0n, paidWei: 0n, frozenWei: 0n, returnedWei: 3000n, arbiterSplit: false })
  assert.equal(jobMoney(job({ state: 'RESOLVED' })).arbiterSplit, true)
  assert.deepEqual(totalMoney([job({ state: 'OPEN' }), job({ state: 'COMPLETED' })]), {
    escrowWei: 3000n,
    paidWei: 2500n,
    frozenWei: 0n,
    returnedWei: 500n,
    arbiterSplit: false,
  })
})

test('against the simulated contract: the NGO of a job holds its package in the warehouse until the winner is known', async () => {
  const { mockPhone, BLOCK_MS } = await import('./helpers.ts')
  const { label } = await import('../src/core/test-keys.ts')
  const phone = await mockPhone('carrier')
  const leg1 = label('job/package-2/leg-1')
  const package2 = label('poa-test/package-2')

  const owners = await phone.mock.jobNgos([leg1])
  const warehouseAccount = owners[leg1]
  assert.ok(warehouseAccount)
  assert.ok((await phone.mock.warehousePackages(warehouseAccount)).includes(package2))
  assert.deepEqual(await phone.mock.warehousePackages(phone.signer.address), [], 'a carrier has no warehouse')

  const nowSec = () => Math.floor(phone.now() / 1000)
  assert.equal(warehouseStep(package2, (await phone.api.listJobs({})).jobs, nowSec()).kind, 'AUCTION_OPEN')
  phone.advance(300_000 + BLOCK_MS)
  const step = warehouseStep(package2, (await phone.api.listJobs({})).jobs, nowSec())
  assert.equal(step.kind, 'HAND_OVER')
  assert.equal(step.job?.state, 'AWARDED')
})

test('a beneficiary without an organization is told that beneficiaries do not bid', () => {
  const beneficiary: Viewer = { address: CARRIER, orgId: null, roles: ['BENEFICIARY'] }
  assert.equal(bidBlocker(beneficiary, NGO), 'BENEFICIARY_ACCOUNT')
  assert.equal(bidBlocker({ ...beneficiary, roles: [] }, NGO, true), 'BENEFICIARY_ACCOUNT', 'known from the chain, before the API role')
  assert.equal(bidBlocker({ ...beneficiary, orgId: ORG }, NGO), null, 'a carrier that is also a beneficiary still bids')
})
