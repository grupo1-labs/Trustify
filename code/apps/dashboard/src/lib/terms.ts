// Where each leg goes. The terms of a job live off-chain with the NGO; the chain keeps termsHash = hashJson(terms).
import { hashJson, type JobTerms } from '@poa/protocol'
import type { Hex } from 'viem'

export type LegRoute = {
  origin: string
  destination: string
  kind: JobTerms['kind'] | null
  instructions: string | null
  /** verified: the API terms hash to the on-chain termsHash. mismatch: they do not. label: seed label only. */
  source: 'verified' | 'mismatch' | 'label'
}

export function legTerms(
  legs: ReadonlyArray<{ leg: number; jobId: Hex; termsHash: Hex }>,
  jobs: ReadonlyArray<{ jobId: Hex; terms: JobTerms }>,
  labels: readonly string[],
): Map<Hex, LegRoute> {
  const routes = new Map<Hex, LegRoute>()
  for (const leg of legs) {
    const job = jobs.find((item) => item.jobId === leg.jobId)
    if (job) {
      const { origin, destination, kind, instructions } = job.terms
      routes.set(leg.jobId, { origin, destination, kind, instructions, source: hashJson(job.terms) === leg.termsHash ? 'verified' : 'mismatch' })
      continue
    }
    const [origin, destination] = (labels[leg.leg - 1] ?? '').split(' → ')
    if (origin && destination) routes.set(leg.jobId, { origin, destination, kind: null, instructions: null, source: 'label' })
  }
  return routes
}

export const KIND_WORD: Record<JobTerms['kind'], string> = {
  TRANSPORT: 'Transport',
  LOCAL_DISTRIBUTION: 'Local distribution',
  LAST_MILE: 'Last mile',
  VERIFICATION: 'Verification',
}
