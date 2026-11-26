import { randomUUID } from 'node:crypto'
import { and, asc, desc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import {
  CHALLENGE_TTL_MS,
  JobKind,
  JobState,
  NONCE_ROTATION_MS,
  NONCE_TTL_MS,
  PackageState,
  ZERO_ADDRESS,
  ZERO_HASH,
  deviceMessage,
  randomBytes32,
  routes,
  verifyDeviceSignature,
  type PresenceSignal,
  type SESSION_STATES,
} from '@poa/protocol'
import type { Address } from 'viem'
import { z } from 'zod'
import type { Deps } from './app.ts'
import { approvals, evidence, presenceNonces, sessionLog, sessions } from './db/schema.ts'
import { ApiFailure, failureCodes, handle, parse } from './http.ts'
import { ownDevice } from './identity.ts'
import { proximity, reaches } from './proximity.ts'

type SessionState = (typeof SESSION_STATES)[number]
export type Session = typeof sessions.$inferSelect

/** States that end when the challenge expires. After SIGNED, the on-chain deadline applies instead. */
const UNSIGNED: SessionState[] = ['OPEN', 'PRESENCE_OK', 'DECIDED', 'READY_TO_SIGN']

const isUniqueViolation = (error: unknown) =>
  [error, (error as { cause?: unknown })?.cause].some((e) => (e as { code?: string })?.code === '23505')

const notParticipant = () => new ApiFailure('FORBIDDEN', 'Only the participants of a session can use it.')

/** Loads a session, for one of its participants when `caller` is set. An unsigned session expires with its challenge. */
export async function loadSession({ db, now }: Deps, sessionId: string, caller?: Address): Promise<Session> {
  const id = parse(z.uuid(), sessionId, 'sessionId')
  const [session] = await db.select().from(sessions).where(eq(sessions.sessionId, id))
  if (!session) throw new ApiFailure('NOT_FOUND', 'The session does not exist.')
  if (caller !== undefined && caller !== session.sender && caller !== session.receiver) throw notParticipant()
  if (UNSIGNED.includes(session.state) && now() >= session.expiresAt) {
    await db.update(sessions).set({ state: 'EXPIRED' }).where(and(eq(sessions.sessionId, id), inArray(sessions.state, UNSIGNED)))
    return { ...session, state: 'EXPIRED' }
  }
  return session
}

/** Fails unless the session is in one of `states`. */
export function requireState(session: Session, states: SessionState[]): void {
  if (session.state === 'EXPIRED') throw new ApiFailure('EXPIRED', 'The session challenge has expired. Open a new session.')
  if (!states.includes(session.state)) {
    throw new ApiFailure('INVALID_STATE', `The session is ${session.state}; this step needs ${states.join(' or ')}.`)
  }
}

export const logEvent = (db: Pick<Deps['db'], 'insert'>, sessionId: string, at: number, event: string, detail?: object) =>
  db.insert(sessionLog).values({ sessionId, at, event, detail })

/** Number of stored evidence items of a session. */
const evidenceCount = async (db: Deps['db'], sessionId: string) =>
  (await db.select({ n: sql<number>`count(*)::int` }).from(evidence).where(eq(evidence.sessionId, sessionId)))[0]!.n

/** The accepted presence signals of a session, in the order they arrived. */
export async function sessionSignals(db: Deps['db'], sessionId: string): Promise<PresenceSignal[]> {
  const rows = await db
    .select({ signal: presenceNonces.signal })
    .from(presenceNonces)
    .where(and(eq(presenceNonces.sessionId, sessionId), isNotNull(presenceNonces.signal)))
    .orderBy(asc(presenceNonces.usedAt), asc(presenceNonces.nonce))
  return rows.map((row) => row.signal!)
}

export const ROLE_ORDER = ['SENDER', 'RECEIVER', 'REPORTER'] as const

/** GET /sessions/:id: what the apps poll. */
export async function sessionStatus(db: Deps['db'], session: Session) {
  const signals = await sessionSignals(db, session.sessionId)
  const current = signals.length > 0 ? proximity(signals) : null
  const signed = await db.select({ role: approvals.role }).from(approvals).where(eq(approvals.sessionId, session.sessionId))
  return {
    sessionId: session.sessionId,
    kind: session.kind,
    state: session.state,
    packageId: session.packageId as `0x${string}`,
    proximity: current && { level: current.level, locationStatus: current.locationStatus },
    evidenceCount: await evidenceCount(db, session.sessionId),
    decision: session.decision?.decision ?? null,
    signedBy: ROLE_ORDER.filter((role) => signed.some((a) => a.role === role)),
    txHash: session.txHash as `0x${string}` | null,
    error: session.error,
  }
}

/** The role of the caller in the presence step. The first scan of an authorized receiver binds it. */
async function presenceRole({ chain }: Deps, session: Session, caller: Address): Promise<'SENDER' | 'RECEIVER'> {
  if (caller === session.sender) return 'SENDER'
  if (caller === session.receiver) return 'RECEIVER'
  if (session.receiver !== null || session.kind !== 'HANDOVER') throw notParticipant()
  // The receiver is the beneficiary, or a member of the winner of the job that the receiver starts.
  const allowed =
    session.toJobId === ZERO_HASH
      ? (await chain.getPackage(session.packageId as `0x${string}`)).beneficiary === caller
      : await Promise.all([chain.getJob(session.toJobId as `0x${string}`), chain.orgOf(caller)]).then(
          ([job, org]) => org !== ZERO_HASH && org === job.takerOrg,
        )
  if (!allowed) throw new ApiFailure('FORBIDDEN', 'Only the beneficiary or a member of the winner of the job can receive.')
  return 'RECEIVER'
}

export function sessionRoutes(app: FastifyInstance, deps: Deps): void {
  const { db, chain, now } = deps

  // Session log: the outcome of every POST on a session (errors, interruptions and retries come from it).
  // onSend runs before the response leaves, so a client that reads the log after a call sees the row.
  app.addHook('onSend', async (request, reply, payload) => {
    const route = request.routeOptions.url
    const sessionId = (request.params as { sessionId?: string }).sessionId
    if (request.method !== 'POST' || !route?.startsWith('/sessions/:sessionId/') || !z.uuid().safeParse(sessionId).success) {
      return payload
    }
    const code = failureCodes.get(request)
    const detail = JSON.stringify({ route: route.split('/').at(-1), status: reply.statusCode, ...(code ? { code } : {}) })
    await db.execute(sql`
      insert into session_log (session_id, at, event, detail)
      select ${sessionId}, ${now()}, 'CALL', ${detail}::jsonb
      where exists (select 1 from sessions where session_id = ${sessionId})`)
    return payload
  })

  handle(app, routes.openSession, async ({ body, caller }) => {
    await ownDevice(db, body.deviceId, caller.address)
    const pkg = await chain.getPackage(body.packageId)
    if (pkg.state === PackageState.NONE) throw new ApiFailure('NOT_FOUND', 'The package does not exist.')
    if (pkg.state !== PackageState.IN_CUSTODY) throw new ApiFailure('INVALID_STATE', 'The package is not in custody.')
    if (pkg.custodian !== caller.address) throw new ApiFailure('FORBIDDEN', 'Only the current custodian opens a session.')

    if (body.kind === 'INCIDENT_REPORT') {
      if (body.toJobId !== ZERO_HASH) throw new ApiFailure('VALIDATION_FAILED', 'An incident report has no receiver job.')
    } else if (body.toJobId === ZERO_HASH) {
      // ponytail: delivery without a phone (to = 0) is an extension; add it with the verification jobs.
      if (pkg.beneficiary === ZERO_ADDRESS) throw new ApiFailure('INVALID_STATE', 'The package has no beneficiary account.')
    } else {
      const job = await chain.getJob(body.toJobId)
      // The contract accepts only the winner of the next leg: fail here, before anyone takes photos or signs.
      const senderLeg = pkg.activeJobId === ZERO_HASH ? 0 : (await chain.getJob(pkg.activeJobId)).leg
      if (job.packageId !== body.packageId || job.kind !== JobKind.CUSTODY || job.state !== JobState.AWARDED || job.leg !== senderLeg + 1) {
        throw new ApiFailure('INVALID_STATE', 'The receiver job must be the awarded custody job of the next leg of this package.')
      }
    }

    const sessionId = randomUUID()
    const openedAt = now()
    const session = {
      sessionId,
      kind: body.kind,
      state: 'OPEN' as const,
      packageId: body.packageId,
      toJobId: body.toJobId,
      sender: caller.address,
      senderDevice: body.deviceId,
      challenge: randomBytes32(),
      openedAt,
      expiresAt: openedAt + CHALLENGE_TTL_MS,
    }
    try {
      await db.transaction(async (tx) => {
        // The custodian restarts: earlier sessions that nobody signed end here.
        await tx
          .update(sessions)
          .set({ state: 'EXPIRED' })
          .where(and(eq(sessions.packageId, body.packageId), inArray(sessions.state, UNSIGNED)))
        await tx.insert(sessions).values(session)
        await logEvent(tx, sessionId, openedAt, 'SESSION_OPENED')
      })
    } catch (error) {
      if (isUniqueViolation(error)) throw new ApiFailure('INVALID_STATE', 'A signed link of this package is being recorded.')
      throw error
    }
    return { sessionId, challenge: session.challenge, expiresAt: session.expiresAt, serverTime: openedAt }
  })

  handle(app, routes.getSession, async ({ params, caller }) => sessionStatus(db, await loadSession(deps, params.sessionId, caller.address)))

  // Each participant shows its current nonce as a QR code. It rotates every 10 s and expires after 15 s.
  handle(app, routes.getNonce, async ({ params, caller }) => {
    const session = await loadSession(deps, params.sessionId, caller.address)
    if (session.kind !== 'HANDOVER') throw new ApiFailure('INVALID_STATE', 'An incident report has no presence step.')
    requireState(session, ['OPEN', 'PRESENCE_OK'])
    const role: 'SENDER' | 'RECEIVER' = caller.address === session.sender ? 'SENDER' : 'RECEIVER'

    const [latest] = await db
      .select()
      .from(presenceNonces)
      .where(and(eq(presenceNonces.sessionId, session.sessionId), eq(presenceNonces.role, role)))
      .orderBy(desc(presenceNonces.issuedAt))
      .limit(1)
    if (latest && latest.usedAt === null && now() < latest.issuedAt + NONCE_ROTATION_MS) {
      return { nonce: latest.nonce as `0x${string}`, issuedAt: latest.issuedAt, expiresAt: latest.expiresAt }
    }
    const issuedAt = now()
    const nonce = { nonce: randomBytes32(), sessionId: session.sessionId, role, issuedAt, expiresAt: issuedAt + NONCE_TTL_MS }
    await db.insert(presenceNonces).values(nonce)
    return { nonce: nonce.nonce, issuedAt, expiresAt: nonce.expiresAt }
  })

  // A participant scanned the QR code of the other one. The device key signs the statement.
  handle(app, routes.postPresence, async ({ params, body: { statement, deviceId, deviceSignature }, caller }) => {
    const receivedAt = now()
    const session = await loadSession(deps, params.sessionId)
    const role = await presenceRole(deps, session, caller.address)
    if (session.kind !== 'HANDOVER') throw new ApiFailure('INVALID_STATE', 'An incident report has no presence step.')
    requireState(session, ['OPEN', 'PRESENCE_OK'])
    if (statement.sessionId !== session.sessionId || statement.scannerRole !== role) {
      throw new ApiFailure('VALIDATION_FAILED', `The statement must name this session and the role ${role}.`)
    }

    const device = await ownDevice(db, deviceId, caller.address)
    const sessionDevice = role === 'SENDER' ? session.senderDevice : session.receiverDevice
    if (sessionDevice !== null && sessionDevice !== deviceId) throw new ApiFailure('FORBIDDEN', 'Use the same device for the whole session.')
    if (!verifyDeviceSignature(device.certificate.devicePublicKey, deviceMessage.presence(statement), deviceSignature)) {
      throw new ApiFailure('SIGNATURE_INVALID', 'The device signature does not match the statement.')
    }

    const [nonce] = await db
      .select()
      .from(presenceNonces)
      .where(and(eq(presenceNonces.nonce, statement.nonce), eq(presenceNonces.sessionId, session.sessionId)))
    if (!nonce || nonce.role === role) {
      throw new ApiFailure('VALIDATION_FAILED', 'The nonce must be a nonce of the other participant of this session.')
    }
    if (nonce.usedAt !== null) throw new ApiFailure('INVALID_STATE', 'The nonce was already used.')
    if (receivedAt >= nonce.expiresAt) throw new ApiFailure('EXPIRED', 'The nonce has expired. Scan the current QR code.')

    const signal: PresenceSignal = { statement, nonceIssuedAt: nonce.issuedAt, receivedAt, deviceId, deviceSignature }
    await db.transaction(async (tx) => {
      const used = await tx
        .update(presenceNonces)
        .set({ usedAt: receivedAt, signal })
        .where(and(eq(presenceNonces.nonce, nonce.nonce), isNull(presenceNonces.usedAt)))
        .returning()
      if (used.length === 0) throw new ApiFailure('INVALID_STATE', 'The nonce was already used.')
      if (role === 'RECEIVER' && session.receiver === null) {
        const bound = await tx
          .update(sessions)
          .set({ receiver: caller.address, receiverDevice: deviceId })
          .where(and(eq(sessions.sessionId, session.sessionId), isNull(sessions.receiver)))
          .returning()
        if (bound.length === 0) throw new ApiFailure('FORBIDDEN', 'Another account is the receiver of this session.')
      }
    })

    const current = proximity(await sessionSignals(db, session.sessionId))
    if (reaches(current.level)) {
      const verified = await db
        .update(sessions)
        .set({ state: 'PRESENCE_OK' })
        .where(and(eq(sessions.sessionId, session.sessionId), eq(sessions.state, 'OPEN')))
        .returning()
      if (verified.length > 0) await logEvent(db, session.sessionId, receivedAt, 'PROXIMITY_VERIFIED')
    }
    return { accepted: true, level: current.level, locationStatus: current.locationStatus }
  })
}
