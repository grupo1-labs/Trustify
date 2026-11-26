// Registers a planned package: on-chain with the NGO's wallet, then the off-chain part in the API.
// Also withdraws a package: its open auctions are cancelled on-chain, then the API records the withdrawal.
import { ZERO_ADDRESS, ZERO_HASH } from '@poa/protocol'
import type { Address, Hex } from 'viem'
import { api } from './api'
import { latestBlockTime, read, reason, write } from './chain'
import type { CancelLeg } from './changes'
import { rememberPackage } from './labels'
import { parsePlace } from './places'
import type { PackagePlan } from './register'

export type StepState = 'waiting' | 'active' | 'done' | 'failed'
export type Step = { id: string; title: string; detail: string; state: StepState; txHash?: Hex; error?: string }
type Update = (id: string, patch: Partial<Step>) => void
/** update: patch one step. reset: replace the list, once the chain says which auctions to cancel. */
export type Progress = { update: Update; reset: (steps: Step[]) => void }

export const DELIVERY_WINDOW_SEC = 3 * 86_400

/** Tells the pages to reload the list of withdrawn packages. */
export const WITHDRAWN_EVENT = 'poa:withdrawn'

const cancelSteps = (cancel: CancelLeg[]): Step[] =>
  cancel.map(({ leg }) => ({ id: `cancel-${leg}`, title: `Cancel the leg ${leg} auction`, detail: 'Wallet: cancelJob · the budget comes back', state: 'waiting' }))

/** `cancel`: the open auctions of the package that a correction replaces. */
export function stepsOf(plan: PackagePlan, cancel: CancelLeg[] = []): Step[] {
  return [
    ...cancelSteps(cancel),
    { id: 'package', title: 'Register the package on-chain', detail: 'Wallet: registerPackage · contents root and beneficiary', state: 'waiting' },
    { id: 'items', title: 'Save the items in the API', detail: 'Checked against the contents root on-chain', state: 'waiting' },
    ...plan.legs.flatMap((leg): Step[] => [
      {
        id: `leg-${leg.leg}`,
        title: `Publish the leg ${leg.leg} auction`,
        detail: `Wallet: createJob · ${parsePlace(leg.terms.origin).name} → ${parsePlace(leg.terms.destination).name}`,
        state: 'waiting',
      },
      { id: `terms-${leg.leg}`, title: `Save the leg ${leg.leg} terms in the API`, detail: 'Checked against termsHash on-chain', state: 'waiting' },
    ]),
    ...(plan.replaces ? [{ id: 'replace', title: 'Withdraw the old package', detail: 'API · linked to this corrected package', state: 'waiting' as const }] : []),
  ]
}

export const withdrawalSteps = (cancel: CancelLeg[]): Step[] => [
  ...cancelSteps(cancel),
  { id: 'withdraw', title: 'Withdraw the package', detail: 'API · checked against the chain', state: 'waiting' },
]

async function runStep(update: Update, id: string, work: () => Promise<Hex | void>) {
  update(id, { state: 'active', error: undefined })
  try {
    const txHash = await work()
    update(id, { state: 'done', ...(txHash ? { txHash } : {}) })
  } catch (error) {
    update(id, { state: 'failed', error: reason(error) })
    throw error
  }
}

/** Legs read before a withdrawal: the same as the API checks. */
const LEGS_CHECKED = 8
const JOB_OPEN = 1

/**
 * The open auctions of a package, from the chain: the index can be a block behind. Throws when a leg has bids or
 * a winner: the contract keeps those, and the API refuses the withdrawal.
 */
async function openAuctions(packageId: Hex): Promise<CancelLeg[]> {
  const jobIds = await Promise.all(Array.from({ length: LEGS_CHECKED }, (_, i) => read<Hex>('jobOfLeg', [packageId, i + 1])))
  const cancel: CancelLeg[] = []
  for (const [i, jobId] of jobIds.entries()) {
    if (jobId === ZERO_HASH) continue
    const job = await read<{ state: number; taker: Address }>('getJob', [jobId])
    if (job.state !== JOB_OPEN) throw new Error(`Leg ${i + 1} has a winner. Only a package without carriers can change.`)
    if (job.taker !== ZERO_ADDRESS) throw new Error(`Leg ${i + 1} has bids. The contract keeps an auction with bids.`)
    cancel.push({ leg: i + 1, jobId })
  }
  return cancel
}

/** Cancels each open auction that still holds its leg. A retry skips the auctions already cancelled or expired. */
async function cancelAuctions(packageId: Hex, cancel: CancelLeg[], account: Address, update: Update) {
  for (const { leg, jobId } of cancel) {
    await runStep(update, `cancel-${leg}`, async () => {
      if ((await read<Hex>('jobOfLeg', [packageId, leg])) !== jobId) return
      return write(account, 'cancelJob', [jobId])
    })
  }
}

/**
 * Runs the steps in order and reports each change. A failed step stops the run; a new run skips the steps that
 * the chain or the API already hold, so the NGO can retry after a rejected signature.
 */
export async function runRegistration(plan: PackagePlan, account: Address, token: string, { update, reset }: Progress): Promise<void> {
  const step = (id: string, work: () => Promise<Hex | void>) => runStep(update, id, work)

  if (plan.replaces) {
    const cancel = await openAuctions(plan.replaces.packageId)
    reset(stepsOf(plan, cancel))
    await cancelAuctions(plan.replaces.packageId, cancel, account, update)
  }
  rememberPackage(plan)
  await step('package', async () => {
    const existing = await read<{ state: number }>('getPackage', [plan.packageId])
    if (existing.state !== 0) return
    return write(account, 'registerPackage', [plan.packageId, plan.contentsRoot, account, plan.beneficiary, ZERO_HASH])
  })
  await step('items', async () => {
    await api.registerPackage({ packageId: plan.packageId, beneficiary: plan.beneficiary, items: plan.items }, token)
  })
  for (const leg of plan.legs) {
    let jobId = await read<Hex>('jobOfLeg', [plan.packageId, leg.leg])
    await step(`leg-${leg.leg}`, async () => {
      if (jobId !== ZERO_HASH) return
      const biddingEnds = BigInt((await latestBlockTime()) + plan.windowSec)
      const hash = await write(account, 'createJob', [plan.packageId, leg.leg, leg.termsHash, leg.stakeWei, biddingEnds, biddingEnds + BigInt(DELIVERY_WINDOW_SEC)], leg.budgetWei)
      jobId = await read<Hex>('jobOfLeg', [plan.packageId, leg.leg])
      return hash
    })
    await step(`terms-${leg.leg}`, async () => {
      await api.registerJob({ jobId, terms: leg.terms }, token)
    })
  }
  const replaces = plan.replaces
  if (replaces) {
    await step('replace', async () => {
      await api.withdraw(replaces.packageId, plan.packageId, token)
      window.dispatchEvent(new Event(WITHDRAWN_EVENT))
    })
  }
}

/** Withdraws a package without a replacement. */
export async function runWithdrawal(packageId: Hex, account: Address, token: string, { update, reset }: Progress): Promise<void> {
  const cancel = await openAuctions(packageId)
  reset(withdrawalSteps(cancel))
  await cancelAuctions(packageId, cancel, account, update)
  await runStep(update, 'withdraw', async () => {
    await api.withdraw(packageId, null, token)
    window.dispatchEvent(new Event(WITHDRAWN_EVENT))
  })
}
