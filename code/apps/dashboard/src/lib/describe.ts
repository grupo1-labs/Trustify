// Plain words for chain events, states and alerts. Hashes stay out of these sentences.
import type { Alert, PackageDetail, PackageStatus, StoredEvent } from '@poa/protocol'
import type { Hex } from 'viem'
import { eth, until, when } from './format'
import { nameOf } from './labels'

export type Tone = 'neutral' | 'primary' | 'success' | 'info' | 'warning' | 'destructive' | 'returned'
export type Category = 'handover' | 'money' | 'auction' | 'state'
export type IconName =
  | 'registered'
  | 'auction'
  | 'bid'
  | 'awarded'
  | 'expired'
  | 'pickup'
  | 'handover'
  | 'delivered'
  | 'rejected'
  | 'incident'
  | 'exception'
  | 'paid'
  | 'frozen'
  | 'ruling'
  | 'returned'
  | 'state'
  | 'verify'
  | 'withdraw'

export type Described = {
  title: string
  detail: string | null
  tone: Tone
  icon: IconName
  category: Category
  /** Handovers open the drawer. */
  seq: number | null
}

export const STATUS: Record<PackageStatus, { label: string; tone: Tone; hint: string }> = {
  AT_ORIGIN: { label: 'At the warehouse', tone: 'neutral', hint: 'No carrier yet: the NGO holds the package.' },
  AUCTION: { label: 'Auction', tone: 'primary', hint: 'Carriers are bidding for the first leg.' },
  AWAITING_PICKUP: { label: 'Awaiting pickup', tone: 'info', hint: 'A carrier won the first leg and has not picked the package up.' },
  IN_TRANSIT: { label: 'In transit', tone: 'info', hint: 'A carrier holds the package.' },
  DELIVERED: { label: 'Delivered', tone: 'success', hint: 'The beneficiary signed the last handover.' },
  PENDING_VERIFICATION: { label: 'Delivered, pending verification', tone: 'warning', hint: 'Delivered without a phone. Two field verifiers must confirm it.' },
  VERIFIED: { label: 'Verified', tone: 'success', hint: 'Two field verifiers confirmed the delivery.' },
  DISPUTED: { label: 'Disputed', tone: 'destructive', hint: 'The verifiers disagree. The arbiter decides.' },
  NOT_DELIVERED: { label: 'Not delivered', tone: 'destructive', hint: 'The arbiter ruled that the package did not arrive.' },
}

const JOB_STATE: Record<string, { label: string; tone: Tone }> = {
  OPEN: { label: 'Auction open', tone: 'primary' },
  CANCELLED: { label: 'Cancelled', tone: 'neutral' },
  EXPIRED: { label: 'Expired, no bids', tone: 'warning' },
  AWARDED: { label: 'Awarded', tone: 'info' },
  ABANDONED: { label: 'Renounced', tone: 'destructive' },
  IN_PROGRESS: { label: 'Carrying', tone: 'info' },
  AWAITING_VERIFICATION: { label: 'Awaiting verification', tone: 'warning' },
  COMPLETED: { label: 'Paid', tone: 'success' },
  DISPUTED: { label: 'Frozen', tone: 'destructive' },
  OVERDUE: { label: 'Overdue', tone: 'warning' },
  RESOLVED: { label: 'Resolved', tone: 'neutral' },
}
export const jobState = (state: string) => JOB_STATE[state] ?? { label: state, tone: 'neutral' as Tone }

const OUTCOME: Record<string, { label: string; tone: Tone }> = {
  ACCEPTED: { label: 'Accepted', tone: 'success' },
  ACCEPTED_WITH_EXCEPTION: { label: 'Accepted with exception', tone: 'warning' },
  REJECTED: { label: 'Rejected', tone: 'destructive' },
  INCIDENT_REPORTED: { label: 'Incident reported', tone: 'warning' },
}
export const outcome = (value: string) => OUTCOME[value] ?? { label: value, tone: 'neutral' as Tone }

const PACKAGE_STATE_WORDS = ['In custody', 'Delivered', 'Delivered, pending verification', 'Verified', 'Disputed', 'Not delivered']

/** Leg number of every job of the package, earlier auctions of a leg included. */
export function legsOf(detail: PackageDetail): Map<Hex, number> {
  const legs = new Map<Hex, number>()
  for (const event of detail.activity) if (event.event === 'JobCreated') legs.set(event.args.jobId as Hex, Number(event.args.leg))
  return legs
}

