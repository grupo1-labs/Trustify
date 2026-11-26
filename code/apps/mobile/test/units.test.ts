import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { deviceMessage, encodeQr, verifyDeviceSignature, ZERO_HASH } from '@poa/protocol'
import { keccak256, type Hex } from 'viem'
import {
  ApiRequestError,
  ContractDriftError,
  RequestShapeError,
  createApiClient,
  describeError,
  fillPath,
  type TransportRequest,
} from '../src/core/api-client.ts'
import { DEPLOYMENTS, SEPOLIA_PUBLIC_RPC, deploymentBlock, readConfig, txUrl } from '../src/core/config.ts'
import { deviceKeyFromSecret, generateDeviceSecret, secretFromHex, secretToHex } from '../src/core/device-key.ts'
import { buildDecision, countsMatch, readSessionQr, siweProblems, uuidV4 } from '../src/core/flows.ts'
import { formatEth, shortHex, timeLeft } from '../src/core/format.ts'
import { distanceM, toProtocolLocation } from '../src/core/location.ts'
import { newLocalSession, sessionStage } from '../src/core/session-state.ts'
import { fixtures } from './helpers.ts'

test('config: mock flags, placeholders and defaults', () => {
  const real = readConfig({
    EXPO_PUBLIC_API_URL: 'http://localhost:3000/',
    EXPO_PUBLIC_CHAIN_ID: '11155111',
    EXPO_PUBLIC_RPC_URL: 'https://sepolia.rpc.example/v3/<APP_RPC_KEY>',
    EXPO_PUBLIC_PROOF_OF_AID_ADDRESS: '0xAbCdEf0123456789aBcDeF0123456789AbCdEf01',
  })
  assert.equal(real.apiUrl, 'http://localhost:3000')
  assert.equal(real.rpcUrl, SEPOLIA_PUBLIC_RPC, 'a template RPC URL falls back to the public Sepolia RPC')
  assert.equal(real.contract, '0xabcdef0123456789abcdef0123456789abcdef01')
  assert.equal(real.mockApi, false)
  assert.equal(real.mockWallet, false)
  assert.equal(txUrl(real, '0x12'), 'https://sepolia.etherscan.io/tx/0x12')

  assert.equal(readConfig({ EXPO_PUBLIC_MOCK_API: '1' }).mockWallet, true, 'mock mode defaults to the test-key wallet')
  assert.equal(readConfig({ EXPO_PUBLIC_MOCK_API: '1', EXPO_PUBLIC_MOCK_WALLET: '0' }).mockWallet, false)
  assert.equal(readConfig({ EXPO_PUBLIC_MOCK_WALLET: '1' }).mockWallet, false, 'never a test-key wallet against a real API')
  assert.throws(() => readConfig({ EXPO_PUBLIC_PROOF_OF_AID_ADDRESS: '0x123' }))
})

function clientWith(body: unknown, status = 200) {
  const sent: TransportRequest[] = []
  const client = createApiClient({
    transport: async (request) => {
      sent.push(request)
      return { status, body }
    },
    token: () => 'token-1',
  })
  return { client, sent }
}

test('api client: parses responses with the protocol schemas and reports drift', async () => {
  const ok = clientWith(fixtures.jobs)
  const jobs = await ok.client.listJobs({ mine: 'true' })
  assert.equal(jobs.jobs.length, 2)
  assert.deepEqual(ok.sent[0].query, { mine: 'true' })
  assert.equal(ok.sent[0].headers.Authorization, 'Bearer token-1')
  assert.equal(ok.sent[0].path, '/jobs')

  const drift = clientWith({ jobs: [{ ...fixtures.jobs.jobs[0], budgetWei: 3000 }] })
  await assert.rejects(drift.client.listJobs(), (e: unknown) => e instanceof ContractDriftError && e.issues[0].startsWith('jobs.0.budgetWei'))

  const extra = clientWith({ ...fixtures.jobs, cursor: null })
  await assert.rejects(extra.client.listJobs(), ContractDriftError)

  const error = clientWith({ error: { code: 'EXPIRED', message: 'The code expired.' } }, 410)
  await assert.rejects(
    error.client.getNonce('00000000-0000-4000-8000-000000000001'),
    (e: unknown) => e instanceof ApiRequestError && e.code === 'EXPIRED' && e.status === 410,
  )
  assert.equal(describeError(new ApiRequestError('GET /x', 410, 'EXPIRED', 'late')), 'EXPIRED (410) · late')

  const bad = clientWith({})
  await assert.rejects(bad.client.getPackage('0xnothex'), (e: unknown) => e instanceof ContractDriftError)
  await assert.rejects(
    bad.client.postSenderPosition('00000000-0000-4000-8000-000000000001', { position: 'MAYBE' as 'CONTESTED', statement: '', evidenceIds: [] }),
    RequestShapeError,
  )
  assert.equal(bad.sent.length, 1, 'an invalid body never leaves the phone')
})

