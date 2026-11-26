import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ApiError, HealthResponse, routes } from '@poa/protocol'
import { ContractFunctionExecutionError, HttpRequestError } from 'viem'
import { buildApp } from '../src/app.ts'
import { ApiFailure, handle } from '../src/http.ts'

const NOW = 1_790_000_000_000
const CONTRACT = '0x1111111111111111111111111111111111111111'
const ADDRESS = '0x00000000000000000000000000000000000000aa'

function testApp() {
  // These routes never touch the database or the chain.
  const app = buildApp({ config: { chainId: 31337, contract: CONTRACT }, now: () => NOW, db: null as never, chain: null as never, evidence: null as never })
  // Test-only routes: they reuse real route specs to exercise the validation layer.
  handle(app, { ...routes.authChallenge, path: '/test/echo' }, async ({ body }) => ({ message: body.address, expiresAt: NOW }))
  handle(app, { ...routes.authChallenge, path: '/test/forbidden' }, async () => {
    throw new ApiFailure('FORBIDDEN', 'not yours')
  })
  handle(app, { ...routes.authChallenge, path: '/test/bad-response' }, async () => ({ message: 'x' }) as never)
  handle(app, { ...routes.authChallenge, path: '/test/rate-limited' }, async () => {
    // What viem throws when the RPC provider answers 429 to a contract read.
    const cause = new HttpRequestError({ url: 'https://rpc.example', status: 429, body: { method: 'eth_call' } })
    throw new ContractFunctionExecutionError(cause, { abi: [], functionName: 'getJob' })
  })
  return app
}

const errorCode = (payload: string) => ApiError.parse(JSON.parse(payload)).error.code

test('GET /health returns the chain id, the contract and the server time', async () => {
  const response = await testApp().inject({ method: 'GET', url: '/health' })
  assert.equal(response.statusCode, 200)
  assert.deepEqual(HealthResponse.parse(response.json()), { ok: true, chainId: 31337, contract: CONTRACT, serverTime: NOW })
})

test('a valid body reaches the handler parsed by the protocol schema', async () => {
  const response = await testApp().inject({ method: 'POST', url: '/test/echo', payload: { address: ADDRESS.toUpperCase().replace('0X', '0x') } })
  assert.equal(response.statusCode, 200)
  assert.equal(response.json().message, ADDRESS)
})

test('an invalid body returns VALIDATION_FAILED', async () => {
  for (const payload of [{ address: 'nope' }, { address: ADDRESS, extra: 1 }, {}]) {
    const response = await testApp().inject({ method: 'POST', url: '/test/echo', payload })
    assert.equal(response.statusCode, 400)
    assert.equal(errorCode(response.payload), 'VALIDATION_FAILED')
  }
})

test('malformed JSON returns VALIDATION_FAILED', async () => {
  const response = await testApp().inject({
    method: 'POST',
    url: '/test/echo',
    headers: { 'content-type': 'application/json' },
    payload: '{"address":',
  })
  assert.equal(response.statusCode, 400)
  assert.equal(errorCode(response.payload), 'VALIDATION_FAILED')
})

test('an ApiFailure returns its code with the status from API_ERRORS', async () => {
  const response = await testApp().inject({ method: 'POST', url: '/test/forbidden', payload: { address: ADDRESS } })
  assert.equal(response.statusCode, 403)
  assert.equal(errorCode(response.payload), 'FORBIDDEN')
})

test('a response that breaks its schema is a server error', async () => {
  const response = await testApp().inject({ method: 'POST', url: '/test/bad-response', payload: { address: ADDRESS } })
  assert.equal(response.statusCode, 500)
})

test('an unknown route returns NOT_FOUND', async () => {
  const response = await testApp().inject({ method: 'GET', url: '/nothing-here' })
  assert.equal(response.statusCode, 404)
  assert.equal(errorCode(response.payload), 'NOT_FOUND')
})

test('the API registers every route of the protocol table', async () => {
  const app = testApp()
  await app.ready()
  for (const [name, spec] of Object.entries(routes)) {
    assert.ok(app.hasRoute({ method: spec.method, url: spec.path }), `${name}: ${spec.method} ${spec.path}`)
  }
})

test('a refused chain read (RPC rate limit) returns CHAIN_UNAVAILABLE, not an internal error', async () => {
  const response = await testApp().inject({ method: 'POST', url: '/test/rate-limited', payload: { address: ADDRESS } })
  assert.equal(response.statusCode, 503)
  assert.equal(errorCode(response.payload), 'CHAIN_UNAVAILABLE')
})
