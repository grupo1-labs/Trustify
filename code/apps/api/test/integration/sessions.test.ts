import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import {
  ApiError,
  CHALLENGE_TTL_MS,
  JobState,
  NONCE_ROTATION_MS,
  NONCE_TTL_MS,
  NonceResponse,
  OpenSessionResponse,
  PackageState,
  SessionStatus,
  ZERO_HASH,
  deviceIdOf,
} from '@poa/protocol'
import { hexToBytes, type Address, type Hex } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { sql } from 'drizzle-orm'
import { buildApp } from '../../src/app.ts'
import {
  CONTEXT,
  CONTRACT,
  T0,
  certify,
  fakeChain,
  freshDatabase,
  jobView,
  label,
  packageView,
  tokenFor,
  type ChainState,
} from './support.ts'

const custodian = privateKeyToAccount(generatePrivateKey())
const stranger = privateKeyToAccount(generatePrivateKey())
const address = (account: typeof custodian) => account.address.toLowerCase() as Address

const PACKAGE = label('package/1')
const JOB_1 = label('job/leg-1')
const JOB_2 = label('job/leg-2')
const BENEFICIARY = '0x00000000000000000000000000000000000000be'

let database: Awaited<ReturnType<typeof freshDatabase>>
let clock = T0
let app: ReturnType<typeof buildApp>
let state: ChainState
let custodianToken: string
let strangerToken: string
let custodianDevice: Hex
let strangerDevice: Hex

before(async () => {
  database = await freshDatabase()
  state = {}
  app = buildApp({ config: { chainId: 31337, contract: CONTRACT }, now: () => clock, db: database.db, chain: fakeChain(state), evidence: null as never })
  custodianToken = await tokenFor(app, custodian)
  strangerToken = await tokenFor(app, stranger)
  custodianDevice = await enrol(custodianToken, custodian)
  strangerDevice = await enrol(strangerToken, stranger)
})
after(() => database.drop())

beforeEach(() => {
  clock = T0
  state.packages = {
    [PACKAGE]: packageView({ custodian: address(custodian), seq: 1n, activeJobId: JOB_1, beneficiary: BENEFICIARY }),
  }
  state.jobs = { [JOB_2]: jobView({ packageId: PACKAGE, leg: 2, state: JobState.AWARDED }) }
})

async function enrol(token: string, account: typeof custodian): Promise<Hex> {
  const certificate = await certify(account, hexToBytes(generatePrivateKey()))
  await app.inject({ method: 'POST', url: '/devices', headers: { authorization: `Bearer ${token}` }, payload: { certificate, context: CONTEXT } })
  return deviceIdOf(certificate.devicePublicKey)
}

const call = (method: 'GET' | 'POST', url: string, token: string, payload?: object) =>
  app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, ...(payload ? { payload } : {}) })
const errorCode = (payload: string) => ApiError.parse(JSON.parse(payload)).error.code

const handover = (fields: object = {}) => ({ packageId: PACKAGE, kind: 'HANDOVER', toJobId: JOB_2, deviceId: custodianDevice, ...fields })

async function open(fields: object = {}) {
  const response = await call('POST', '/sessions', custodianToken, handover(fields))
  assert.equal(response.statusCode, 200, response.payload)
  return OpenSessionResponse.parse(response.json())
}

const status = async (sessionId: string, token = custodianToken) =>
  SessionStatus.parse((await call('GET', `/sessions/${sessionId}`, token)).json())

test('the custodian opens a handover session with a fresh challenge that expires after 10 minutes', async () => {
  const opened = await open()
  assert.equal(opened.serverTime, T0)
  assert.equal(opened.expiresAt, T0 + CHALLENGE_TTL_MS)

  const session = await status(opened.sessionId)
  assert.equal(session.state, 'OPEN')
  assert.equal(session.kind, 'HANDOVER')
  assert.equal(session.packageId, PACKAGE)
  assert.deepEqual([session.proximity, session.decision, session.txHash, session.error], [null, null, null, null])
  assert.notEqual((await open()).challenge, opened.challenge)
})

test('the custodian opens an incident report or a final delivery with a zero job', async () => {
  await open({ kind: 'INCIDENT_REPORT', toJobId: ZERO_HASH })
  await open({ toJobId: ZERO_HASH })
})

test('only the custodian, with its own device, opens a session', async () => {
  const byStranger = await call('POST', '/sessions', strangerToken, handover({ deviceId: strangerDevice }))
  assert.equal(byStranger.statusCode, 403)
  const foreignDevice = await call('POST', '/sessions', custodianToken, handover({ deviceId: strangerDevice }))
  assert.equal(foreignDevice.statusCode, 403)
  assert.equal(errorCode(foreignDevice.payload), 'FORBIDDEN')
})

test('a package that is unknown or not in custody cannot open a session', async () => {
  const unknown = await call('POST', '/sessions', custodianToken, handover({ packageId: label('package/unknown') }))
  assert.equal(unknown.statusCode, 404)
  state.packages![PACKAGE] = packageView({ custodian: address(custodian), state: PackageState.DELIVERED })
  const delivered = await call('POST', '/sessions', custodianToken, handover())
  assert.equal(delivered.statusCode, 409)
  assert.equal(errorCode(delivered.payload), 'INVALID_STATE')
})

