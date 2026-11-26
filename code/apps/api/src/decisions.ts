import { and, asc, eq, inArray } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { contentsRoot, routes } from '@poa/protocol'
import type { Deps } from './app.ts'
import { evidence, packageItems, sessions, type Decision } from './db/schema.ts'
import { ApiFailure, handle } from './http.ts'
import { loadSession, logEvent, requireState, sessionStatus } from './sessions.ts'

const invalid = (message: string) => new ApiFailure('VALIDATION_FAILED', message)

/** The items of a package with the baseline quantity, in a fixed order. */
export async function packageContents(db: Deps['db'], packageId: string) {
  const items = await db.select().from(packageItems).where(eq(packageItems.packageId, packageId)).orderBy(asc(packageItems.position))
  if (items.length === 0) throw new ApiFailure('INVALID_STATE', 'The API does not know the contents of this package.')
  return items.map(({ itemId, description, salt, quantity }) => ({ itemId: itemId as `0x${string}`, description, salt: salt as `0x${string}`, quantity }))
}

/** Every evidence id must be a stored file of this session: stored before signed. */
async function requireEvidence(db: Deps['db'], sessionId: string, evidenceIds: string[]) {
  const unique = [...new Set(evidenceIds)]
  if (unique.length === 0) return
  const stored = await db
    .select({ evidenceId: evidence.evidenceId })
    .from(evidence)
    .where(and(eq(evidence.sessionId, sessionId), inArray(evidence.evidenceId, unique)))
  if (stored.length !== unique.length) throw new ApiFailure('EVIDENCE_MISSING', 'Upload every cited evidence file in this session first.')
}

export function decisionRoutes(app: FastifyInstance, deps: Deps): void {
  const { db, chain, now } = deps

  // What a participant needs: the receiver signs evidence with the challenge and counts against the baseline;
  // the sender reads the exception before it answers. The receiver can read it once its first scan binds it.
  handle(app, routes.getSessionContext, async ({ params, caller }) => {
    const session = await loadSession(deps, params.sessionId, caller.address)
    const report = session.kind === 'INCIDENT_REPORT'
    const contents = await packageContents(db, session.packageId)
    const decision = session.decision === null ? null : (({ decidedAt: _, ...request }) => request)(session.decision)
    return {
      sessionId: session.sessionId,
      kind: session.kind,
      packageId: session.packageId as `0x${string}`,
      role: caller.address === session.sender ? (report ? ('REPORTER' as const) : ('SENDER' as const)) : ('RECEIVER' as const),
      from: session.sender as `0x${string}`,
      to: (report ? session.sender : session.receiver) as `0x${string}` | null,
      toJobId: session.toJobId as `0x${string}`,
      challenge: { value: session.challenge as `0x${string}`, issuedAt: session.openedAt, expiresAt: session.expiresAt },
      contents: contents.map(({ itemId, description, quantity }) => ({ itemId, description, declaredQuantity: quantity })),
      decision,
      senderPosition: session.senderPosition,
    }
  })

  // Receiver: ACCEPT, ACCEPT_WITH_EXCEPTION or REJECT. Custodian in an incident report: REPORT_INCIDENT.
  handle(app, routes.postDecision, async ({ params, body, caller }) => {
    const session = await loadSession(deps, params.sessionId, caller.address)
    const report = session.kind === 'INCIDENT_REPORT'
    if (caller.address !== (report ? session.sender : session.receiver)) {
      throw new ApiFailure('FORBIDDEN', report ? 'Only the custodian reports an incident.' : 'Only the receiver decides a handover.')
    }
    if (!report && session.state === 'OPEN') throw new ApiFailure('PROXIMITY_INSUFFICIENT', 'The handover needs PL2: scan both QR codes.')
    requireState(session, [report ? 'OPEN' : 'PRESENCE_OK'])

    const { decision, received, exception, rejection } = body
    if (report !== (decision === 'REPORT_INCIDENT')) throw invalid(`${decision} does not belong to a ${session.kind} session.`)
    const counted = decision === 'ACCEPT_WITH_EXCEPTION' || decision === 'REPORT_INCIDENT'
    if (counted !== (exception !== null)) throw invalid('An exception goes with ACCEPT_WITH_EXCEPTION and REPORT_INCIDENT only.')
    if ((decision === 'REJECT') !== (rejection !== null)) throw invalid('A rejection goes with REJECT only.')
    if (!counted && received.length > 0) throw invalid(`${decision} keeps the baseline: send no received quantities.`)

    const items = await packageContents(db, session.packageId)
    const pkg = await chain.getPackage(session.packageId as `0x${string}`)
    if (pkg.contentsRoot !== contentsRoot(items)) throw new ApiFailure('INVALID_STATE', 'The contents of the API and of the contract differ.')

    let after = items
    if (counted) {
      const quantities = new Map(received.map((r) => [r.itemId, r.quantity]))
      if (quantities.size !== received.length || quantities.size !== items.length || items.some((i) => !quantities.has(i.itemId))) {
        throw invalid('List every item of the package once, with the quantity received.')
      }
      if (items.some((i) => quantities.get(i.itemId)! > i.quantity)) throw invalid('A received quantity cannot exceed the baseline.')
      // Items not taken stay with the sender and leave the baseline.
      if (exception!.notTaken.some((itemId) => quantities.get(itemId) !== 0)) throw invalid('An item not taken is received as zero.')
      if (exception!.affectedSeq !== null && (exception!.affectedSeq < 1 || exception!.affectedSeq > Number(pkg.seq))) {
        throw invalid('affectedSeq must cite an earlier link of this package.')
      }
      after = items.map((item) => ({ ...item, quantity: quantities.get(item.itemId)! }))
    }
    await requireEvidence(db, session.sessionId, [...(exception?.evidenceIds ?? []), ...(rejection?.evidenceIds ?? [])])

    const decidedAt = now()
    const state = decision === 'ACCEPT_WITH_EXCEPTION' ? ('DECIDED' as const) : ('READY_TO_SIGN' as const)
    const recorded: Decision = { decision, received, exception, rejection, decidedAt }
    const updated = await db
      .update(sessions)
      .set({ decision: recorded, state })
      .where(and(eq(sessions.sessionId, session.sessionId), eq(sessions.state, session.state)))
      .returning()
    if (updated.length === 0) throw new ApiFailure('INVALID_STATE', 'The session changed. Read it again.')
    await logEvent(db, session.sessionId, decidedAt, 'DECISION_RECORDED', { decision })
    return { state, contentsRootAfter: contentsRoot(after) }
  })

  // The sender acknowledges or contests the exception. Both parties sign either way.
  handle(app, routes.postSenderPosition, async ({ params, body, caller }) => {
    const session = await loadSession(deps, params.sessionId, caller.address)
    if (caller.address !== session.sender) throw new ApiFailure('FORBIDDEN', 'Only the sender answers an exception.')
    requireState(session, ['DECIDED'])
    await requireEvidence(db, session.sessionId, body.evidenceIds)
    const [updated] = await db
      .update(sessions)
      .set({ senderPosition: body, state: 'READY_TO_SIGN' })
      .where(and(eq(sessions.sessionId, session.sessionId), eq(sessions.state, 'DECIDED')))
      .returning()
    if (!updated) throw new ApiFailure('INVALID_STATE', 'The session changed. Read it again.')
    return sessionStatus(db, updated)
  })
}