export function describe(event: StoredEvent, detail: PackageDetail, legs = legsOf(detail)): Described {
  const a = event.args
  const leg = legs.get(a.jobId as Hex)
  const legName = leg ? `Leg ${leg}` : 'Verification'
  const base = { detail: null, seq: null } as const
  switch (event.event) {
    case 'PackageRegistered':
      return { ...base, title: 'Registered', detail: `By ${nameOf(event.txFrom)}, first custodian ${nameOf(String(a.initialCustodian))}`, tone: 'primary', icon: 'registered', category: 'state' }
    case 'BeneficiaryChanged':
      return { ...base, title: 'Beneficiary changed', detail: `From ${nameOf(String(a.previous))} to ${nameOf(String(a.beneficiary))}`, tone: 'warning', icon: 'registered', category: 'state' }
    case 'JobCreated':
      return {
        ...base,
        title: `${legName} auction opened`,
        detail: `Budget ${eth(String(a.budget))} in escrow · stake ${eth(String(a.requiredStake))} · bids until ${when(Number(a.biddingEnds))}`,
        tone: 'primary',
        icon: 'auction',
        category: 'auction',
      }
    case 'BidPlaced': {
      const job = detail.legs.find((l) => l.jobId === a.jobId)
      const lowest = job?.taker === a.bidder && job.rewardWei === a.amount
      return { ...base, title: `Bid ${eth(String(a.amount))}${lowest ? ' · lowest' : ''}`, detail: `${legName} · ${nameOf(String(a.bidder))}`, tone: 'neutral', icon: 'bid', category: 'auction' }
    }
    case 'AuctionClosed':
      return BigInt(String(a.winningBid)) === 0n && /^0x0+$/.test(String(a.winner))
        ? { ...base, title: `${legName} auction expired without bids`, detail: `${eth(String(a.refundedToNgo))} back to the NGO`, tone: 'warning', icon: 'expired', category: 'auction' }
        : {
            ...base,
            title: `${legName} awarded to ${nameOf(String(a.winner))}`,
            detail: `Winning bid ${eth(String(a.winningBid))} · ${eth(String(a.refundedToNgo))} back to the NGO`,
            tone: 'info',
            icon: 'awarded',
            category: 'auction',
          }
    case 'JobCancelled':
      return { ...base, title: `${legName} auction cancelled`, detail: `${eth(String(a.refundedToNgo))} back to the NGO`, tone: 'neutral', icon: 'returned', category: 'money' }
    case 'JobAbandoned':
      return { ...base, title: `${nameOf(String(a.taker))} renounced ${legName.toLowerCase()}`, detail: `Stake ${eth(String(a.frozenStake))} frozen for the arbiter · reward back to the NGO`, tone: 'destructive', icon: 'frozen', category: 'money' }
    case 'TransferRecorded': {
      const link = detail.links.find((l) => l.txHash === event.txHash && l.seq === Number(a.seq))
      const from = nameOf(String(a.from))
      const to = nameOf(String(a.to), 'Beneficiary without a phone')
      const result = outcome(link?.outcome ?? '')
      const seq = Number(a.seq)
      switch (link?.kind) {
        case 'PICKUP':
          return { title: `Pickup · ${from} → ${to}`, detail: result.label, tone: result.tone, icon: 'pickup', category: 'handover', seq }
        case 'DELIVERY':
          return { title: `Delivered · ${from} → ${to}`, detail: result.label, tone: result.tone === 'success' ? 'success' : result.tone, icon: 'delivered', category: 'handover', seq }
        case 'REJECTION':
          return { title: `Handover #${seq} rejected by ${to}`, detail: `The package stays with ${from}`, tone: 'destructive', icon: 'rejected', category: 'handover', seq }
        case 'INCIDENT':
          return { title: `Incident reported by ${from}`, detail: 'The custody does not change. The leg freezes at the next handover.', tone: 'warning', icon: 'incident', category: 'handover', seq }
        default:
          return {
            title: `Handover #${seq} · ${from} → ${to}`,
            detail: result.label,
            tone: result.tone,
            icon: link?.outcome === 'ACCEPTED_WITH_EXCEPTION' ? 'exception' : 'handover',
            category: 'handover',
            seq,
          }
      }
    }
    case 'JobSettled':
      return {
        ...base,
        title: `${legName} paid · ${eth(String(a.reward))}`,
        detail: `To ${nameOf(String(a.taker))}, plus the stake ${eth(String(a.stake))} back`,
        tone: 'success',
        icon: 'paid',
        category: 'money',
      }
    case 'JobDisputed':
      return { ...base, title: `${legName} frozen · ${eth(String(a.frozenAmount))}`, detail: 'Reward and stake wait for the arbiter', tone: 'destructive', icon: 'frozen', category: 'money' }
    case 'DisputeResolved':
      return {
        ...base,
        title: `Arbiter ruled on ${legName.toLowerCase()}`,
        detail: `${eth(String(a.toTaker))} to the carrier · ${eth(String(a.toNgo))} to the NGO`,
        tone: 'neutral',
        icon: 'ruling',
        category: 'money',
      }
    case 'PackageStateChanged':
      return { ...base, title: `Package ${PACKAGE_STATE_WORDS[Number(a.state) - 1]?.toLowerCase() ?? 'state changed'}`, detail: null, tone: Number(a.state) === 2 ? 'success' : 'neutral', icon: 'state', category: 'state' }
    case 'PayoutDeferred':
      return { ...base, title: `Payment to ${nameOf(String(a.account))} deferred`, detail: `${eth(String(a.amount))} stays claimable with withdraw`, tone: 'warning', icon: 'withdraw', category: 'money' }
    case 'VerifierAssigned':
      return { ...base, title: 'Field verifier assigned', detail: nameOf(String(a.verifier)), tone: 'neutral', icon: 'verify', category: 'state' }
    case 'AssignmentAccepted':
      return { ...base, title: 'Field verifier accepted', detail: `Stake ${eth(String(a.stake))}`, tone: 'neutral', icon: 'verify', category: 'state' }
    case 'AssessmentCommitted':
      return { ...base, title: 'Assessment committed', detail: nameOf(String(a.verifier)), tone: 'neutral', icon: 'verify', category: 'state' }
    case 'AssessmentRevealed':
      return { ...base, title: `Assessment revealed · ${Number(a.verdict) === 1 ? 'confirmed' : 'not confirmed'}`, detail: nameOf(String(a.verifier)), tone: Number(a.verdict) === 1 ? 'success' : 'destructive', icon: 'verify', category: 'state' }
    default:
      return { ...base, title: event.event, detail: null, tone: 'neutral', icon: 'state', category: 'state' }
  }
}

