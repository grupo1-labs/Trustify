import { and, asc, eq } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { AUDIT_BUNDLE_SCHEMA, Hex32, PackageState, ZERO_HASH, PackageStateNames, ROLES, contentsRoot, routes, type CustodyManifest } from '@poa/protocol'
import type { Address, Hex } from 'viem'
import type { Deps } from './app.ts'
import { packageItems, packageWithdrawals, packages, sessions } from './db/schema.ts'
import { ApiFailure, handle, parse } from './http.ts'

/** "4 of 5": totals of the items whose quantity changed; all items when none changed (for example, damage). */
function exceptionSummary(manifest: CustodyManifest) {
  if (!manifest.exception) return null
  const changed = manifest.contents.filter((item) => item.receivedQuantity !== item.declaredQuantity)
  const counted = changed.length > 0 ? changed : manifest.contents
  const total = (key: 'declaredQuantity' | 'receivedQuantity') => counted.reduce((sum, item) => sum + item[key], 0)
  return { reasonClass: manifest.exception.reasonClass, declared: total('declaredQuantity'), received: total('receivedQuantity') }
}

/** Legs checked before a withdrawal. The dashboard registers at most 3 legs; the seed registers 2. */
const LEGS_CHECKED = 8

const withdrawalOf = (row: typeof packageWithdrawals.$inferSelect) => ({
  packageId: row.packageId as Hex,
  withdrawnBy: row.withdrawnBy as Address,
  withdrawnAt: row.withdrawnAt,
  replacedBy: row.replacedBy as Hex | null,
})

/** True when the NGO withdrew the package. */
export async function isWithdrawn(db: Deps['db'], packageId: string): Promise<boolean> {
  return (await db.select({ packageId: packageWithdrawals.packageId }).from(packageWithdrawals).where(eq(packageWithdrawals.packageId, packageId))).length > 0
}

/** The links that the API relayed and the contract confirmed, in chain order. */
export async function confirmedLinks(db: Deps['db'], packageId: string) {
  const rows = await db
    .select()
    .from(sessions)
    .where(and(eq(sessions.packageId, packageId), eq(sessions.state, 'CONFIRMED')))
  return rows.sort((a, b) => a.manifest!.record.seq - b.manifest!.record.seq)
}

/** Restricted data (manifests, evidence): the participants of the confirmed links, the NGO and the arbiter. */
export async function mayAudit({ db, chain }: Deps, packageId: string, caller: Address): Promise<boolean> {
  const roles = await Promise.all([chain.hasRole(ROLES.NGO, caller), chain.hasRole(ROLES.ARBITER, caller)])
  if (roles.some(Boolean)) return true
  return (await confirmedLinks(db, packageId)).some((link) => link.sender === caller || link.receiver === caller)
}

