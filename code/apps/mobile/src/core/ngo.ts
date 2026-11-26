import type { JobSummary } from '@poa/protocol'
import type { Address, Hex } from 'viem'

// What the NGO and its warehouse see: the NGO publishes auctions and does not bid; the warehouse
// holds each package until it hands it over to the winner of leg 1.

export type Viewer = { address: Address; orgId: Hex | null; roles: readonly string[] }

export type BidBlocker = 'OWN_AUCTION' | 'NGO_ACCOUNT' | 'BENEFICIARY_ACCOUNT' | 'NO_ORGANIZATION'

const same = (a: string | null | undefined, b: string | null | undefined) => a != null && b != null && a.toLowerCase() === b.toLowerCase()

/**
 * Why this account cannot bid on a job, or null. The contract checks again (UnknownOrganization, NotEligible).
 * `beneficiary`: the chain names this account as the beneficiary of a package (the API role may come later).
 */
export function bidBlocker(viewer: Viewer, jobNgo: Address | null, beneficiary = false): BidBlocker | null {
  if (same(jobNgo, viewer.address)) return 'OWN_AUCTION'
  if (viewer.roles.includes('NGO')) return 'NGO_ACCOUNT'
  if (viewer.orgId === null && (beneficiary || viewer.roles.includes('BENEFICIARY'))) return 'BENEFICIARY_ACCOUNT'
  if (viewer.orgId === null) return 'NO_ORGANIZATION'
  return null
}

export const BID_BLOCKER_TEXT: Record<BidBlocker, { title: string; body: string }> = {
  OWN_AUCTION: {
    title: 'Your auction',
    body: 'Carriers bid on it. When it closes, hand the package over to the winner in "My custody".',
  },
  NGO_ACCOUNT: {
    title: 'NGO accounts do not bid',
    body: 'The NGO publishes auctions, and carriers bid on them. Hand your packages over to the winners in "My custody".',
  },
  BENEFICIARY_ACCOUNT: {
    title: 'Beneficiaries do not bid',
    body: 'Carriers bid to bring the packages. Yours are in "My custody" under "Coming to you". When the last carrier arrives, scan its code there.',
  },
  NO_ORGANIZATION: {
    title: 'You cannot bid yet',
    body: 'Your account is not a member of a carrier organization. The identity attester registers it. Then sign out and sign in again.',
  },
}

const ACTIVE: JobSummary['state'][] = ['OPEN', 'AWARDED', 'IN_PROGRESS', 'AWAITING_VERIFICATION']

/** The job of a leg: the active one, else the last one listed (an earlier auction may have expired or been cancelled). */
export function jobOfLeg(jobs: JobSummary[], packageId: Hex, leg: number): JobSummary | null {
  const ofLeg = jobs.filter((j) => j.kind === 'CUSTODY' && same(j.packageId, packageId) && j.leg === leg)
  return ofLeg.find((j) => ACTIVE.includes(j.state)) ?? ofLeg.at(-1) ?? null
}

export type WarehouseStepKind = 'NO_AUCTION' | 'AUCTION_OPEN' | 'AUCTION_CLOSING' | 'HAND_OVER' | 'NO_WINNER'

/** The next step for a package that is still in the warehouse: the state of the auction of leg 1. */
export function warehouseStep(packageId: Hex, jobs: JobSummary[], nowSec: number): { kind: WarehouseStepKind; job: JobSummary | null } {
  const job = jobOfLeg(jobs, packageId, 1)
  if (job === null) return { kind: 'NO_AUCTION', job }
  switch (job.state) {
    case 'OPEN':
      return { kind: job.biddingEndsSec !== null && nowSec >= job.biddingEndsSec ? 'AUCTION_CLOSING' : 'AUCTION_OPEN', job }
    case 'AWARDED':
      return { kind: 'HAND_OVER', job }
    case 'EXPIRED':
    case 'CANCELLED':
    case 'ABANDONED':
    case 'OVERDUE':
    case 'RESOLVED':
      // No winner will pick up: the leg needs a new auction.
      return { kind: 'NO_WINNER', job }
    default:
      // The leg already started: the package leaves the warehouse with the next block.
      return { kind: 'HAND_OVER', job }
  }
}

export type JobMoney = { escrowWei: bigint; paidWei: bigint; frozenWei: bigint; returnedWei: bigint; arbiterSplit: boolean }

/**
 * Where the budget of one auction is. Escrow: waits for the auction or the handover. Paid: the winning bid of a
 * settled leg. Frozen: waits for the arbiter (it includes the carrier's stake). Returned: back to the NGO.
 */
export function jobMoney(job: JobSummary): JobMoney {
  const budget = BigInt(job.budgetWei)
  const reward = BigInt(job.rewardWei ?? '0')
  const money: JobMoney = { escrowWei: 0n, paidWei: 0n, frozenWei: 0n, returnedWei: 0n, arbiterSplit: false }
  switch (job.state) {
    case 'OPEN':
      money.escrowWei = budget
      break
    case 'EXPIRED':
    case 'CANCELLED':
      money.returnedWei = budget
      break
    case 'AWARDED':
    case 'IN_PROGRESS':
    case 'AWAITING_VERIFICATION':
      money.escrowWei = reward
      money.returnedWei = budget - reward
      break
    case 'COMPLETED':
      money.paidWei = reward
      money.returnedWei = budget - reward
      break
    case 'DISPUTED':
    case 'ABANDONED':
    case 'OVERDUE':
      money.frozenWei = BigInt(job.frozenWei)
      money.returnedWei = budget - reward
      break
    case 'RESOLVED':
      money.returnedWei = budget - reward
      money.arbiterSplit = true
      break
  }
  return money
}

export function totalMoney(jobs: JobSummary[]): JobMoney {
  return jobs.map(jobMoney).reduce(
    (sum, m) => ({
      escrowWei: sum.escrowWei + m.escrowWei,
      paidWei: sum.paidWei + m.paidWei,
      frozenWei: sum.frozenWei + m.frozenWei,
      returnedWei: sum.returnedWei + m.returnedWei,
      arbiterSplit: sum.arbiterSplit || m.arbiterSplit,
    }),
    { escrowWei: 0n, paidWei: 0n, frozenWei: 0n, returnedWei: 0n, arbiterSplit: false },
  )
}
