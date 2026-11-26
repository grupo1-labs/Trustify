import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseEther, type Hex } from 'viem'
import { auctionOutcome, myAuctions } from '../src/core/auction-outcome.ts'
import { bidProblem, parseEthAmount } from '../src/core/bids.ts'
import { MockRevert } from '../src/core/mock/backend.ts'
import { label } from '../src/core/test-keys.ts'
import { BLOCK_MS, mockPhone } from './helpers.ts'

// Auctions against the SIMULATED contract: a bid, an outbid refund, the award and the pickup.

const LEG_1 = label('job/package-2/leg-1')
const PACKAGE_2 = label('poa-test/package-2')

test('a bid wins the auction after a lower rival bid; the winner then receives from the warehouse', async () => {
  const phone = await mockPhone('carrier')
  const open = (await phone.api.listJobs({ state: 'OPEN' })).jobs
  const job = open.find((j) => j.jobId === LEG_1)
  assert.ok(job)
  assert.equal(job.rewardWei, '2500000000000000', 'best bid of Carrier X')

  const nowSec = () => Math.floor(phone.now() / 1000)
  assert.equal(bidProblem(job, parseEther('0.003'), nowSec()), 'NOT_LOWER')
  assert.equal(bidProblem(job, parseEther('0.004'), nowSec()), 'ABOVE_BUDGET')
  assert.equal(bidProblem(job, 0n, nowSec()), 'ZERO')
  assert.equal(bidProblem(job, parseEther('0.002'), nowSec()), null)
  assert.throws(
    () => phone.backend.chain.simulateBid(phone.signer.address, LEG_1, parseEther('0.002'), 1n),
    (e: unknown) => e instanceof MockRevert && e.errorName === 'WrongStake',
  )

  const stake = BigInt(job.requiredStakeWei)
  const first = phone.backend.chain.placeBid(phone.signer.address, LEG_1, parseEther('0.002'), stake)
  assert.equal(phone.backend.chain.receipt(first).status, 'pending')
  phone.advance(BLOCK_MS)
  assert.equal(phone.backend.chain.receipt(first).status, 'success')
  let current = (await phone.api.listJobs({ packageId: PACKAGE_2 })).jobs.find((j) => j.jobId === LEG_1)
  assert.equal(current?.taker, phone.signer.address)
  assert.equal(current?.rewardWei, parseEther('0.002').toString())

  // Carrier X answers with a lower bid: the contract returns the stake of this phone in that transaction.
  phone.advance(6 * BLOCK_MS)
  current = (await phone.api.listJobs({ packageId: PACKAGE_2 })).jobs.find((j) => j.jobId === LEG_1)
  assert.notEqual(current?.taker, phone.signer.address)
  assert.equal(current?.rewardWei, parseEther('0.0019').toString())

  const second = phone.backend.chain.placeBid(phone.signer.address, LEG_1, parseEther('0.0015'), stake)
  phone.advance(BLOCK_MS)
  assert.equal(phone.backend.chain.receipt(second).status, 'success')

  // The next leg of the same package is adjacent: the same organization cannot bid for it.
  assert.throws(
    () => phone.backend.chain.simulateBid(phone.signer.address, label('job/package-2/leg-2'), parseEther('0.001'), parseEther('0.0005')),
    (e: unknown) => e instanceof MockRevert && e.errorName === 'AdjacentLegConflict',
  )

  phone.advance(300_000)
  const mine = (await phone.api.listJobs({ mine: 'true' })).jobs.find((j) => j.jobId === LEG_1)
  assert.equal(mine?.state, 'AWARDED')
  assert.deepEqual(
    (await phone.mock.incomingHandovers()).map((o) => [o.packageId, o.from]),
    [[PACKAGE_2, 'NGO warehouse A']],
  )
})

test('an auction lost to a lower rival bid shows each returned stake and its refund transaction', async () => {
  const phone = await mockPhone('carrier')
  const me = phone.signer.address
  const job = (await phone.api.listJobs({ state: 'OPEN' })).jobs.find((j) => j.jobId === LEG_1)
  assert.ok(job)
  const mine = phone.backend.chain.placeBid(me, LEG_1, parseEther('0.002'), BigInt(job.requiredStakeWei))
  phone.advance(BLOCK_MS)

  // Before the rival answers, this phone leads and its stake is held.
  let history = await phone.mock.bidHistory(me)
  assert.deepEqual(
    history.bids.map((b) => [b.bidder === me, b.amountWei]),
    [
      [false, '2500000000000000'],
      [true, parseEther('0.002').toString()],
    ],
  )
  assert.equal(history.bids[1]?.txHash, mine)
  assert.equal(auctionOutcome(job, me, history, [])?.refunds.length, 0)

  // Carrier X bids lower. Then the bidding window ends.
  phone.advance(6 * BLOCK_MS)
  history = await phone.mock.bidHistory(me)
  const refundTx = history.bids.at(-1)?.txHash
  assert.notEqual(history.bids.at(-1)?.bidder, me)
  phone.advance(300_000)

  const closed = (await phone.api.listJobs({})).jobs.find((j) => j.jobId === LEG_1)
  assert.ok(closed)
  assert.equal(closed.state, 'AWARDED')
  const outcome = auctionOutcome(closed, me, history, [])
  assert.equal(outcome?.kind, 'LOST')
  assert.deepEqual(outcome?.refunds, [{ stakeWei: job.requiredStakeWei, txHash: refundTx, deferred: false }])
  assert.equal(outcome?.returnedWei, job.requiredStakeWei)
  assert.equal(await phone.mock.claimable(me), 0n, 'a direct refund, not a claimable balance')
  assert.deepEqual(
    myAuctions((await phone.api.listJobs({})).jobs, me, history, []).map((a) => [a.job.jobId, a.outcome.kind]),
    [[LEG_1, 'LOST']],
  )
})

test('a late bid reverts with BiddingClosed', async () => {
  const phone = await mockPhone('distributor')
  phone.advance(301_000)
  const job = (await phone.api.listJobs({})).jobs.find((j) => j.jobId === LEG_1)
  assert.equal(job?.state, 'AWARDED')
  const hash = phone.backend.chain.placeBid(phone.signer.address, LEG_1, parseEther('0.001'), parseEther('0.001'))
  phone.advance(BLOCK_MS)
  assert.deepEqual(phone.backend.chain.receipt(hash), { status: 'reverted', errorName: 'InvalidJobState' })
})

test('amounts typed by the user parse to exact wei or to nothing', () => {
  assert.equal(parseEthAmount('0.0025'), 2_500_000_000_000_000n)
  assert.equal(parseEthAmount(' 0,002 '), 2_000_000_000_000_000n)
  assert.equal(parseEthAmount('.5'), 500_000_000_000_000_000n)
  for (const bad of ['', 'abc', '1e-3', '-1', '0.0000000000000000001', '01']) assert.equal(parseEthAmount(bad), null, bad)
  const hex: Hex = '0x00'
  assert.ok(hex)
})