export function packageRoutes(app: FastifyInstance, deps: Deps): void {
  const { db, chain, config } = deps

  handle(app, routes.getPackage, async ({ params }) => {
    const packageId = parse(Hex32, params.packageId, 'packageId')
    const pkg = await chain.getPackage(packageId)
    if (pkg.state === PackageState.NONE) throw new ApiFailure('NOT_FOUND', 'The package does not exist.')
    const links = (await confirmedLinks(db, packageId)).map((row) => {
      const { manifest, record, digest } = row.manifest!
      return {
        seq: record.seq,
        outcome: manifest.transfer.outcome,
        from: record.from,
        to: record.to,
        jobId: record.jobId,
        head: digest,
        contentsRoot: record.contentsRoot,
        manifestHash: record.manifestHash,
        evidenceRoot: record.evidenceRoot,
        proximityLevel: manifest.proximity.level,
        exception: exceptionSummary(manifest),
        txHash: row.finalization!.txHash,
        blockTimeSec: row.finalization!.blockTimeSec,
      }
    })
    return {
      packageId,
      state: PackageStateNames[pkg.state - 1]!,
      custodian: pkg.custodian,
      seq: Number(pkg.seq),
      head: pkg.head,
      contentsRoot: pkg.contentsRoot,
      activeJobId: pkg.activeJobId,
      links,
    }
  })

  // The NGO's off-chain part of a package it registered on-chain: the items with their salts, and the beneficiary.
  // Stored once, before the first link, and only if it reproduces the on-chain contents root.
  handle(app, routes.registerPackage, async ({ body, caller }) => {
    if (!(await chain.hasRole(ROLES.NGO, caller.address))) throw new ApiFailure('FORBIDDEN', 'Only an NGO registers packages.')
    const pkg = await chain.getPackage(body.packageId)
    if (pkg.state === PackageState.NONE) throw new ApiFailure('NOT_FOUND', 'Register the package on-chain first.')
    if (contentsRoot(body.items) !== pkg.contentsRoot) throw new ApiFailure('HASH_MISMATCH', 'The items do not hash to the contents root on-chain.')
    if (pkg.beneficiary.toLowerCase() !== body.beneficiary) throw new ApiFailure('HASH_MISMATCH', 'The beneficiary differs from the one on-chain.')

    const stored = await db.select().from(packageItems).where(eq(packageItems.packageId, body.packageId))
    if (stored.length > 0) return { packageId: body.packageId, items: stored.length }
    if (pkg.seq !== 0n) throw new ApiFailure('INVALID_STATE', 'The package already moved: its contents changed since registration.')
    await db.transaction(async (tx) => {
      await tx.insert(packages).values({ packageId: body.packageId, beneficiary: body.beneficiary }).onConflictDoNothing()
      await tx.insert(packageItems).values(body.items.map((item, position) => ({ packageId: body.packageId, position, ...item })))
    })
    return { packageId: body.packageId, items: body.items.length }
  })

  handle(app, routes.listWithdrawals, async () => {
    const rows = await db.select().from(packageWithdrawals).orderBy(asc(packageWithdrawals.withdrawnAt))
    return { packages: rows.map(withdrawalOf) }
  })

  // The chain cannot delete a package. The NGO withdraws one entered by mistake while nothing depends on it:
  // it holds the package, the package never moved, and every leg is free (auctions expired or cancelled).
  // After changeBeneficiary on-chain: the API's copy of the beneficiary (the role at sign-in) follows the chain.
  handle(app, routes.syncBeneficiary, async ({ params, caller }) => {
    const packageId = parse(Hex32, params.packageId, 'packageId')
    if (!(await chain.hasRole(ROLES.NGO, caller.address))) throw new ApiFailure('FORBIDDEN', 'Only an NGO syncs the beneficiary of a package.')
    const pkg = await chain.getPackage(packageId)
    if (pkg.state === PackageState.NONE) throw new ApiFailure('NOT_FOUND', 'The package does not exist.')
    const beneficiary = pkg.beneficiary as Address
    await db.insert(packages).values({ packageId, beneficiary }).onConflictDoUpdate({ target: packages.packageId, set: { beneficiary } })
    return { packageId, beneficiary }
  })

  handle(app, routes.withdrawPackage, async ({ params, body, caller }) => {
    const packageId = parse(Hex32, params.packageId, 'packageId')
    if (!(await chain.hasRole(ROLES.NGO, caller.address))) throw new ApiFailure('FORBIDDEN', 'Only an NGO withdraws packages.')
    const [stored] = await db.select().from(packageWithdrawals).where(eq(packageWithdrawals.packageId, packageId))
    if (stored) return withdrawalOf(stored)

    const pkg = await chain.getPackage(packageId)
    if (pkg.state === PackageState.NONE) throw new ApiFailure('NOT_FOUND', 'The package does not exist.')
    if (pkg.custodian !== caller.address) throw new ApiFailure('FORBIDDEN', 'Only the NGO that holds the package withdraws it.')
    if (pkg.state !== PackageState.IN_CUSTODY || pkg.seq !== 0n) throw new ApiFailure('INVALID_STATE', 'The package already moved: it cannot be withdrawn.')
    const legs = await Promise.all(Array.from({ length: LEGS_CHECKED }, (_, i) => chain.jobOfLeg(packageId, i + 1)))
    const held = legs.findIndex((jobId) => jobId !== ZERO_HASH)
    if (held >= 0) throw new ApiFailure('INVALID_STATE', `Leg ${held + 1} still has an auction or a winner. Cancel it first.`)

    if (body.replacedBy) {
      if (body.replacedBy === packageId) throw new ApiFailure('INVALID_STATE', 'A package cannot replace itself.')
      const replacement = await chain.getPackage(body.replacedBy)
      if (replacement.state === PackageState.NONE) throw new ApiFailure('NOT_FOUND', 'Register the corrected package on-chain first.')
      if (replacement.custodian !== caller.address) throw new ApiFailure('FORBIDDEN', 'The corrected package belongs to another account.')
    }
    const row = { packageId, withdrawnBy: caller.address, withdrawnAt: deps.now(), replacedBy: body.replacedBy }
    await db.insert(packageWithdrawals).values(row).onConflictDoNothing()
    const [saved] = await db.select().from(packageWithdrawals).where(eq(packageWithdrawals.packageId, packageId))
    return withdrawalOf(saved!)
  })

  // For verifiers and the arbiter. Evidence files are not inside: GET /evidence/:sha256 serves them.
  handle(app, routes.getAuditBundle, async ({ params, caller }) => {
    const packageId = parse(Hex32, params.packageId, 'packageId')
    if ((await chain.getPackage(packageId)).state === PackageState.NONE) throw new ApiFailure('NOT_FOUND', 'The package does not exist.')
    if (!(await mayAudit(deps, packageId, caller.address))) throw new ApiFailure('FORBIDDEN', 'Only participants, the NGO and the arbiter read the audit bundle.')
    const links = (await confirmedLinks(db, packageId)).map((row) => ({
      record: row.manifest!.record,
      manifest: row.manifest!.manifest,
      finalization: row.finalization!,
    }))
    return { schema: AUDIT_BUNDLE_SCHEMA as typeof AUDIT_BUNDLE_SCHEMA, chainId: config.chainId, contract: config.contract, packageId, links }
  })
}
