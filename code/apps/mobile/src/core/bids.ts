import type { JobSummary } from '@poa/protocol'
import { parseEther } from 'viem'

// Bid rules of IProofOfAid.placeBid, checked before MetaMask opens. The contract checks them again.

/** Parses a decimal ETH amount typed by the user. Returns null for anything that is not an amount. */
export function parseEthAmount(text: string): bigint | null {
  const trimmed = text.trim().replace(',', '.')
  if (!/^(?:0|[1-9][0-9]*)(?:\.[0-9]{1,18})?$|^\.[0-9]{1,18}$/.test(trimmed)) return null
  try {
    return parseEther(trimmed.startsWith('.') ? `0${trimmed}` : trimmed)
  } catch {
    return null
  }
}

export type BidProblem = 'NOT_OPEN' | 'BIDDING_CLOSED' | 'ZERO' | 'ABOVE_BUDGET' | 'NOT_LOWER'

export const BID_PROBLEM_TEXT: Record<BidProblem, string> = {
  NOT_OPEN: 'The auction is not open.',
  BIDDING_CLOSED: 'The bidding time has ended.',
  ZERO: 'The bid must be above zero.',
  ABOVE_BUDGET: 'The bid must not be above the budget.',
  NOT_LOWER: 'The bid must be lower than the best bid.',
}

export function bidProblem(job: JobSummary, amountWei: bigint, nowSec: number): BidProblem | null {
  if (job.state !== 'OPEN') return 'NOT_OPEN'
  if (job.biddingEndsSec === null || nowSec >= job.biddingEndsSec) return 'BIDDING_CLOSED'
  if (amountWei <= 0n) return 'ZERO'
  if (amountWei > BigInt(job.budgetWei)) return 'ABOVE_BUDGET'
  if (job.rewardWei !== null && amountWei >= BigInt(job.rewardWei)) return 'NOT_LOWER'
  return null
}

/** Custom errors of IProofOfAid that placeBid and withdraw can raise, in words for the bidder. */
export const CONTRACT_ERROR_TEXT: Record<string, string> = {
  BidNotLower: 'Another bid is now lower. Refresh and bid again.',
  BidAboveBudget: 'The bid is above the budget.',
  BiddingClosed: 'The bidding time has ended.',
  WrongStake: 'The stake does not equal the required stake.',
  NotEligible: 'Your organization is not eligible: identity or insurance expired, or you are not a member.',
  UnknownOrganization: 'Your account is not a member of a carrier organization, so it cannot bid.',
  AdjacentLegConflict: 'Your organization holds the leg before or after this one.',
  ZeroAmount: 'The bid must be above zero.',
  InvalidJobState: 'The auction is not open.',
  UnknownJob: 'The contract does not know this job.',
  NothingToWithdraw: 'There is nothing to withdraw.',
}
