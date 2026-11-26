import type { JobSummary } from '@poa/protocol'
import type { Hex } from 'viem'
import type { Timeline } from './api-client.ts'
import { jobOfLeg } from './ngo.ts'

// What the beneficiary sees of a package addressed to it, and when a carrier may deliver to the beneficiary.

type Where = Pick<Timeline, 'packageId' | 'state' | 'seq' | 'activeJobId'>

const same = (a: string | null | undefined, b: string | null | undefined) => a != null && b != null && a.toLowerCase() === b.toLowerCase()

/** The legs of a package: the highest leg number among its custody jobs. 0 without jobs. */
export function legCount(packageId: Hex, jobs: JobSummary[]): number {
  return jobs.filter((j) => j.kind === 'CUSTODY' && same(j.packageId, packageId)).reduce((max, j) => Math.max(max, j.leg), 0)
}

/** The leg of the job in progress, or null when the NGO holds the package. */
export function currentLeg(pkg: Pick<Where, 'activeJobId'>, jobs: JobSummary[]): JobSummary | null {
  return jobs.find((j) => same(j.jobId, pkg.activeJobId)) ?? null
}

/**
 * The carrier may hand over to the beneficiary only on the last leg: its job is the last one of the route.
 * A package without jobs goes straight from the NGO to the beneficiary.
 */
export function isFinalDelivery(pkg: Pick<Where, 'packageId' | 'activeJobId'>, jobs: JobSummary[]): boolean {
  const legs = legCount(pkg.packageId, jobs)
  if (legs === 0) return true
  const job = currentLeg(pkg, jobs)
  return job !== null && job.leg === legs
}

export type DeliveryStepKind = 'AT_WAREHOUSE' | 'IN_TRANSIT' | 'LAST_LEG' | 'DELIVERED' | 'CLOSED'

/** Where a package addressed to the beneficiary is, and what the beneficiary does next. */
export function deliveryStep(pkg: Where, jobs: JobSummary[]): { kind: DeliveryStepKind; leg: JobSummary | null; legs: number } {
  const legs = legCount(pkg.packageId, jobs)
  const leg = currentLeg(pkg, jobs)
  if (pkg.state === 'DELIVERED' || pkg.state === 'DELIVERED_PENDING_VERIFICATION' || pkg.state === 'VERIFIED') return { kind: 'DELIVERED', leg, legs }
  if (pkg.state !== 'IN_CUSTODY') return { kind: 'CLOSED', leg, legs }
  if (pkg.seq === 0 || leg === null) return { kind: 'AT_WAREHOUSE', leg: jobOfLeg(jobs, pkg.packageId, 1), legs }
  return { kind: leg.leg === legs ? 'LAST_LEG' : 'IN_TRANSIT', leg, legs }
}