test('api client: addresses are lowercased and the evidence goes as multipart with canonical metadata', async () => {
  const auth = clientWith({ message: 'm', expiresAt: 1 })
  await auth.client.authChallenge({ address: '0xEA6C288483CB6F1CA0790BD3B04D37E836D2E00C' })
  assert.deepEqual(auth.sent[0].json, { address: '0xea6c288483cb6f1ca0790bd3b04d37e836d2e00c' })

  const metadata = fixtures.manifestResponse.manifest.evidence.items[0].metadata
  const upload = clientWith({ receipt: fixtures.manifestResponse.manifest.storage.receipts[0] })
  await upload.client.uploadEvidence(
    metadata.sessionId,
    { metadata, deviceId: ZERO_HASH, deviceSignature: `0x${'11'.repeat(64)}` },
    { uri: 'file:///p.jpg', name: 'p.jpg', type: 'image/jpeg' },
  )
  const multipart = upload.sent[0].multipart
  assert.ok(multipart)
  assert.deepEqual(Object.keys(multipart.fields), ['metadata', 'deviceId', 'deviceSignature'])
  assert.ok(multipart.fields.metadata.startsWith('{"capturedAt":'), 'metadata travels as RFC 8785 canonical JSON')
  assert.equal(fillPath('/sessions/:sessionId/nonce', { sessionId: 'a b' }), '/sessions/a%20b/nonce')
})

test('device key: signatures verify with the protocol for presence, evidence and approval', () => {
  const secret = generateDeviceSecret()
  const key = deviceKeyFromSecret(secretFromHex(secretToHex(secret)))
  assert.equal(key.deviceId, keccak256(key.publicKey))
  const digest = keccak256('0x01')
  assert.ok(verifyDeviceSignature(key.publicKey, deviceMessage.approval(digest), key.sign(deviceMessage.approval(digest))))
  const metadata = fixtures.manifestResponse.manifest.evidence.items[0].metadata
  assert.ok(verifyDeviceSignature(key.publicKey, deviceMessage.evidence(metadata), key.sign(deviceMessage.evidence(metadata))))
  assert.throws(() => secretFromHex('0x1234'))
})

