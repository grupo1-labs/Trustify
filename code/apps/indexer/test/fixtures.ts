// Fixture event lists: the seed scenarios as the indexer stores them.
import type { StoredEvent } from '@poa/protocol'
import { keccak256, stringToBytes, type Address, type Hex } from 'viem'

export const id = (text: string): Hex => keccak256(stringToBytes(text))
export const account = (n: number): Address => `0x${n.toString(16).padStart(40, '0')}` as Address

export const NGO = account(0xa1)
export const RELAYER = account(0xa2)
export const X = account(0xb1)
export const Z = account(0xb2)
export const RIVAL = account(0xb3)
export const BENEFICIARY = account(0xc1)
export const ORG_X = id('org/X')
export const ORG_Z = id('org/Z')
export const ORG_RIVAL = id('org/rival')

export const ZERO32: Hex = `0x${'0'.repeat(64)}`
export const BUDGET = 3_000_000_000_000_000n
export const STAKE = 1_000_000_000_000_000n

/** Builds events in chain order: one block per call of `tx`, one log index per event. */
export function chain(startBlock = 100, startSec = 1_790_000_000) {
  const events: StoredEvent[] = []
  let block = startBlock
  let n = 0
  function tx(from: Address, ...items: Array<[string, StoredEvent['args']]>) {
    block += 1
    const txHash = id(`tx/${++n}`)
    items.forEach(([event, args], logIndex) =>
      events.push({ blockNumber: block, logIndex, txHash, txFrom: from, blockTimeSec: startSec + (block - startBlock) * 12, event, args }),
    )
    return txHash
  }
  return { events, tx, time: () => startSec + (block - startBlock) * 12 }
}

type Chain = ReturnType<typeof chain>

export function register(c: Chain, pkg: Hex, beneficiary: Address = BENEFICIARY) {
  c.tx(NGO, [
    'PackageRegistered',
    {
      packageId: pkg,
      initialCustodian: NGO,
      contentsRoot: id(`${pkg}/contents`),
      beneficiary,
      receiptCommitment: ZERO32,
      head: id(`${pkg}/head0`),
    },
  ])
}

export function createJob(c: Chain, pkg: Hex, job: Hex, leg: number, biddingEnds: number) {
  c.tx(NGO, [
    'JobCreated',
    { jobId: job, packageId: pkg, kind: 1, leg, termsHash: id(`${job}/terms`), budget: BUDGET.toString(), requiredStake: STAKE.toString(), biddingEnds, deadline: biddingEnds + 86_400 },
  ])
}

export const bid = (c: Chain, job: Hex, bidder: Address, org: Hex, amount: bigint) =>
  c.tx(bidder, ['BidPlaced', { jobId: job, bidder, orgId: org, amount: amount.toString() }])

export const close = (c: Chain, job: Hex, winner: Address, winningBid: bigint) =>
  c.tx(RELAYER, ['AuctionClosed', { jobId: job, winner, winningBid: winningBid.toString(), refundedToNgo: (winner === account(0) ? BUDGET : BUDGET - winningBid).toString() }])

const OUTCOME = { ACCEPTED: 1, REJECTED: 2, ACCEPTED_WITH_EXCEPTION: 3, INCIDENT_REPORTED: 4 } as const

export function transfer(
  c: Chain,
  pkg: Hex,
  seq: number,
  from: Address,
  to: Address,
  jobId: Hex,
  outcome: keyof typeof OUTCOME,
  ...after: Array<[string, StoredEvent['args']]>
) {
  return c.tx(RELAYER, [
    'TransferRecorded',
    {
      packageId: pkg,
      from,
      to,
      seq,
      head: id(`${pkg}/head${seq}`),
      jobId,
      outcome: OUTCOME[outcome],
      contentsRoot: id(`${pkg}/contents${outcome === 'ACCEPTED_WITH_EXCEPTION' ? seq : ''}`),
      manifestHash: id(`${pkg}/manifest${seq}`),
      evidenceRoot: id(`${pkg}/evidence${seq}`),
      challenge: id(`${pkg}/challenge${seq}`),
    },
  ], ...after)
}

/** Package A: two legs, pickup, X → Z, delivery. All clean. Package B: X → Z with an exception. C: auction open. */
export function seedScenario() {
  const c = chain()
  const A = id('pkg/A')
  const B = id('pkg/B')
  const C = id('pkg/C')
  const [a1, a2, b1, b2, c1, c2] = ['a1', 'a2', 'b1', 'b2', 'c1', 'c2'].map((name) => id(`job/${name}`)) as [Hex, Hex, Hex, Hex, Hex, Hex]
  const start = c.time()
  register(c, A)
  createJob(c, A, a1, 1, start + 600)
  createJob(c, A, a2, 2, start + 600)
  register(c, B)
  createJob(c, B, b1, 1, start + 600)
  createJob(c, B, b2, 2, start + 600)
  register(c, C)
  createJob(c, C, c1, 1, start + 23 * 3600)
  createJob(c, C, c2, 2, start + 23 * 3600)

  bid(c, a1, RIVAL, ORG_RIVAL, 2_800_000_000_000_000n)
  bid(c, a1, X, ORG_X, 2_500_000_000_000_000n)
  bid(c, a2, Z, ORG_Z, 2_200_000_000_000_000n)
  bid(c, b1, RIVAL, ORG_RIVAL, 2_800_000_000_000_000n)
  bid(c, b1, X, ORG_X, 2_500_000_000_000_000n)
  bid(c, b2, Z, ORG_Z, 2_400_000_000_000_000n)
  bid(c, c1, RIVAL, ORG_RIVAL, 2_900_000_000_000_000n)
  bid(c, c1, X, ORG_X, 2_600_000_000_000_000n)

  close(c, a1, X, 2_500_000_000_000_000n)
  close(c, a2, Z, 2_200_000_000_000_000n)
  close(c, b1, X, 2_500_000_000_000_000n)
  close(c, b2, Z, 2_400_000_000_000_000n)

  transfer(c, A, 1, NGO, X, a1, 'ACCEPTED')
  transfer(c, A, 2, X, Z, a2, 'ACCEPTED', ['JobSettled', { jobId: a1, taker: X, reward: '2500000000000000', stake: STAKE.toString() }])
  transfer(
    c,
    A,
    3,
    Z,
    BENEFICIARY,
    ZERO32,
    'ACCEPTED',
    ['JobSettled', { jobId: a2, taker: Z, reward: '2200000000000000', stake: STAKE.toString() }],
    ['PackageStateChanged', { packageId: A, state: 2 }],
  )
  transfer(c, B, 1, NGO, X, b1, 'ACCEPTED')
  transfer(c, B, 2, X, Z, b2, 'ACCEPTED_WITH_EXCEPTION', ['JobDisputed', { jobId: b1, packageId: B, seq: 2, frozenAmount: '3500000000000000' }])
  return { events: c.events, A, B, C, jobs: { a1, a2, b1, b2, c1, c2 }, start, now: c.time() }
}
