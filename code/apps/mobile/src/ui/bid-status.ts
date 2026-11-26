import type { AuctionOutcome } from '../core/auction-outcome.ts'
import type { Tone } from './kit.tsx'

/** Short label of an outcome, for badges. The stake words say where the money is. */
export function outcomeBadge(outcome: AuctionOutcome | null): { label: string; tone: Tone } | null {
  if (outcome === null) return null
  const stake = outcome.deferredWei !== '0' ? 'stake claimable' : 'stake returned'
  switch (outcome.kind) {
    case 'PENDING':
      return { label: 'Your bid is pending', tone: 'info' }
    case 'LEADING':
      return { label: 'You lead', tone: 'ok' }
    case 'WON':
      return { label: 'You won', tone: 'ok' }
    case 'OUTBID':
      return { label: `Outbid · ${stake}`, tone: 'warn' }
    case 'LOST':
      return { label: `Not won · ${stake}`, tone: 'neutral' }
  }
}
