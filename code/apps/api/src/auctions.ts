import { asc, eq } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { JobKind, JobKindNames, JobState, JobStateNames, ROLES, ZERO_ADDRESS, ZERO_HASH, hashJson, routes } from '@poa/protocol'
import type { Hex } from 'viem'
import type { Deps } from './app.ts'
import { cachedJobReader, type JobView } from './chain.ts'
import { jobs, packages } from './db/schema.ts'
import { ApiFailure, handle } from './http.ts'
import { isWithdrawn } from './packages.ts'

type Row = typeof jobs.$inferSelect

const summary = (row: Row, job: JobView) => ({
  jobId: row.jobId as Hex,
  packageId: job.packageId,
  kind: JobKindNames[job.kind - 1]!,
  state: JobStateNames[job.state - 1]!,
  leg: job.leg,
  terms: row.terms,
  termsHash: job.termsHash,
  budgetWei: job.budget.toString(),
  requiredStakeWei: job.requiredStake.toString(),
  // Best bid while OPEN; winning bid afterwards; null without bids.
  rewardWei: job.reward === 0n ? null : job.reward.toString(),
  taker: job.taker === ZERO_ADDRESS ? null : job.taker,
  takerOrgId: job.takerOrg === ZERO_HASH ? null : job.takerOrg,
  biddingEndsSec: job.biddingEnds === 0n ? null : Number(job.biddingEnds),
  deadlineSec: Number(job.deadline),
  frozenWei: job.frozenAmount.toString(),
})

/** Every minute, the relayer closes the auctions whose bidding time has passed. Anyone could; the relayer pays. */
export async function closeExpiredAuctions(
  { db, chain, now }: Pick<Deps, 'db' | 'chain' | 'now'>,
  log: Pick<Console, 'error'>,
): Promise<void> {
  for (const { jobId } of await db.select({ jobId: jobs.jobId }).from(jobs)) {
    const job = await chain.getJob(jobId as Hex)
    if (job.state !== JobState.OPEN || job.biddingEnds * 1000n > BigInt(now())) continue
    await chain.closeAuction(jobId as Hex).catch((error) => log.error(`closeAuction ${jobId}: ${(error as Error).message}`))
  }
}

export function auctionRoutes(app: FastifyInstance, deps: Deps): void {
  const { db, chain } = deps
  const ttl = deps.config.jobCacheMs ?? 0
  const readJob = (jobId: Hex) => chain.getJob(jobId)
  const boardJob = ttl > 0 ? cachedJobReader(readJob, deps.now, ttl) : readJob

  // The terms of a custody job that the NGO created on-chain. They must hash to termsHash.
  handle(app, routes.registerJob, async ({ body, caller }) => {
    if (!(await chain.hasRole(ROLES.NGO, caller.address))) throw new ApiFailure('FORBIDDEN', 'Only an NGO registers jobs.')
    const job = await chain.getJob(body.jobId)
    if (job.kind !== JobKind.CUSTODY) throw new ApiFailure('NOT_FOUND', 'No custody job has this id on-chain.')
    if (job.ngo.toLowerCase() !== caller.address) throw new ApiFailure('FORBIDDEN', 'Only the NGO that created the job registers its terms.')
    if (hashJson(body.terms) !== job.termsHash) throw new ApiFailure('HASH_MISMATCH', 'The terms do not hash to termsHash on-chain.')
    const [pkg] = await db.select().from(packages).where(eq(packages.packageId, job.packageId))
    if (!pkg) throw new ApiFailure('INVALID_STATE', 'Register the items of the package first.')
    if (await isWithdrawn(db, job.packageId)) throw new ApiFailure('INVALID_STATE', 'The NGO withdrew this package.')
    await db.insert(jobs).values({ jobId: body.jobId, packageId: job.packageId, leg: job.leg, terms: body.terms }).onConflictDoNothing()
    return { jobId: body.jobId, packageId: job.packageId, leg: job.leg }
  })

  // The job board: live state from the contract, terms from the NGO, checked against termsHash.
  handle(app, routes.listJobs, async ({ query, caller }) => {
    const rows = await db
      .select()
      .from(jobs)
      .where(query.packageId ? eq(jobs.packageId, query.packageId) : undefined)
      .orderBy(asc(jobs.packageId), asc(jobs.leg))
    const orgId = query.mine === 'true' ? await chain.orgOf(caller.address) : ZERO_HASH
    const views = await Promise.all(rows.map((row) => boardJob(row.jobId as Hex)))
    const listed = []
    for (const [i, row] of rows.entries()) {
      const job = views[i]!
      if (job.kind === JobKind.NONE) continue
      if (hashJson(row.terms) !== job.termsHash) {
        app.log.warn({ jobId: row.jobId }, 'the stored terms do not match termsHash on the contract')
        continue
      }
      const item = summary(row, job)
      if (query.state && item.state !== query.state) continue
      if (query.mine === 'true' && job.taker !== caller.address && (orgId === ZERO_HASH || job.takerOrg !== orgId)) continue
      listed.push(item)
    }
    return { jobs: listed }
  })
}
