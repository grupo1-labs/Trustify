// Headless "phones" for scripts: the same use cases as the screens (src/core/flows.ts, src/core/review.ts),
// over real HTTP. A phone signs with a testnet key instead of MetaMask; everything else is the real API.
// Used by e2e-sepolia.ts and by the Sepolia seed of the indexer (apps/indexer/scripts/seed-sepolia.ts).
import { encodeQr, fileHash, type Location, type REASON_CLASSES, type SENDER_POSITIONS } from '@poa/protocol'
import type { Hex, PrivateKeyAccount } from 'viem'
import { createApiClient, type Transport } from '../src/core/api-client.ts'
import { deviceKeyFromSecret, generateDeviceSecret } from '../src/core/device-key.ts'
import {
  buildDecision,
  buildSenderPosition,
  enrolDevice,
  expectationsFor,
  joinByQr,
  openSession,
  readSessionQr,
  sendPresence,
  signIn,
  signReviewedRecord,
  submitSignature,
  uploadPhoto,
  uuidV4,
  type ChainTarget,
} from '../src/core/flows.ts'
import { reviewManifest } from '../src/core/review.ts'
import type { LocalSession } from '../src/core/session-state.ts'
import { accountSigner } from '../src/core/test-keys.ts'

export function check(ok: boolean, what: string): asserts ok {
  if (!ok) throw new Error(`✗ ${what}`)
}
export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** A place in 1e-7 degrees. The default is Málaga. */
export type Place = { latE7: number; lonE7: number }
const MALAGA: Place = { latE7: 367_213_000, lonE7: -44_214_000 }
const here = (place: Place, dLat = 0): Location => ({
  latE7: place.latE7 + dLat,
  lonE7: place.lonE7,
  accuracyM: 8,
  source: 'FUSED',
  observedAt: Date.now() - 500,
  mocked: false,
})

/** The bytes of a photo. Without one, a phone uploads a short text file. */
export type PhotoFile = { bytes: Uint8Array; mime: string }
export type PhotoSource = (phone: string, n: number) => PhotoFile

export type HandoverOptions = {
  place?: Place
  photos?: PhotoSource
  /** Receiver accepts with an exception on the first item; the sender answers it. */
  exception?: {
    missing: number
    reasonClass: (typeof REASON_CLASSES)[number]
    description: string
    position: (typeof SENDER_POSITIONS)[number]
    statement: string
  }
}

export type Headless = ReturnType<typeof headless>
export type Phone = Awaited<ReturnType<Headless['phone']>>

