// SIMULATED API server for tests with two phones before the real API exists (apps/api, owner B).
// It serves the HTTP contract of @poa/protocol from the same mock backend as the in-app mock mode,
// with one world shared by every phone. The API, the notary and the contract are simulated; the phones,
// their device keys, cameras and signatures are real. Phones sign in with the public test keys.
//
//   node scripts/mock-server.ts          (port 3000, or MOCK_API_PORT)
//   adb -s <serial> reverse tcp:3000 tcp:3000
//   EXPO_PUBLIC_MOCK_API=server npx expo start
import { readFileSync } from 'node:fs'
import { createServer, type IncomingMessage } from 'node:http'
import type { Address, Hex } from 'viem'
import type { TransportRequest } from '../src/core/api-client.ts'
import { createMockBackend, DEFAULT_MOCK_SETTINGS, MockRevert, type MockSettings } from '../src/core/mock/backend.ts'
import { localControls } from '../src/core/mock/controls.ts'

const port = Number(process.env.MOCK_API_PORT ?? 3000)
const fixture = (name: string) => JSON.parse(readFileSync(new URL(`../../../packages/protocol/fixtures/${name}`, import.meta.url), 'utf8'))

let settings: MockSettings = { ...DEFAULT_MOCK_SETTINGS }
const uploads = new Map<string, Uint8Array>()
const backend = createMockBackend({
  fixtures: { jobs: fixture('api.jobs.json'), manifestResponse: fixture('api.manifest-response.json') },
  now: Date.now,
  readFile: async (uri) => {
    const bytes = uploads.get(uri)
    if (bytes === undefined) throw new Error(`unknown upload ${uri}`)
    return bytes
  },
  settings: () => settings,
  sharedWorld: true,
})

async function readBody(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks)
}

/** Mock-only routes under /mock: the simulated contract and the stand-in for a camera. */
async function control(method: string, path: string, body: unknown, me: Address | null): Promise<[number, unknown]> {
  if (me === null) return [401, { error: { message: 'Sign in first.' } }]
  const controls = localControls(backend, () => me)
  const match = (pattern: RegExp) => pattern.exec(path)
  try {
    let m: RegExpExecArray | null
    if (method === 'GET' && (m = match(/^\/peer-qr\/([0-9a-f-]{36})$/))) return [200, { result: await controls.peerQrText(m[1]) }]
    if (method === 'GET' && path === '/incoming') return [200, { result: await controls.incomingHandovers() }]
    if (method === 'POST' && (m = match(/^\/incoming\/(0x[0-9a-f]{64})$/))) return [200, { result: await controls.startIncomingHandover(m[1] as Hex) }]
    if (method === 'POST' && path === '/chain/bids') {
      const bid = body as { jobId: Hex; amountWei: string; stakeWei: string }
      return [200, { result: await controls.placeBid(bid.jobId, BigInt(bid.amountWei), BigInt(bid.stakeWei)) }]
    }
    if (method === 'GET' && (m = match(/^\/chain\/receipts\/(0x[0-9a-f]{64})$/))) return [200, { result: await controls.receipt(m[1] as Hex) }]
    if (method === 'GET' && (m = match(/^\/chain\/claimable\/(0x[0-9a-f]{40})$/)))
      return [200, { result: (await controls.claimable(m[1] as Address)).toString() }]
    if (method === 'GET' && (m = match(/^\/chain\/bid-history\/(0x[0-9a-f]{40})$/))) return [200, { result: await controls.bidHistory(m[1] as Address) }]
    if (method === 'POST' && path === '/chain/job-ngos') return [200, { result: await controls.jobNgos((body as { jobIds: Hex[] }).jobIds) }]
    if (method === 'GET' && (m = match(/^\/chain\/warehouse-packages\/(0x[0-9a-f]{40})$/)))
      return [200, { result: await controls.warehousePackages(m[1] as Address) }]
    if (method === 'GET' && (m = match(/^\/chain\/beneficiary-packages\/(0x[0-9a-f]{40})$/)))
      return [200, { result: await controls.beneficiaryPackages(m[1] as Address) }]
    if (method === 'POST' && path === '/chain/withdraw') return [200, { result: await controls.withdraw() }]
    if (method === 'GET' && (m = match(/^\/chain\/packages\/(0x[0-9a-f]{64})$/))) return [200, { result: await controls.getPackage(m[1] as Hex) }]
    return [404, { error: { message: `No mock route ${method} ${path}` } }]
  } catch (error) {
    if (error instanceof MockRevert) return [422, { revert: error.errorName }]
    return [409, { error: { message: error instanceof Error ? error.message : String(error) } }]
  }
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? '/', `http://localhost:${port}`)
  const method = request.method ?? 'GET'
  let status = 500
  let payload: unknown = null
  try {
    const raw = await readBody(request)
    const headers: Record<string, string> = {}
    if (request.headers.authorization) headers.Authorization = request.headers.authorization
    if (request.headers['x-mock-persona']) headers['X-Mock-Persona'] = String(request.headers['x-mock-persona'])
    // The phone sends its mock settings (tampering, simulated decisions): the last phone to ask wins.
    if (request.headers['x-mock-settings']) settings = { ...settings, ...JSON.parse(String(request.headers['x-mock-settings'])) }
    const contentType = request.headers['content-type'] ?? ''

    if (url.pathname.startsWith('/mock/')) {
      const me = backend.accountOf((headers.Authorization ?? '').replace(/^Bearer /, ''))
      ;[status, payload] = await control(method, url.pathname.slice('/mock'.length), raw.length > 0 ? JSON.parse(raw.toString('utf8')) : undefined, me)
    } else {
      let json: unknown
      let multipart: TransportRequest['multipart'] = null
      if (contentType.startsWith('multipart/form-data')) {
        const form = await new Request(url, { method: 'POST', headers: { 'content-type': contentType }, body: new Uint8Array(raw) }).formData()
        const fields: Record<string, string> = {}
        let file: { uri: string; name: string; type: string } | null = null
        // Node's FormData: the React Native global types of the app declare another FormData.
        const parts = (form as unknown as { entries(): Iterable<[string, string | File]> }).entries()
        for (const [key, value] of parts) {
          if (typeof value === 'string') fields[key] = value
          else {
            const uri = `upload://${uploads.size + 1}`
            uploads.set(uri, new Uint8Array(await value.arrayBuffer()))
            file = { uri, name: value.name, type: value.type }
          }
        }
        if (file === null) throw new Error('multipart without a file part')
        multipart = { fields, file }
      } else if (raw.length > 0) {
        json = JSON.parse(raw.toString('utf8'))
      }
      const query = [...url.searchParams.keys()].length > 0 ? Object.fromEntries(url.searchParams) : null
      const result = await backend.handle({ route: '', method: method as 'GET' | 'POST', path: url.pathname, query, headers, json, multipart })
      status = result.status
      payload = result.body
    }
  } catch (error) {
    status = 400
    payload = { error: { code: 'VALIDATION_FAILED', message: error instanceof Error ? error.message : String(error) } }
  }
  response.writeHead(status, { 'content-type': 'application/json' })
  response.end(JSON.stringify(payload))
  console.log(`${new Date().toISOString().slice(11, 19)} ${method} ${url.pathname} → ${status}`)
})

server.listen(port, '0.0.0.0', () => {
  console.log(`SIMULATED Trustify API (mock backend, shared world) on http://0.0.0.0:${port}`)
  console.log('Phones: adb -s <serial> reverse tcp:3000 tcp:3000, then EXPO_PUBLIC_MOCK_API=server npx expo start')
})