test('the receiver job must be awarded for this package; a report or a final delivery has no job', async () => {
  state.jobs![label('job/other')] = jobView({ packageId: label('package/other'), state: JobState.AWARDED })
  state.jobs![label('job/open')] = jobView({ packageId: PACKAGE, state: JobState.OPEN })
  for (const toJobId of [label('job/other'), label('job/open'), label('job/unknown')]) {
    const response = await call('POST', '/sessions', custodianToken, handover({ toJobId }))
    assert.equal(response.statusCode, 409, toJobId)
  }
  // The receiver starts the next leg: leg 3 cannot follow the leg 1 that the custodian holds.
  state.jobs![label('job/leg-3')] = jobView({ packageId: PACKAGE, leg: 3, state: JobState.AWARDED })
  state.jobs![JOB_1] = jobView({ packageId: PACKAGE, leg: 1, state: JobState.IN_PROGRESS })
  assert.equal((await call('POST', '/sessions', custodianToken, handover({ toJobId: label('job/leg-3') }))).statusCode, 409)
  const report = await call('POST', '/sessions', custodianToken, handover({ kind: 'INCIDENT_REPORT' }))
  assert.equal(report.statusCode, 400)
  state.packages![PACKAGE] = packageView({ custodian: address(custodian), beneficiary: '0x0000000000000000000000000000000000000000' })
  const noBeneficiary = await call('POST', '/sessions', custodianToken, handover({ toJobId: ZERO_HASH }))
  assert.equal(noBeneficiary.statusCode, 409)
})

test('a new session supersedes an earlier session of the same package that nobody signed', async () => {
  const first = await open()
  const second = await open()
  assert.equal((await status(first.sessionId)).state, 'EXPIRED')
  assert.equal((await status(second.sessionId)).state, 'OPEN')
})

test('a signed link in flight blocks a new session of the same package', async () => {
  const { sessionId } = await open()
  await database.db.execute(sql`update sessions set state = 'SUBMITTED' where session_id = ${sessionId}`)
  try {
    const response = await call('POST', '/sessions', custodianToken, handover())
    assert.equal(response.statusCode, 409)
    assert.equal(errorCode(response.payload), 'INVALID_STATE')
  } finally {
    await database.db.execute(sql`update sessions set state = 'CONFIRMED' where session_id = ${sessionId}`)
  }
})

test('the nonce rotates every 10 seconds and expires after 15 seconds', async () => {
  const { sessionId } = await open()
  const nonce = async () => NonceResponse.parse((await call('GET', `/sessions/${sessionId}/nonce`, custodianToken)).json())

  const first = await nonce()
  assert.deepEqual([first.issuedAt, first.expiresAt], [T0, T0 + NONCE_TTL_MS])
  clock = T0 + NONCE_ROTATION_MS - 1
  assert.equal((await nonce()).nonce, first.nonce)
  clock = T0 + NONCE_ROTATION_MS
  const second = await nonce()
  assert.notEqual(second.nonce, first.nonce)
  assert.equal(second.issuedAt, clock)
})

test('only participants read a session and its nonce', async () => {
  const { sessionId } = await open()
  assert.equal((await call('GET', `/sessions/${sessionId}`, strangerToken)).statusCode, 403)
  assert.equal((await call('GET', `/sessions/${sessionId}/nonce`, strangerToken)).statusCode, 403)
  assert.equal((await call('GET', '/sessions/00000000-0000-4000-8000-000000000000', custodianToken)).statusCode, 404)
  assert.equal((await call('GET', '/sessions/not-a-uuid', custodianToken)).statusCode, 400)
})

test('a session expires with its challenge', async () => {
  const { sessionId, expiresAt } = await open()
  clock = expiresAt
  const response = await call('GET', `/sessions/${sessionId}/nonce`, custodianToken)
  assert.equal(response.statusCode, 410)
  assert.equal(errorCode(response.payload), 'EXPIRED')
  assert.equal((await status(sessionId)).state, 'EXPIRED')
})

test('an incident report has no presence nonce', async () => {
  const { sessionId } = await open({ kind: 'INCIDENT_REPORT', toJobId: ZERO_HASH })
  const response = await call('GET', `/sessions/${sessionId}/nonce`, custodianToken)
  assert.equal(response.statusCode, 409)
})

test('the session log records the opening and refuses updates and deletes', async () => {
  const { sessionId } = await open()
  const rows = await database.db.execute(sql`select event, at from session_log where session_id = ${sessionId}`)
  assert.deepEqual(
    rows.map((row) => row.event),
    ['SESSION_OPENED'],
  )
  // Drizzle wraps the database error: the trigger message is in the cause.
  const appendOnly = (error: { cause?: Error }) => /session_log is append-only/.test(error.cause?.message ?? '')
  await assert.rejects(database.db.execute(sql`update session_log set at = 0 where session_id = ${sessionId}`), appendOnly)
  await assert.rejects(database.db.execute(sql`delete from session_log where session_id = ${sessionId}`), appendOnly)
  await assert.rejects(database.db.execute(sql`truncate session_log cascade`), appendOnly)
})