export function headless(apiUrl: string) {
  const files = new Map<string, Uint8Array>()

  function transport(): Transport {
    return async (request) => {
      const query = request.query && Object.keys(request.query).length > 0 ? `?${new URLSearchParams(request.query)}` : ''
      let body: string | FormData | undefined
      const headers: Record<string, string> = { ...request.headers }
      if (request.multipart !== null) {
        const form = new FormData()
        for (const [name, value] of Object.entries(request.multipart.fields)) form.append(name, value)
        const bytes = files.get(request.multipart.file.uri)!
        form.append('file', new Blob([new Uint8Array(bytes)], { type: request.multipart.file.type }), request.multipart.file.name)
        body = form
      } else if (request.json !== undefined) {
        headers['content-type'] = 'application/json'
        body = JSON.stringify(request.json)
      }
      const response = await fetch(`${apiUrl}${request.path}${query}`, { method: request.method, headers, body })
      const text = await response.text()
      return { status: response.status, body: text === '' ? null : JSON.parse(text) }
    }
  }

  async function phone(name: string, account: PrivateKeyAccount, target: ChainTarget, model = `${name} (script)`) {
    let token: string | null = null
    const api = createApiClient({ transport: transport(), token: () => token })
    const signer = accountSigner(account)
    const key = deviceKeyFromSecret(generateDeviceSecret())
    token = (await signIn(api, signer, target, Date.now)).token
    await enrolDevice(
      api,
      signer,
      key,
      target,
      { platform: 'android', osVersion: '16', appVersion: '0.1.0', model, connectivity: 'WIFI' },
      Date.now(),
    )
    let photos = 0
    async function photo(
      session: LocalSession,
      purpose: LocalSession['evidence'][number]['purpose'] = 'HANDOVER',
      place: Place = MALAGA,
      source?: PhotoSource,
    ) {
      const n = ++photos
      const file = source?.(name, n) ?? { bytes: new TextEncoder().encode(`${name} photo ${n} ${uuidV4()}`), mime: 'image/jpeg' }
      const uri = `file:///${name}/${n}`
      files.set(uri, file.bytes)
      const captured = { uri, sha256: fileHash(file.bytes), sizeBytes: file.bytes.length, capturedAt: Date.now() }
      const evidenceId = uuidV4()
      const { receipt } = await uploadPhoto(api, key, session, captured, evidenceId, here(place), file.mime)
      session.evidence.push({ evidenceId, ...captured, purpose, hashMs: 0, receipt, error: null })
      return evidenceId
    }
    return { name, account, address: signer.address, signer, key, api, photo }
  }

  async function reviewAndSign(p: Phone, session: LocalSession, target: ChainTarget) {
    const review = await reviewManifest(await p.api.getManifestRaw(session.sessionId), expectationsFor(session, p.address, target), Date.now())
    check(
      review.ok,
      `${p.name}: the review passes (${review.checks
        .filter((c) => !c.passed)
        .map((c) => `${c.id}: ${c.detail}`)
        .join('; ')})`,
    )
    await submitSignature(p.api, session, p.key, await signReviewedRecord(p.signer, p.key, review, Date.now(), Date.now))
    return review
  }

  async function confirmed(p: Phone, sessionId: string) {
    for (let i = 0; i < 90; i++) {
      const status = await p.api.getSession(sessionId)
      if (status.state === 'CONFIRMED') return status
      check(status.state !== 'FAILED' && status.state !== 'EXPIRED', `the session is ${status.state}: ${status.error?.message ?? ''}`)
      await sleep(3_000)
    }
    throw new Error('✗ no confirmation after 4.5 minutes')
  }

  /** One handover with the app flows: open, mutual QR with location, photos, decision, position, review, signatures. */
  async function handover(sender: Phone, receiver: Phone, packageId: Hex, toJobId: Hex, target: ChainTarget, options: HandoverOptions = {}) {
    const place = options.place ?? MALAGA
    const sent = await openSession(sender.api, { packageId, kind: 'HANDOVER', toJobId, deviceId: sender.key.deviceId }, Date.now())
    const senderCode = await sender.api.getNonce(sent.sessionId)
    const joined = await joinByQr(receiver.api, receiver.key, encodeQr(sent.sessionId, senderCode.nonce), here(place, 40), Date.now())
    const received = joined.session
    const receiverCode = await receiver.api.getNonce(received.sessionId)
    const read = readSessionQr(encodeQr(received.sessionId, receiverCode.nonce), sent.sessionId, [senderCode.nonce])
    check('nonce' in read, 'the sender reads the code of the receiver')
    const presence = await sendPresence(sender.api, sender.key, {
      sessionId: sent.sessionId,
      scannerRole: 'SENDER',
      nonce: read.nonce,
      location: here(place),
      scannedAt: Date.now(),
    })
    await sender.photo(sent, 'HANDOVER', place, options.photos)
    const exception = options.exception
    if (exception) {
      const [first, ...rest] = joined.context.contents
      const proof = await receiver.photo(received, 'EXCEPTION', place, options.photos)
      const counts: Record<string, number> = { [first!.itemId]: first!.declaredQuantity - exception.missing }
      for (const line of rest) counts[line.itemId] = line.declaredQuantity
      received.decision = buildDecision(joined.context.contents, {
        decision: 'ACCEPT_WITH_EXCEPTION',
        counts,
        reasonClass: exception.reasonClass,
        description: exception.description,
        notTaken: [],
        evidenceIds: [proof],
        affectedSeq: null,
      })
    } else {
      await receiver.photo(received, 'HANDOVER', place, options.photos)
      received.decision = buildDecision(joined.context.contents, { decision: 'ACCEPT' })
    }
    await receiver.api.postDecision(received.sessionId, received.decision)
    if (exception) {
      sent.seenDecision = (await sender.api.getSessionContext(sent.sessionId)).decision
      sent.senderPosition = buildSenderPosition(exception.position, exception.statement, [])
      await sender.api.postSenderPosition(sent.sessionId, sent.senderPosition)
    }
    const review = await reviewAndSign(receiver, received, target)
    await reviewAndSign(sender, sent, target)
    const status = await confirmed(sender, sent.sessionId)
    return { level: presence.level, locationStatus: presence.locationStatus, txHash: status.txHash!, digest: review.response!.digest }
  }

  return { transport, phone, handover }
}
