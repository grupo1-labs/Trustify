import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { JobSummary } from '@poa/protocol'
import type { Address, Hex } from 'viem'
import { auctionOutcome, myAuctions, unseenNotices, type BidEvent, type BidHistory, type LocalBidRecord } from '../src/core/auction-outcome.ts'
import { fixtures } from './helpers.ts'

// Where each stake is after a bid: leading, outbid, not won, won. From BidPlaced events and the phone's records.

const ME = '0x00000000000000000000000000000000000000aa' as Address
const RIVAL = '0x00000000000000000000000000000000000000bb' as Address
const STAKE = '1000000000000000'
const tx = (n: number) => `0x${n.toString(16).padStart(64, '0')}` as Hex
const base = fixtures.jobs.jobs[0] as JobSummary
const JOB = base.jobId

const job = (patch: Partial<JobSummary>): JobSummary => ({ ...base, requiredStakeWei: STAKE, ...patch })
const bid = (bidder: Address, amountWei: string, n: number): BidEvent => ({ jobId: JOB, bidder, amountWei, txHash: tx(n) })
const history = (bids: BidEvent[], deferredTxs: Hex[] = []): BidHistory => ({ bids, deferredTxs })
const local = (n: number, amountWei: string, status: LocalBidRecord['status'] = 'confirmed'): LocalBidRecord => ({ jobId: JOB, amountWei, txHash: tx(n), status })

test('no bid of the account: no outcome', () => {
  assert.equal(auctionOutcome(job({ taker: RIVAL }), ME, history([bid(RIVAL, '9', 1)]), []), null)
  assert.equal(auctionOutcome(job({}), undefined, history([bid(ME, '9', 1)]), []), null)
})

test('the best bid of an open auction leads, and its stake stays held', () => {
  const outcome = auctionOutcome(job({ state: 'OPEN', taker: ME }), ME, history([bid(RIVAL, '9', 1), bid(ME, '8', 2)]), [])
  assert.equal(outcome?.kind, 'LEADING')
  assert.deepEqual(outcome?.refunds, [])
  assert.equal(outcome?.returnedWei, '0')
})

test('outbid while open: the stake came back in the transaction of the lower bid', () => {
  const outcome = auctionOutcome(job({ state: 'OPEN', taker: RIVAL }), ME, history([bid(ME, '9', 1), bid(RIVAL, '8', 2)]), [local(1, '9')])
  assert.equal(outcome?.kind, 'OUTBID')
  assert.deepEqual(outcome?.refunds, [{ stakeWei: STAKE, txHash: tx(2), deferred: false }])
  assert.equal(outcome?.returnedWei, STAKE)
  assert.equal(outcome?.myBestBidWei, '9')
})

test('not won after the close: every stake of the account came back, one refund per bid', () => {
  const bids = [bid(ME, '9', 1), bid(RIVAL, '8', 2), bid(ME, '7', 3), bid(ME, '6', 4), bid(RIVAL, '5', 5)]
  const outcome = auctionOutcome(job({ state: 'AWARDED', taker: RIVAL }), ME, history(bids), [])
  assert.equal(outcome?.kind, 'LOST')
  // A lower bid of the account also refunds its own previous stake.
  assert.deepEqual(
    outcome?.refunds.map((r) => r.txHash),
    [tx(2), tx(4), tx(5)],
  )
  assert.equal(outcome?.returnedWei, (3n * BigInt(STAKE)).toString())
  assert.equal(outcome?.myBestBidWei, '6')
})

test('a failed refund transfer shows as deferred: the stake waits in the claimable balance', () => {
  const outcome = auctionOutcome(job({ state: 'AWARDED', taker: RIVAL }), ME, history([bid(ME, '9', 1), bid(RIVAL, '8', 2)], [tx(2)]), [])
  assert.deepEqual(outcome?.refunds, [{ stakeWei: STAKE, txHash: tx(2), deferred: true }])
  assert.equal(outcome?.deferredWei, STAKE)
})

test('won after the close', () => {
  const outcome = auctionOutcome(job({ state: 'AWARDED', taker: ME }), ME, history([bid(RIVAL, '9', 1), bid(ME, '8', 2)]), [])
  assert.equal(outcome?.kind, 'WON')
  assert.deepEqual(outcome?.refunds, [])
})

test('the chain wins over the phone: a reinstalled phone without records still sees the lost auction', () => {
  const outcome = auctionOutcome(job({ state: 'COMPLETED', taker: RIVAL }), ME, history([bid(ME, '9', 1), bid(RIVAL, '8', 2)]), [])
  assert.equal(outcome?.kind, 'LOST')
  assert.equal(outcome?.refunds[0]?.txHash, tx(2))
})

test('without the events, the phone record still shows the refund, without its transaction', () => {
  const outcome = auctionOutcome(job({ state: 'AWARDED', taker: RIVAL }), ME, null, [local(1, '9'), local(2, '9', 'reverted')])
  assert.equal(outcome?.kind, 'LOST')
  assert.deepEqual(outcome?.refunds, [{ stakeWei: STAKE, txHash: null, deferred: false }])
})

test('a bid not yet in a block is pending, and a lagging event read keeps the leading stake held', () => {
  assert.equal(auctionOutcome(job({ state: 'OPEN', taker: RIVAL }), ME, history([]), [local(1, '9', 'pending')])?.kind, 'PENDING')
  const lagging = auctionOutcome(job({ state: 'OPEN', taker: ME }), ME, history([bid(RIVAL, '10', 5)]), [local(1, '9')])
  assert.equal(lagging?.kind, 'LEADING')
  assert.deepEqual(lagging?.refunds, [])
})

test('the list puts not won and outbid first, and counts each new notice once', () => {
  const other = { ...base, jobId: tx(99), leg: 2 }
  const jobs = [job({ state: 'OPEN', taker: ME }), { ...other, state: 'AWARDED' as const, taker: RIVAL, requiredStakeWei: STAKE }]
  const list = myAuctions(jobs, ME, history([bid(ME, '9', 1), { ...bid(ME, '9', 2), jobId: tx(99) }, { ...bid(RIVAL, '8', 3), jobId: tx(99) }]), [])
  assert.deepEqual(
    list.map((a) => a.outcome.kind),
    ['LOST', 'LEADING'],
  )
  assert.deepEqual(unseenNotices(list, []), [`${tx(99)}:LOST`])
  assert.deepEqual(unseenNotices(list, [`${tx(99)}:LOST`]), [])
})
