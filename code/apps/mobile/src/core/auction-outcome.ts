import type { JobSummary } from '@poa/protocol'
import type { Address, Hex } from 'viem'

// Where the stake of each bid is, from the BidPlaced events of the contract. The next bid on a job
// refunds the previous best bidder in its own transaction (IProofOfAid.placeBid).

/** One BidPlaced event. Addresses in lowercase. */
export type BidEvent = { jobId: Hex; bidder: Address; amountWei: string; txHash: Hex }

/** What the chain says about the bids of one account. */
export type BidHistory = {
  /** Every BidPlaced event of each job the account bid on, in chain order. */
  bids: BidEvent[]
  /** Transactions with a PayoutDeferred event for the account: the transfer failed, the amount is claimable. */
  deferredTxs: Hex[]
}

/** A bid of this phone, as the app records it before and after its block. */
export type LocalBidRecord = { jobId: Hex; amountWei: string; txHash: Hex; status: 'pending' | 'confirmed' | 'reverted' }

export type OutcomeKind = 'PENDING' | 'LEADING' | 'OUTBID' | 'LOST' | 'WON'

/** A returned stake. `txHash` is null when only the phone's record shows the bid (the chain read failed or lags). */
export type StakeRefund = { stakeWei: string; txHash: Hex | null; deferred: boolean }

export type AuctionOutcome = {
  kind: OutcomeKind
  /** Lowest bid of the account on this job. */
  myBestBidWei: string | null
  refunds: StakeRefund[]
  returnedWei: string
  /** Part of `returnedWei` that waits in the claimable balance. */
  deferredWei: string
}

const same = (a: string | null | undefined, b: string | null | undefined) => a != null && b != null && a.toLowerCase() === b.toLowerCase()

const minWei = (values: string[]): string | null => (values.length === 0 ? null : values.reduce((a, b) => (BigInt(b) < BigInt(a) ? b : a)))

/** The outcome of one auction for `me`, or null when `me` never bid on it. */
export function auctionOutcome(job: JobSummary, me: Address | undefined, history: BidHistory | null, local: LocalBidRecord[]): AuctionOutcome | null {
  if (me === undefined) return null
  const events = (history?.bids ?? []).filter((b) => same(b.jobId, job.jobId))
  const mine = local.filter((b) => same(b.jobId, job.jobId) && b.status !== 'reverted')
  const onChain = events.filter((e) => same(e.bidder, me))
  // A confirmed bid that the event read does not show yet (a lagging RPC, or no read at all).
  const unseen = mine.filter((b) => b.status === 'confirmed' && !events.some((e) => same(e.txHash, b.txHash)))
  if (onChain.length === 0 && mine.length === 0) return null

  const stake = job.requiredStakeWei
  const deferred = new Set((history?.deferredTxs ?? []).map((h) => h.toLowerCase()))
  const refunds: StakeRefund[] = []
  events.forEach((event, i) => {
    const next = events[i + 1]
    if (!same(event.bidder, me) || next === undefined) return
    refunds.push({ stakeWei: stake, txHash: next.txHash, deferred: deferred.has(next.txHash.toLowerCase()) })
  })
  const leads = same(job.taker, me)
  // Without the event, a bid that no longer leads was refunded by a later bid: the transaction is unknown.
  const leadingBidUnseen = leads && !same(events.at(-1)?.bidder, me)
  const unseenRefunds = leadingBidUnseen ? unseen.slice(0, -1) : unseen
  unseenRefunds.forEach(() => refunds.push({ stakeWei: stake, txHash: null, deferred: false }))

  const kind: OutcomeKind = mine.some((b) => b.status === 'pending')
    ? 'PENDING'
    : leads
      ? job.state === 'OPEN'
        ? 'LEADING'
        : 'WON'
      : job.state === 'OPEN'
        ? 'OUTBID'
        : 'LOST'
  const sum = (list: StakeRefund[]) => list.reduce((total, r) => total + BigInt(r.stakeWei), 0n).toString()
  return {
    kind,
    myBestBidWei: minWei([...onChain.map((e) => e.amountWei), ...mine.map((b) => b.amountWei)]),
    refunds,
    returnedWei: sum(refunds),
    deferredWei: sum(refunds.filter((r) => r.deferred)),
  }
}

export type MyAuction = { job: JobSummary; outcome: AuctionOutcome }

/** Every auction `me` bid on, with its outcome. Not won and outbid first, then the rest, each by leg. */
export function myAuctions(jobs: JobSummary[], me: Address | undefined, history: BidHistory | null, local: LocalBidRecord[]): MyAuction[] {
  const order: Record<OutcomeKind, number> = { LOST: 0, OUTBID: 1, PENDING: 2, LEADING: 3, WON: 4 }
  return jobs
    .flatMap((job) => {
      const outcome = auctionOutcome(job, me, history, local)
      return outcome === null ? [] : [{ job, outcome }]
    })
    .sort((a, b) => order[a.outcome.kind] - order[b.outcome.kind] || a.job.leg - b.job.leg)
}

/** Key of an outcome the bidder should notice. The tab icon counts the keys not yet seen. */
export const noticeKey = ({ job, outcome }: MyAuction): string | null =>
  outcome.kind === 'OUTBID' || outcome.kind === 'LOST' ? `${job.jobId}:${outcome.kind}` : null

export function unseenNotices(list: MyAuction[], seen: readonly string[]): string[] {
  return list.flatMap((a) => {
    const key = noticeKey(a)
    return key === null || seen.includes(key) ? [] : [key]
  })
}