/** One line for an alert, in the words of the NGO. */
export function describeAlert(alert: Alert, now = Date.now()): { title: string; detail: string; tone: Tone; icon: IconName } {
  const leg = alert.leg ? `Leg ${alert.leg}` : 'Verification'
  const who = alert.account ? nameOf(alert.account) : null
  switch (alert.kind) {
    case 'LEG_FROZEN': {
      const cause =
        alert.cause === 'EXCEPTION'
          ? `Handover #${alert.seq}: accepted with exception`
          : alert.cause === 'INCIDENT'
            ? 'An incident was reported during the leg'
            : alert.cause === 'VERIFICATION'
              ? 'The field verifiers disagree'
              : 'Frozen at a handover'
      return { title: `${cause}`, detail: `${leg} frozen · ${eth(alert.amountWei)} waits for the arbiter${who ? ` · carrier ${who}` : ''}`, tone: 'destructive', icon: 'exception' }
    }
    case 'LEG_ABANDONED':
      return { title: `${who ?? 'The winner'} renounced ${leg.toLowerCase()}`, detail: `Stake ${eth(alert.amountWei)} frozen · publish the leg again`, tone: 'destructive', icon: 'frozen' }
    case 'INCIDENT':
      return { title: `Incident reported by ${who ?? 'the carrier'}`, detail: `${leg} will freeze at the next handover`, tone: 'warning', icon: 'incident' }
    case 'REJECTION':
      return { title: `Handover #${alert.seq} rejected`, detail: `${who ?? 'The receiver'} refused the package. It stays with the sender.`, tone: 'warning', icon: 'rejected' }
    case 'LEG_OVERDUE':
      return { title: `${leg} is overdue`, detail: `The delivery deadline passed${who ? ` · carrier ${who}` : ''}`, tone: 'warning', icon: 'expired' }
    case 'AUCTION_UNCLOSED':
      return { title: `${leg} auction ended`, detail: `${alert.bids ?? 0} bids · waiting for anyone to close it`, tone: 'warning', icon: 'auction' }
    case 'AUCTION_EXPIRED':
      return { title: `${leg} auction expired without bids`, detail: 'The budget is back. Publish the leg again.', tone: 'warning', icon: 'expired' }
    case 'AUCTION_NO_BIDS':
      return { title: `${leg} auction has no bids`, detail: `Ends ${until(alert.atSec ?? 0, now)}`, tone: 'warning', icon: 'auction' }
    case 'AUCTION_ENDING':
      return { title: `${leg} auction ends ${until(alert.atSec ?? 0, now)}`, detail: `${alert.bids} bids · best ${eth(alert.amountWei)}${who ? ` by ${who}` : ''}`, tone: 'info', icon: 'auction' }
    case 'PAYOUT_DEFERRED':
      return { title: `Payment to ${who ?? 'a carrier'} deferred`, detail: `${eth(alert.amountWei)} is claimable with withdraw`, tone: 'info', icon: 'withdraw' }
    case 'PACKAGE_DISPUTED':
      return { title: 'Delivery disputed', detail: 'The field verifiers disagree. The arbiter decides.', tone: 'destructive', icon: 'ruling' }
  }
}