test('QR codes: the scanned code must be the other phone of this session', () => {
  const sessionId = '00000000-0000-4000-8000-000000000001'
  const nonce = keccak256('0x02')
  assert.deepEqual(readSessionQr(encodeQr(sessionId, nonce), sessionId, []), { nonce })
  assert.ok('problem' in readSessionQr(encodeQr(sessionId, nonce), sessionId, [nonce]))
  assert.ok('problem' in readSessionQr(encodeQr('00000000-0000-4000-8000-000000000002', nonce), sessionId, []))
  assert.match(uuidV4(), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
})

test('location: 1e-7 degrees, whole metres, mock flag copied, stale or accuracy-less readings dropped', () => {
  const now = 1_790_000_000_000
  const reading = { latitude: 36.72130049, longitude: -4.42140051, accuracy: 8.6, timestamp: now - 900.4, mocked: true, provider: 'fused' as const }
  assert.deepEqual(toProtocolLocation(reading, now), { latE7: 367213005, lonE7: -44214005, accuracyM: 9, source: 'FUSED', observedAt: now - 900, mocked: true })
  assert.equal(toProtocolLocation({ ...reading, provider: 'unknown', mocked: undefined }, now)?.source, 'UNKNOWN')
  assert.equal(toProtocolLocation({ ...reading, provider: 'unknown', mocked: undefined }, now)?.mocked, false)
  assert.equal(toProtocolLocation({ ...reading, accuracy: null }, now), null)
  assert.equal(toProtocolLocation({ ...reading, timestamp: now - 180_000 }, now), null)
  assert.equal(toProtocolLocation(null, now), null)
  const a = { latE7: 367213010, lonE7: -44214020, accuracyM: 9, source: 'FUSED' as const, observedAt: now, mocked: false }
  assert.equal(distanceM(a, { ...a, latE7: 367213090 }), 1)
  assert.equal(distanceM(a, { ...a, latE7: 367222010 }), 100)
})

test('decisions: received lists every item for an exception and nothing for an acceptance', () => {
  const contents = fixtures.manifestResponse.manifest.contents.map((c: { itemId: Hex; description: string; declaredQuantity: number }) => ({
    itemId: c.itemId,
    description: c.description,
    declaredQuantity: c.declaredQuantity,
  }))
  const counts = Object.fromEntries(contents.map((c: { itemId: Hex; declaredQuantity: number }) => [c.itemId, c.declaredQuantity]))
  assert.equal(countsMatch(contents, counts), true)
  assert.deepEqual(buildDecision(contents, { decision: 'ACCEPT' }), { decision: 'ACCEPT', received: [], exception: null, rejection: null })
  const exception = {
    decision: 'ACCEPT_WITH_EXCEPTION' as const,
    counts: { ...counts, [contents[0].itemId]: 4 },
    reasonClass: 'MISSING' as const,
    description: ' One box missing ',
    notTaken: [],
    evidenceIds: [],
    affectedSeq: null,
  }
  const built = buildDecision(contents, exception)
  assert.deepEqual(
    built.received.map((r) => r.quantity),
    [4, 2],
  )
  assert.equal(built.exception?.description, 'One box missing')
  assert.throws(() => buildDecision(contents, { ...exception, counts: { ...counts, [contents[0].itemId]: 6 } }), /from 0 to 5/)
  assert.throws(() => buildDecision(contents, { ...exception, description: ' ' }), /Describe the problem/)
  const rejection = buildDecision(contents, { decision: 'REJECT', reasonClass: 'DAMAGED', description: 'Wet boxes', evidenceIds: [] })
  assert.equal(rejection.rejection?.reasonClass, 'DAMAGED')
})

test('session stages follow the server state and the role', () => {
  const base = {
    sessionId: '00000000-0000-4000-8000-000000000001',
    kind: 'HANDOVER' as const,
    packageId: ZERO_HASH,
    toJobId: ZERO_HASH,
    challenge: null,
    openedAt: 0,
    serverOffsetMs: 0,
  }
  const sender = newLocalSession({ ...base, role: 'SENDER' })
  const receiver = newLocalSession({ ...base, role: 'RECEIVER' })
  const status = (state: string, decision: string | null = null, signedBy: string[] = []) =>
    ({ state, decision, signedBy }) as Parameters<typeof sessionStage>[1]
  assert.equal(sessionStage(sender, status('OPEN')), 'presence')
  assert.equal(sessionStage(sender, status('PRESENCE_OK')), 'wait-decision')
  assert.equal(sessionStage(receiver, status('PRESENCE_OK')), 'decide')
  assert.equal(sessionStage(sender, status('DECIDED', 'ACCEPT_WITH_EXCEPTION')), 'position')
  assert.equal(sessionStage(receiver, status('DECIDED', 'ACCEPT_WITH_EXCEPTION')), 'wait-position')
  assert.equal(sessionStage(receiver, status('READY_TO_SIGN')), 'review')
  assert.equal(sessionStage(sender, status('READY_TO_SIGN', 'REJECT')), 'wait-signatures', 'a rejection needs no sender signature')
  assert.equal(sessionStage(receiver, status('READY_TO_SIGN', null, ['RECEIVER'])), 'wait-signatures')
  assert.equal(sessionStage(receiver, status('CONFIRMED')), 'done')
  assert.equal(sessionStage(receiver, status('EXPIRED')), 'failed')
  assert.equal(sessionStage(newLocalSession({ ...base, kind: 'INCIDENT_REPORT', role: 'REPORTER' }), status('OPEN')), 'decide')
})

test('sign-in message: the app refuses a message for another account, chain or time', () => {
  const account = '0xea6c288483cb6f1ca0790bd3b04d37e836d2e00c'
  const message = [
    'trustify.app wants you to sign in with your Ethereum account:',
    '0xEA6C288483CB6F1CA0790BD3B04D37E836D2E00C',
    '',
    'Sign in.',
    '',
    'URI: https://trustify.app',
    'Version: 1',
    'Chain ID: 11155111',
    'Nonce: abcdef1234567890',
    'Issued At: 2026-09-24T10:00:00.000Z',
    'Expiration Time: 2026-09-24T10:05:00.000Z',
  ].join('\n')
  const at = Date.parse('2026-09-24T10:01:00Z')
  assert.deepEqual(siweProblems(message, account, 11155111, at), [])
  assert.deepEqual(siweProblems(message, `0x${'00'.repeat(20)}`, 11155111, at), ['it names another account'])
  assert.deepEqual(siweProblems(message, account, 1, at), ['it names chain 11155111'])
  assert.deepEqual(siweProblems(message, account, 11155111, Date.parse('2026-09-24T10:06:00Z')), ['it has expired'])
})

test('format: ETH amounts, short hex and time left', () => {
  assert.equal(formatEth('2500000000000000'), '0.0025 ETH')
  assert.equal(formatEth(3_000_000_000_000_000n), '0.003 ETH')
  assert.equal(formatEth('0'), '0 ETH')
  assert.equal(formatEth(null), '—')
  assert.equal(shortHex('0x2b2a10a88fa70a948d9d55253300fe3305a501442b8b5ecba85acb11e59c0c91'), '0x2b2a10…0c91')
  assert.equal(timeLeft(7_500), '2 h 05 min')
  assert.equal(timeLeft(250), '4 min 10 s')
  assert.equal(timeLeft(9), '9 s')
  assert.equal(timeLeft(0), 'ended')
})

test('wallet errors: timeout, rejection and pending connection read as sentences', async () => {
  const { describeWalletError } = await import('../src/core/wallet-errors.ts')
  const { UnknownRpcError, UserRejectedRequestError } = await import('viem')
  const timeout = new UnknownRpcError(new Error('RPCErr53: RPC Client invoke method reason (Transport request timed out)'))
  assert.match(describeWalletError(timeout) ?? '', /did not answer within 60 seconds/)
  assert.match(describeError(timeout), /did not answer within 60 seconds/)
  assert.equal(describeWalletError(new UserRejectedRequestError(new Error('User rejected the request.'))), 'You rejected the request in MetaMask.')
  assert.equal(describeWalletError({ code: 4001, message: 'rejected' }), 'You rejected the request in MetaMask.')
  assert.match(
    describeWalletError(new Error('Existing connection is pending. Please check your MetaMask Mobile app to continue.')) ?? '',
    /already open in MetaMask/,
  )
  assert.equal(describeWalletError(new Error('HTTP 500')), null)
})

test('config: event reads start at the deployment block of contracts/deployments', () => {
  for (const d of DEPLOYMENTS) {
    const file = JSON.parse(readFileSync(new URL(`../../../contracts/deployments/${d.chainId}.json`, import.meta.url), 'utf8'))
    assert.equal(d.contract, file.proofOfAid.toLowerCase())
    assert.equal(d.block, BigInt(file.deploymentBlock))
    assert.equal(deploymentBlock(d.chainId, file.proofOfAid), d.block)
  }
  assert.equal(deploymentBlock(31_337, '0x5fbdb2315678afecb367f032d93f642f64180aa3'), 0n)
})

test('a server error without an ApiError body is a server failure, not contract drift', async () => {
  const client = createApiClient({
    transport: async () => ({ status: 500, body: { statusCode: 500, error: 'Internal Server Error', message: 'Internal Server Error' } }),
    token: () => 'token',
  })
  const failure = await client.listJobs({}).then(
    () => null,
    (e: unknown) => e,
  )
  assert.ok(failure instanceof ApiRequestError, String(failure))
  assert.equal(failure.status, 500)
  assert.equal(failure.code, 'SERVER')
  assert.match(describeError(failure), /API failed/)
})

test('errors in words: connection, busy chain, refusals and wallet messages, with the technical text as detail', async () => {
  const { explainError } = await import('../src/core/errors.ts')
  const offline = explainError('Network error: GET /jobs: fetch failed: Fetch request has been canceled')
  assert.equal(offline.title, 'No connection to the server')
  assert.match(offline.body ?? '', /PhoneHotspot/)
  assert.equal(offline.detail, 'Network error: GET /jobs: fetch failed: Fetch request has been canceled')

  assert.equal(explainError('CHAIN_UNAVAILABLE (503) · The chain RPC is busy or unreachable.').title, 'The blockchain node is busy')
  assert.equal(explainError('SERVER (500) · The API failed. Try again in a few seconds.').title, 'The server failed')
  assert.deepEqual(explainError('FORBIDDEN (403) · Only the beneficiary or a member of the winner of the job can receive.'), {
    title: 'Not allowed',
    body: 'Only the beneficiary or a member of the winner of the job can receive.',
    detail: 'FORBIDDEN (403)',
  })
  assert.equal(explainError('UNAUTHORIZED (401) · The token is unknown or expired.').body, 'Sign in again.')
  assert.equal(explainError('Contract drift in GET /jobs. HTTP 418').title, 'The app and the server do not match')
  assert.deepEqual(explainError('You rejected the request in MetaMask.'), { title: 'MetaMask', body: 'You rejected the request in MetaMask.', detail: null })
  assert.deepEqual(explainError('The bid must be above zero.'), { title: 'Something went wrong', body: 'The bid must be above zero.', detail: null })
})
