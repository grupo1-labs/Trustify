import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { after, before, test } from 'node:test'
import {
  ApiError,
  AuthChallengeResponse,
  AuthSessionResponse,
  ROLES,
  RegisterDeviceResponse,
  deviceIdOf,
  poaDomain,
} from '@poa/protocol'
import { hexToBytes } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { buildApp } from '../../src/app.ts'
import { authTokens } from '../../src/db/schema.ts'
import { handle } from '../../src/http.ts'
import { CONTEXT, CONTRACT, T0, certify, fakeChain, freshDatabase, tokenFor } from './support.ts'

const member = privateKeyToAccount(generatePrivateKey())
const stranger = privateKeyToAccount(generatePrivateKey())
const memberAddress = member.address.toLowerCase() as `0x${string}`
const ORG = `0x${'ab'.repeat(32)}` as const

let database: Awaited<ReturnType<typeof freshDatabase>>
let clock = T0
let app: ReturnType<typeof buildApp>

before(async () => {
  database = await freshDatabase()
  const chain = fakeChain({ orgs: { [memberAddress]: ORG }, roles: [[ROLES.ARBITER, memberAddress]] })
  app = buildApp({ config: { chainId: 31337, contract: CONTRACT }, now: () => clock, db: database.db, chain, evidence: null as never })
  // Test-only protected route: it echoes the caller through a real response schema.
  handle(app, { method: 'GET', path: '/test/caller', auth: true, response: RegisterDeviceResponse }, async ({ caller }) => ({
    deviceId: `0x${caller.address.slice(2).padStart(64, '0')}`,
  }))
})
after(() => database.drop())

const post = (url: string, payload: object) => app.inject({ method: 'POST', url, payload })
const errorCode = (payload: string) => ApiError.parse(JSON.parse(payload)).error.code

async function challenge(address: string) {
  const response = await post('/auth/challenge', { address })
  assert.equal(response.statusCode, 200)
  return AuthChallengeResponse.parse(response.json())
}

async function signIn(account = member) {
  const { message } = await challenge(account.address)
  return post('/auth/session', { message, signature: await account.signMessage({ message }) })
}

const whoAmI = (token?: string) =>
  app.inject({ method: 'GET', url: '/test/caller', headers: token ? { authorization: `Bearer ${token}` } : {} })

test('the challenge is a Sign-In with Ethereum message for the caller, the chain and a fresh nonce', async () => {
  const { message, expiresAt } = await challenge(member.address)
  assert.match(message, new RegExp(`wants you to sign in with your Ethereum account:\\n${member.address}\\n`))
  assert.match(message, /\nChain ID: 31337\n/)
  assert.ok(expiresAt > clock)
  assert.notEqual((await challenge(member.address)).message, message)
})

test('sign-in returns a token, the organization and the roles read from the contract', async () => {
  const response = await signIn()
  assert.equal(response.statusCode, 200)
  const session = AuthSessionResponse.parse(response.json())
  assert.equal(session.address, memberAddress)
  assert.equal(session.orgId, ORG)
  assert.deepEqual([...session.roles].sort(), ['ARBITER', 'MEMBER'])
  assert.ok(session.expiresAt > clock)
})

test('an account without an organization has no orgId and no roles', async () => {
  const session = AuthSessionResponse.parse((await signIn(stranger)).json())
  assert.equal(session.orgId, null)
  assert.deepEqual(session.roles, [])
})

test('a sign-in message works once', async () => {
  const { message } = await challenge(member.address)
  const signature = await member.signMessage({ message })
  assert.equal((await post('/auth/session', { message, signature })).statusCode, 200)
  const replay = await post('/auth/session', { message, signature })
  assert.equal(replay.statusCode, 401)
  assert.equal(errorCode(replay.payload), 'UNAUTHORIZED')
})

test('an expired sign-in message is rejected', async () => {
  const { message, expiresAt } = await challenge(member.address)
  const signature = await member.signMessage({ message })
  clock = expiresAt
  try {
    const response = await post('/auth/session', { message, signature })
    assert.equal(response.statusCode, 401)
  } finally {
    clock = T0
  }
})

test('a signature from another account, or over another message, is rejected', async () => {
  const { message } = await challenge(member.address)
  const wrongSigner = await post('/auth/session', { message, signature: await stranger.signMessage({ message }) })
  assert.equal(wrongSigner.statusCode, 401)

  const edited = message.replace('Sign in to Trustify.', 'Sign in to something else.')
  const wrongMessage = await post('/auth/session', { message: edited, signature: await member.signMessage({ message: edited }) })
  assert.equal(wrongMessage.statusCode, 401)
})

