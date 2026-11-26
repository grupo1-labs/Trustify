import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import { ApiError, NONCE_TTL_MS, NonceResponse, PresenceResponse, SessionStatus, ZERO_HASH } from '@poa/protocol'
import { sql } from 'drizzle-orm'
import { T0, call, here, openSession, scan, scenario, type Scenario } from './support.ts'

let s: Scenario

before(async () => {
  s = await scenario()
})
after(() => s.drop())
beforeEach(() => {
  s.clock.now = T0
})

const errorCode = (payload: string) => ApiError.parse(JSON.parse(payload)).error.code
const presence = (response: { statusCode: number; payload: string; json(): unknown }) => {
  assert.equal(response.statusCode, 200, response.payload)
  return PresenceResponse.parse(response.json())
}
const status = async (sessionId: string) => SessionStatus.parse((await call(s, s.sender, 'GET', `/sessions/${sessionId}`)).json())

test('mutual QR binds the receiver and reaches PL2 without location', async () => {
  const { sessionId } = await openSession(s)
  assert.equal((await call(s, s.receiver, 'GET', `/sessions/${sessionId}/nonce`)).statusCode, 403)

  assert.deepEqual(presence(await scan(s, sessionId, s.receiver, s.sender, { location: null })), {
    accepted: true,
    level: 'PL1',
    locationStatus: 'UNAVAILABLE',
  })
  assert.equal((await status(sessionId)).state, 'OPEN')

  // Bound: the receiver now shows its own QR code, and the sender scans it.
  assert.deepEqual(presence(await scan(s, sessionId, s.sender, s.receiver, { location: null })), {
    accepted: true,
    level: 'PL2',
    locationStatus: 'UNAVAILABLE',
  })
  const session = await status(sessionId)
  assert.equal(session.state, 'PRESENCE_OK')
  assert.deepEqual(session.proximity, { level: 'PL2', locationStatus: 'UNAVAILABLE' })
})

test('with consistent locations, mutual QR reaches PL3; one reading alone does not raise the level', async () => {
  const { sessionId } = await openSession(s)
  // Readings come from presence statements: after a one-way scan, only the scanner has reported a location.
  assert.equal(presence(await scan(s, sessionId, s.receiver, s.sender)).level, 'PL1')
  s.clock.now += 1_000
  assert.deepEqual(presence(await scan(s, sessionId, s.sender, s.receiver)), { accepted: true, level: 'PL3', locationStatus: 'CONSISTENT' })
})

test('inconsistent locations do not block, and stay visible', async () => {
  const { sessionId } = await openSession(s)
  await scan(s, sessionId, s.receiver, s.sender)
  const far = presence(await scan(s, sessionId, s.sender, s.receiver, { location: here({ latE7: 367_300_000 }) }))
  assert.deepEqual(far, { accepted: true, level: 'PL2', locationStatus: 'INCONSISTENT' })
})

test('only a member of the winner of the receiver job binds as receiver', async () => {
  const { sessionId } = await openSession(s)
  const response = await scan(s, sessionId, s.stranger, s.sender)
  assert.equal(response.statusCode, 403)
  assert.equal(errorCode(response.payload), 'FORBIDDEN')

  presence(await scan(s, sessionId, s.receiver, s.sender))
  assert.equal((await scan(s, sessionId, s.beneficiary, s.sender)).statusCode, 403)
})

test('for a final delivery, only the beneficiary binds as receiver', async () => {
  const { sessionId } = await openSession(s, { toJobId: ZERO_HASH })
  assert.equal((await scan(s, sessionId, s.receiver, s.sender)).statusCode, 403)
  presence(await scan(s, sessionId, s.beneficiary, s.sender))
})

test('a nonce works once and expires after 15 seconds', async () => {
  const { sessionId } = await openSession(s)
  const { nonce } = NonceResponse.parse((await call(s, s.sender, 'GET', `/sessions/${sessionId}/nonce`)).json())
  presence(await scan(s, sessionId, s.receiver, s.sender, { nonce }))
  const replay = await scan(s, sessionId, s.receiver, s.sender, { nonce })
  assert.equal(replay.statusCode, 409)
  assert.equal(errorCode(replay.payload), 'INVALID_STATE')

  const late = NonceResponse.parse((await call(s, s.sender, 'GET', `/sessions/${sessionId}/nonce`)).json())
  s.clock.now = late.issuedAt + NONCE_TTL_MS
  const expired = await scan(s, sessionId, s.receiver, s.sender, { nonce: late.nonce })
  assert.equal(expired.statusCode, 410)
  assert.equal(errorCode(expired.payload), 'EXPIRED')
})

test('a scanner must read the nonce of the other participant', async () => {
  const { sessionId } = await openSession(s)
  const own = NonceResponse.parse((await call(s, s.sender, 'GET', `/sessions/${sessionId}/nonce`)).json())
  const response = await scan(s, sessionId, s.sender, s.sender, { nonce: own.nonce })
  assert.equal(response.statusCode, 400)
  assert.equal(errorCode(response.payload), 'VALIDATION_FAILED')
})

test('the statement must name this session and the role of the caller', async () => {
  const { sessionId } = await openSession(s)
  const wrongRole = await scan(s, sessionId, s.receiver, s.sender, { role: 'SENDER' })
  assert.equal(wrongRole.statusCode, 400)

  const other = await openSession(s, { kind: 'INCIDENT_REPORT', toJobId: ZERO_HASH })
  assert.equal((await scan(s, other.sessionId, s.receiver, s.sender, { nonce: ZERO_HASH })).statusCode, 403)
})

test('the device signature must come from the device of the caller', async () => {
  const { sessionId } = await openSession(s)
  const foreign = await scan(s, sessionId, s.receiver, s.sender, { signer: s.stranger })
  assert.equal(foreign.statusCode, 403)

  const nonce = NonceResponse.parse((await call(s, s.sender, 'GET', `/sessions/${sessionId}/nonce`)).json()).nonce
  const statement = { sessionId, method: 'QR', scannerRole: 'RECEIVER', nonce, scannedAt: T0, location: null }
  const badSignature = await call(s, s.receiver, 'POST', `/sessions/${sessionId}/presence`, {
    statement,
    deviceId: s.receiver.deviceId,
    deviceSignature: `0x${'11'.repeat(64)}`,
  })
  assert.equal(badSignature.statusCode, 422)
  assert.equal(errorCode(badSignature.payload), 'SIGNATURE_INVALID')
})

test('the session log records each presence call and the proximity milestone once', async () => {
  const { sessionId } = await openSession(s)
  await scan(s, sessionId, s.receiver, s.sender, { signer: s.stranger })
  await scan(s, sessionId, s.receiver, s.sender)
  await scan(s, sessionId, s.sender, s.receiver)
  s.clock.now += 1_000
  await scan(s, sessionId, s.receiver, s.sender)

  const rows = await s.database.db.execute(sql`select event, detail from session_log where session_id = ${sessionId} order by id`)
  assert.deepEqual(
    rows.map((row) => [row.event, (row.detail as { status?: number; code?: string } | null)?.code ?? null]),
    [
      ['SESSION_OPENED', null],
      ['CALL', 'FORBIDDEN'],
      ['CALL', null],
      ['PROXIMITY_VERIFIED', null],
      ['CALL', null],
      ['CALL', null],
    ],
  )
})
