import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, test } from 'node:test'
import { createPublicClient } from 'viem'
import { rpcTransport } from '../src/rpc.ts'

// The chain RPC of the API and the indexer: a second node answers when the first one refuses.

type Node = { url: string; calls: () => number }
const servers: Server[] = []
after(() => servers.forEach((server) => server.close()))

/** A JSON-RPC node that answers eth_blockNumber with `block`, refuses with HTTP 429 when `block` is null, or reverts. */
async function node(block: number | null | 'revert'): Promise<Node> {
  let calls = 0
  const server = createServer((request, response) => {
    let body = ''
    request.on('data', (chunk) => (body += chunk))
    request.on('end', () => {
      calls += 1
      const { id } = JSON.parse(body) as { id: number }
      if (block === null) {
        response.writeHead(429, { 'content-type': 'application/json' }).end(JSON.stringify({ code: -32005, message: 'Too Many Requests' }))
        return
      }
      if (block === 'revert') {
        response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id, error: { code: 3, message: 'execution reverted', data: '0x' } }))
        return
      }
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id, result: `0x${block.toString(16)}` }))
    })
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, calls: () => calls }
}

const blockNumber = (transport: ReturnType<typeof rpcTransport>) => createPublicClient({ transport }).getBlockNumber({ cacheTime: 0 })

test('the primary node answers while it works, and the fallback gets no request', async () => {
  const [primary, fallback] = await Promise.all([node(100), node(200)])
  assert.equal(await blockNumber(rpcTransport(primary.url, fallback.url, { retryCount: 0 })), 100n)
  assert.equal(fallback.calls(), 0)
})

test('a request that the primary node refuses (429) goes to the fallback node', async () => {
  const [primary, fallback] = await Promise.all([node(null), node(200)])
  assert.equal(await blockNumber(rpcTransport(primary.url, fallback.url, { retryCount: 0 })), 200n)
  assert.equal(primary.calls(), 1)
})

test('a revert is an answer of the chain: it does not go to the fallback node', async () => {
  const [primary, fallback] = await Promise.all([node('revert'), node(200)])
  const client = createPublicClient({ transport: rpcTransport(primary.url, fallback.url, { retryCount: 0 }) })
  await assert.rejects(client.call({ to: `0x${'11'.repeat(20)}`, data: '0x' }), /revert/)
  assert.equal(fallback.calls(), 0)
})

test('without a fallback, a refusal of the only node is an error', async () => {
  const primary = await node(null)
  await assert.rejects(blockNumber(rpcTransport(primary.url, undefined, { retryCount: 0 })), /429|Too Many Requests/)
})

test('when both nodes refuse, the request fails', async () => {
  const [primary, fallback] = await Promise.all([node(null), node(null)])
  await assert.rejects(blockNumber(rpcTransport(primary.url, fallback.url, { retryCount: 0 })), /429|Too Many Requests/)
})
