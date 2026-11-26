// What the NGO can still change on a package. The chain decides: a package is never deleted, and an auction
// with bids stays. Pure, so that the rules have tests; the wallet flows are in registration.ts and republish.ts.
import type { JobTerms, Leg, PackageDetail } from '@poa/protocol'
import { formatEther, type Hex } from 'viem'
import { PLACES, parsePlace, placeText } from './places.ts'

/** The contract frees a leg after these states: the NGO may publish it again. */
const FREE: ReadonlyArray<Leg['state']> = ['EXPIRED', 'CANCELLED', 'ABANDONED']

export type CancelLeg = { leg: number; jobId: Hex }

/** Can the NGO withdraw (or replace) the package, and which auctions must it cancel first? */
export type PackageChange = { allowed: true; cancel: CancelLeg[] } | { allowed: false; reason: string }

export function packageChange(detail: PackageDetail): PackageChange {
  const { summary } = detail
  if (summary.state !== 'IN_CUSTODY' || summary.seq > 0) return { allowed: false, reason: 'The package already moved. Its history stays as it is.' }
  const cancel: CancelLeg[] = []
  for (const leg of detail.legs) {
    if (leg.kind !== 'CUSTODY' || FREE.includes(leg.state)) continue
    if (leg.state === 'OPEN' && leg.bids.length === 0) {
      cancel.push({ leg: leg.leg, jobId: leg.jobId })
      continue
    }
    return {
      allowed: false,
      reason:
        leg.state === 'OPEN'
          ? `Leg ${leg.leg} has bids. The contract keeps an auction with bids, because bidders rely on it.`
          : `Leg ${leg.leg} has a winner. Only a package without carriers can change.`,
    }
  }
  return { allowed: true, cancel }
}

/** An expired or cancelled auction, or a renounced award, frees the leg for a new auction. */
export const canPublishAgain = (detail: PackageDetail, leg: Leg) => detail.summary.state === 'IN_CUSTODY' && leg.kind === 'CUSTODY' && FREE.includes(leg.state)

/** The values of the package form. Places are ids of PLACES. */
export type PackageForm = {
  reference: string
  items: Array<{ description: string; quantity: number }>
  origin: string
  stops: string[]
  beneficiary: string
  budget: string
  stake: string
  instructions: string
}

/** The PLACES id of a terms place: the same text, else the same name. Unknown places keep the fallback. */
export function placeId(text: string | undefined, fallback: string): string {
  if (!text) return fallback
  const name = parsePlace(text).name
  return (PLACES.find((place) => placeText(place) === text) ?? PLACES.find((place) => place.name === name))?.id ?? fallback
}

/** "2 × Food box, 12 kg" back to an item. */
function itemOf(text: string): { description: string; quantity: number } | null {
  const match = /^(\d+) × (.+)$/.exec(text.trim())
  return match ? { quantity: Number(match[1]), description: match[2]! } : null
}

/**
 * The form of a correction: the old package's values. Terms from the API win over the labels of this browser.
 * The chain gives the beneficiary and the amounts.
 */
export function correctionForm(
  detail: PackageDetail,
  label: { name: string; legs: string[]; contents: string[] },
  terms: ReadonlyArray<{ leg: number; terms: JobTerms }>,
  defaults: PackageForm,
): PackageForm {
  const legs = detail.legs.filter((leg) => leg.kind === 'CUSTODY').sort((a, b) => a.leg - b.leg)
  const route = legs.map((leg) => {
    const known = terms.find((item) => item.leg === leg.leg)?.terms
    const [origin, destination] = known ? [known.origin, known.destination] : (label.legs[leg.leg - 1] ?? '').split(' → ')
    return { origin, destination }
  })
  const items = label.contents.map(itemOf).filter((item) => item !== null)
  const first = legs[0]
  const origin = placeId(route[0]?.origin, defaults.origin)
  return {
    reference: label.name,
    // Items registered in another browser are unknown here: the NGO types them again.
    items: items.length > 0 ? items : [{ description: '', quantity: 1 }],
    origin,
    stops: route.length > 0 ? route.map((leg, i) => placeId(leg.destination, defaults.stops[i] ?? defaults.stops.at(-1)!)) : defaults.stops,
    beneficiary: detail.summary.beneficiary ?? defaults.beneficiary,
    budget: first ? formatEther(BigInt(first.budgetWei)) : defaults.budget,
    stake: first ? formatEther(BigInt(first.requiredStakeWei)) : defaults.stake,
    instructions: terms.find((item) => item.terms.instructions)?.terms.instructions ?? defaults.instructions,
  }
}