test('a protected route needs a valid, unexpired token', async () => {
  const { token, expiresAt } = AuthSessionResponse.parse((await signIn()).json())

  const ok = await whoAmI(token)
  assert.equal(ok.statusCode, 200)
  assert.ok(ok.json().deviceId.endsWith(memberAddress.slice(2)))

  for (const response of [await whoAmI(), await whoAmI('not-a-token')]) {
    assert.equal(response.statusCode, 401)
    assert.equal(errorCode(response.payload), 'UNAUTHORIZED')
  }

  clock = expiresAt
  try {
    assert.equal((await whoAmI(token)).statusCode, 401)
  } finally {
    clock = T0
  }
})

test('the database stores only a hash of each token', async () => {
  const { token } = AuthSessionResponse.parse((await signIn()).json())
  const rows = await database.db.select().from(authTokens)
  assert.ok(rows.length > 0)
  assert.ok(rows.every((row) => row.tokenHash !== token))
  assert.ok(rows.some((row) => row.tokenHash === createHash('sha256').update(token).digest('hex')))
})

// ─── Devices

const newDeviceKey = () => hexToBytes(generatePrivateKey())
const registerDevice = (token: string, payload: object) =>
  app.inject({ method: 'POST', url: '/devices', headers: { authorization: `Bearer ${token}` }, payload })

test('a device certificate signed by the caller registers the device, once or again', async () => {
  const token = await tokenFor(app, member)
  const certificate = await certify(member, newDeviceKey())
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await registerDevice(token, { certificate, context: CONTEXT })
    assert.equal(response.statusCode, 200)
    assert.deepEqual(RegisterDeviceResponse.parse(response.json()), { deviceId: deviceIdOf(certificate.devicePublicKey) })
  }
})

test('a certificate that names another account is FORBIDDEN', async () => {
  const response = await registerDevice(await tokenFor(app, member), { certificate: await certify(stranger, newDeviceKey()), context: CONTEXT })
  assert.equal(response.statusCode, 403)
  assert.equal(errorCode(response.payload), 'FORBIDDEN')
})

test('a certificate signed by another account, or for another contract, is SIGNATURE_INVALID', async () => {
  const token = await tokenFor(app, member)
  const signedByStranger = { ...(await certify(stranger, newDeviceKey())), participant: memberAddress }
  const otherContract = await certify(member, newDeviceKey(), poaDomain(31337, '0x2222222222222222222222222222222222222222'))
  for (const certificate of [signedByStranger, otherContract]) {
    const response = await registerDevice(token, { certificate, context: CONTEXT })
    assert.equal(response.statusCode, 422)
    assert.equal(errorCode(response.payload), 'SIGNATURE_INVALID')
  }
})

test('a device key certified by one account cannot move to another account', async () => {
  const deviceKey = newDeviceKey()
  assert.equal((await registerDevice(await tokenFor(app, member), { certificate: await certify(member, deviceKey), context: CONTEXT })).statusCode, 200)
  const response = await registerDevice(await tokenFor(app, stranger), { certificate: await certify(stranger, deviceKey), context: CONTEXT })
  assert.equal(response.statusCode, 409)
  assert.equal(errorCode(response.payload), 'INVALID_STATE')
})

test('SIWE_DOMAIN may list several sites: a listed browser origin gets its own domain, anything else the first one', async () => {
  const listed = buildApp({
    config: { chainId: 31337, contract: CONTRACT, siweDomain: 'trustify.app, localhost:5173' },
    now: () => clock,
    db: database.db,
    chain: fakeChain({}),
    evidence: null as never,
  })
  const ask = async (origin?: string) => {
    const response = await listed.inject({ method: 'POST', url: '/auth/challenge', payload: { address: member.address }, headers: origin ? { origin } : {} })
    assert.equal(response.statusCode, 200)
    return AuthChallengeResponse.parse(response.json()).message
  }
  const dashboard = await ask('http://localhost:5173')
  assert.match(dashboard, /^localhost:5173 wants you to sign in/)
  assert.match(dashboard, /\nURI: http:\/\/localhost:5173\n/)
  assert.match(await ask(), /^trustify\.app wants you to sign in/)
  const phishing = await ask('https://trustify.app.evil.example')
  assert.match(phishing, /^trustify\.app wants you to sign in/)
  assert.match(phishing, /\nURI: https:\/\/trustify\.app\n/)
})

test('without SIWE_DOMAIN the message names the app site, never the Host header of the request', async () => {
  // A phishing server that relays the challenge with its own Host must not get a message for its own site.
  const response = await app.inject({
    method: 'POST',
    url: '/auth/challenge',
    payload: { address: member.address },
    headers: { host: 'trustify.app.evil.example' },
  })
  assert.equal(response.statusCode, 200)
  const { message } = AuthChallengeResponse.parse(response.json())
  assert.match(message, /^trustify\.app wants you to sign in/)
  assert.match(message, /\nURI: https:\/\/trustify\.app\n/)
})
