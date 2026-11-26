// The plan of a new package, from the form of the NGO. Pure: the wallet flow (registration.ts) sends it.
import { TERMS_SCHEMA, contentsRoot, hashJson, randomBytes32, type JobTerms } from '@poa/protocol'
import { isAddress, parseEther, type Address, type Hex } from 'viem'

export type PackageInput = {
  reference: string
  items: Array<{ description: string; quantity: number }>
  /** Places as "Name · address" (places.ts). The last stop is where the beneficiary receives the package. */
  origin: string
  stops: string[]
  beneficiary: string
  budgetEth: string
  stakeEth: string
  windowSec: number
  instructions: string
}

/** Bidding windows the NGO can choose. Short windows suit a live demo. */
export const WINDOWS = [
  { sec: 120, label: '2 minutes · live demo' },
  { sec: 300, label: '5 minutes' },
  { sec: 900, label: '15 minutes' },
  { sec: 3600, label: '1 hour' },
  { sec: 86_400, label: '24 hours' },
]

export type PlannedLeg = { leg: number; terms: JobTerms; termsHash: Hex; budgetWei: bigint; stakeWei: bigint }

export type PackagePlan = {
  reference: string
  packageId: Hex
  items: Array<{ itemId: Hex; description: string; salt: Hex; quantity: number }>
  contentsRoot: Hex
  beneficiary: Address
  windowSec: number
  legs: PlannedLeg[]
  /** A correction: the package that this one replaces. Its open auctions are cancelled first. */
  replaces?: { packageId: Hex }
}

function amount(text: string, what: string): bigint {
  let wei: bigint
  try {
    wei = parseEther(text.trim())
  } catch {
    throw new Error(`Enter the ${what} in ETH, for example 0.003.`)
  }
  if (wei <= 0n) throw new Error(`The ${what} must be more than zero.`)
  return wei
}

export function planPackage(input: PackageInput): PackagePlan {
  if (input.items.length === 0) throw new Error('Add at least one item.')
  for (const item of input.items) {
    if (item.description.trim() === '') throw new Error('Describe every item.')
    if (!Number.isInteger(item.quantity) || item.quantity < 1) throw new Error('Each quantity must be a whole number from 1.')
  }
  if (input.stops.length === 0) throw new Error('Add at least one stop.')
  if (input.stops.length > 3) throw new Error('A package has at most 3 legs in this form.')
  const places = [input.origin, ...input.stops].map((place) => place.trim())
  if (places.some((place) => place.length > 200)) throw new Error('A place has at most 200 characters.')
  if (places.some((place, i) => i > 0 && place === places[i - 1])) throw new Error('A leg cannot start and end at the same place.')
  if (!isAddress(input.beneficiary.trim())) throw new Error('Enter the wallet address of the beneficiary (0x…).')
  const budgetWei = amount(input.budgetEth, 'budget')
  const stakeWei = amount(input.stakeEth, 'stake')

  const items = input.items.map((item) => ({ itemId: randomBytes32(), description: item.description.trim(), salt: randomBytes32(), quantity: item.quantity }))
  const legs = input.stops.map((_, index): PlannedLeg => {
    const terms: JobTerms = {
      schema: TERMS_SCHEMA,
      kind: index === input.stops.length - 1 ? 'LAST_MILE' : 'TRANSPORT',
      origin: places[index]!,
      destination: places[index + 1]!,
      instructions: input.instructions.trim().slice(0, 2000),
    }
    return { leg: index + 1, terms, termsHash: hashJson(terms), budgetWei, stakeWei }
  })
  return {
    reference: input.reference.trim(),
    packageId: randomBytes32(),
    items,
    contentsRoot: contentsRoot(items),
    beneficiary: input.beneficiary.trim().toLowerCase() as Address,
    windowSec: input.windowSec,
    legs,
  }
}

// An interrupted registration resumes from the NGO's own browser: the salts exist nowhere else until the API has them.
// A correction resumes from the page of the package it replaces, so each one has its own key.
const pendingKey = (replaces?: Hex) => `poa.dashboard.pending-registration${replaces ? `:${replaces}` : ''}`

export function savePending(plan: PackagePlan) {
  try {
    const legs = plan.legs.map((leg) => ({ ...leg, budgetWei: leg.budgetWei.toString(), stakeWei: leg.stakeWei.toString() }))
    localStorage.setItem(pendingKey(plan.replaces?.packageId), JSON.stringify({ ...plan, legs }))
  } catch {
    // Storage can be blocked: the registration then cannot resume after a reload.
  }
}

export function loadPending(replaces?: Hex): PackagePlan | null {
  try {
    const raw = JSON.parse(localStorage.getItem(pendingKey(replaces)) ?? 'null') as (Omit<PackagePlan, 'legs'> & { legs: Array<PlannedLeg & { budgetWei: string; stakeWei: string }> }) | null
    if (!raw) return null
    return { ...raw, legs: raw.legs.map((leg) => ({ ...leg, budgetWei: BigInt(leg.budgetWei), stakeWei: BigInt(leg.stakeWei) })) }
  } catch {
    return null
  }
}

export function clearPending(replaces?: Hex) {
  try {
    localStorage.removeItem(pendingKey(replaces))
  } catch {
    // Nothing to clear.
  }
}
