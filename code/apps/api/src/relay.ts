import { and, eq } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { deviceMessage, recordFromJson, routes, verifyDeviceSignature, type FinalizationRecord } from '@poa/protocol'
import { recoverAddress, type Hex } from 'viem'
import type { Deps } from './app.ts'
import { ChainRevert } from './chain.ts'
import { approvals, packageItems, sessions } from './db/schema.ts'
import { ApiFailure, handle } from './http.ts'
import { ownDevice } from './identity.ts'
import { ROLE_ORDER, loadSession, logEvent, requireState, sessionStatus, type Session } from './sessions.ts'

type Role = (typeof ROLE_ORDER)[number]

/** Who signs each outcome besides the notary. A rejection keeps custody: the sender does not sign it. */
const SIGNERS: Record<string, Role[]> = {
  ACCEPTED: ['SENDER', 'RECEIVER'],
  ACCEPTED_WITH_EXCEPTION: ['SENDER', 'RECEIVER'],
  REJECTED: ['RECEIVER'],
  INCIDENT_REPORTED: ['REPORTER'],
}

const signerOf = (session: Session, role: Role) =>
  role === 'RECEIVER' ? { address: session.receiver, deviceId: session.receiverDevice } : { address: session.sender, deviceId: session.senderDevice }

/** Notary co-signature and relay. Returns once the transaction is sent; the receipt arrives in the background. */
async function relay(deps: Deps, session: Session, log: FastifyInstance['log']): Promise<void> {
  const { db, chain, now } = deps
  const { record, digest } = session.manifest!
  const signed = (await db.select().from(approvals).where(eq(approvals.sessionId, session.sessionId))).sort(
    (a, b) => ROLE_ORDER.indexOf(a.role) - ROLE_ORDER.indexOf(b.role),
  )
  const signatureOf = (role: Role) => (signed.find((a) => a.role === role)?.participantSignature ?? '0x') as Hex
  const notarySignature = await chain.signDigest(digest)

  const fail = async (message: string) => {
    await db.update(sessions).set({ state: 'FAILED', error: { code: 'CHAIN_REVERTED', message } }).where(eq(sessions.sessionId, session.sessionId))
    await logEvent(db, session.sessionId, now(), 'FAILED', { message })
  }

  let txHash: Hex
  try {
    const fromSig = signatureOf(session.kind === 'INCIDENT_REPORT' ? 'REPORTER' : 'SENDER')
    txHash = await chain.submitTransfer(recordFromJson(record), fromSig, signatureOf('RECEIVER'), notarySignature)
  } catch (error) {
    // A revert names the custom error. Any other failure also ends the session: the custodian opens a new one.
    return fail(error instanceof ChainRevert ? error.errorName : `The relayer could not send the transaction: ${(error as Error).message}`)
  }
  await db.update(sessions).set({ state: 'SUBMITTED', txHash }).where(eq(sessions.sessionId, session.sessionId))
  await logEvent(db, session.sessionId, now(), 'SUBMITTED', { txHash })

  // Sepolia needs about 12 s per block. The apps poll GET /sessions/:id meanwhile.
  // ponytail: a restart loses this wait; resume SUBMITTED sessions at startup if restarts happen mid-demo.
  void (async () => {
    const receipt = await chain.waitForTransfer(txHash)
    if (receipt.status !== 'success') return fail('The transaction reverted on-chain.')
    const finalization: FinalizationRecord = {
      sessionId: session.sessionId,
      digest,
      approvals: signed.map(({ role, address, participantSignature, deviceId, deviceSignature, viewedAt, signedAt, receivedAt }) => ({
        role,
        address: address as Hex,
        participantSignature: participantSignature as Hex,
        deviceId: deviceId as Hex,
        deviceSignature: deviceSignature as Hex,
        viewedAt,
        signedAt,
        receivedAt,
      })),
      notarySignature,
      txHash,
      blockNumber: Number(receipt.blockNumber),
      blockTimeSec: receipt.blockTimeSec,
    }
    await db.transaction(async (tx) => {
      await tx.update(sessions).set({ state: 'CONFIRMED', finalization }).where(eq(sessions.sessionId, session.sessionId))
      // The custodian now answers for the received quantities: they become the baseline of the next link.
      for (const { itemId, receivedQuantity } of session.manifest!.manifest.contents) {
        await tx
          .update(packageItems)
          .set({ quantity: receivedQuantity })
          .where(and(eq(packageItems.packageId, session.packageId), eq(packageItems.itemId, itemId)))
      }
    })
    await logEvent(db, session.sessionId, now(), 'CONFIRMED', { txHash })
  })().catch((error) => log.error(error, 'relay: the confirmation failed'))
}

export function relayRoutes(app: FastifyInstance, deps: Deps): void {
  const { db, now } = deps

  // Participant signature (MetaMask, EIP-712) and device approval over the digest of the manifest.
  handle(app, routes.postSignatures, async ({ params, body, caller }) => {
    const receivedAt = now()
    const session = await loadSession(deps, params.sessionId, caller.address)
    if (!session.manifest) throw new ApiFailure('INVALID_STATE', 'Read the manifest first: GET /sessions/:id/manifest.')
    requireState(session, ['READY_TO_SIGN'])
    const { digest, manifest } = session.manifest
    const required = SIGNERS[manifest.transfer.outcome]!
    const signer = signerOf(session, body.role)
    if (signer.address !== caller.address || !manifest.participants.some((p) => p.role === body.role)) {
      throw new ApiFailure('FORBIDDEN', `The signed-in account is not the ${body.role} of this session.`)
    }
    if (!required.includes(body.role)) throw new ApiFailure('INVALID_STATE', `${manifest.transfer.outcome} needs signatures from ${required.join(' and ')} only.`)

    const participant = await recoverAddress({ hash: digest, signature: body.participantSignature }).catch(() => null)
    if (participant?.toLowerCase() !== caller.address) {
      throw new ApiFailure('SIGNATURE_INVALID', 'The participant signature is not over the digest of this manifest.')
    }
    const device = await ownDevice(db, body.deviceId, caller.address)
    if (body.deviceId !== signer.deviceId || !verifyDeviceSignature(device.certificate.devicePublicKey, deviceMessage.approval(digest), body.deviceSignature)) {
      throw new ApiFailure('SIGNATURE_INVALID', 'The session device did not approve this digest.')
    }

    const inserted = await db
      .insert(approvals)
      .values({ sessionId: session.sessionId, address: caller.address, receivedAt, ...body })
      .onConflictDoNothing()
      .returning()
    if (inserted.length === 0) throw new ApiFailure('INVALID_STATE', `${body.role} has already signed.`)

    const signedBy = (await db.select({ role: approvals.role }).from(approvals).where(eq(approvals.sessionId, session.sessionId))).map((a) => a.role)
    if (required.every((role) => signedBy.includes(role))) {
      const [ready] = await db
        .update(sessions)
        .set({ state: 'SIGNED' })
        .where(and(eq(sessions.sessionId, session.sessionId), eq(sessions.state, 'READY_TO_SIGN')))
        .returning()
      if (ready) await relay(deps, ready, app.log)
    }
    return sessionStatus(db, await loadSession(deps, params.sessionId, caller.address))
  })
}
