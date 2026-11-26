import assert from 'node:assert/strict'
import { test } from 'node:test'
import { proofOfAidAbi, type StoredEvent } from '@poa/protocol'
import { encodeAbiParameters, encodeEventTopics, type Address, type Hex } from 'viem'
import type { RawLog } from '@poa/protocol/decode'
import { syncOnce, withRetry, type Source, type Store } from '../src/sync.ts'

const WITHDRAWN = proofOfAidAbi.find((item) => item.type === 'event' && item.name === 'Withdrawn')!

function withdrawnLog(blockNumber: bigint, logIndex = 0): RawLog {
  const account = `0x${blockNumber.toString(16).padStart(40, '0')}` as Address
  return {
    blockNumber,
    logIndex,
    transactionHash: `0x${blockNumber.toString(16).padStart(64, '0')}` as Hex,
    topics: encodeEventTopics({ abi: [WITHDRAWN], eventName: 'Withdrawn', args: { account } } as never) as Hex[],
    data: encodeAbiParameters([{ type: 'uint256' }], [blockNumber]),
  }
}

/** A chain with one Withdrawn log per block, and a record of every eth_getLogs range. */
function fakeChain(latest: bigint, start = 100n) {
  const ranges: Array<[bigint, bigint]> = []
  const source: Source = {
    latestBlock: async () => latest,
    logs: async (from, to) => {
      ranges.push([from, to])
      const logs: RawLog[] = []
      for (let block = from; block <= to; block++) if (block >= start && block <= latest) logs.push(withdrawnLog(block))
      return logs
    },
    txFrom: async () => `0x${'aa'.repeat(20)}`,
    blockTime: async (block) => 1_790_000_000 + Number(block) * 12,
  }
  return { source, ranges, setLatest: (value: bigint) => (latest = value) }
}

/** In-memory store with the same rules as PostgreSQL: primary key (block, log index), cursor in the same commit. */
function memoryStore() {
  const rows = new Map<string, StoredEvent>()
  let cursor: bigint | null = null
  const store: Store = {
    nextBlock: async () => cursor,
    commit: async (events, next) => {
      for (const event of events) {
        const key = `${event.blockNumber}/${event.logIndex}`
        if (!rows.has(key)) rows.set(key, event)
      }
      cursor = next
    },
  }
  return { store, rows, cursor: () => cursor }
}

const options = { startBlock: 100n, confirmations: 5, chunk: 2_000, now: () => 0 }

test('reads from the start block to latest − 5 in chunks of at most 2 000 blocks', async () => {
  const chain = fakeChain(5_205n)
  const { store, rows, cursor } = memoryStore()
  const result = await syncOnce(chain.source, store, options)
  assert.equal(result.syncedBlock, 5_200n)
  assert.equal(rows.size, 5_101)
  assert.equal(cursor(), 5_201n)
  assert.deepEqual(chain.ranges, [
    [100n, 2_099n],
    [2_100n, 4_099n],
    [4_100n, 5_200n],
  ])
  for (const [from, to] of chain.ranges) assert.ok(to - from + 1n <= 2_000n)
})

test('never stores blocks after latest − 5', async () => {
  const chain = fakeChain(150n)
  const { store, rows } = memoryStore()
  await syncOnce(chain.source, store, options)
  assert.ok([...rows.values()].every((event) => event.blockNumber <= 145))
  assert.ok(chain.ranges.every(([, to]) => to <= 145n))
})

test('a second run over the same blocks adds no rows', async () => {
  const chain = fakeChain(300n)
  const { store, rows } = memoryStore()
  await syncOnce(chain.source, store, options)
  const before = rows.size
  await syncOnce(chain.source, store, options)
  assert.equal(rows.size, before)
  // Replaying the whole range from scratch into the same store adds nothing either.
  await syncOnce(chain.source, { ...store, nextBlock: async () => null }, options)
  assert.equal(rows.size, before)
})

test('after a restart it continues from the saved cursor', async () => {
  const chain = fakeChain(300n)
  const { store } = memoryStore()
  await syncOnce(chain.source, store, options)
  chain.ranges.length = 0
  chain.setLatest(400n)
  await syncOnce(chain.source, store, options)
  assert.deepEqual(chain.ranges, [[296n, 395n]])
})

test('with no new blocks it only refreshes the sync time', async () => {
  const chain = fakeChain(300n)
  const { store } = memoryStore()
  await syncOnce(chain.source, store, options)
  chain.ranges.length = 0
  const commits: number[] = []
  await syncOnce(chain.source, { ...store, commit: async (events, next, at) => void commits.push(events.length, Number(next), at) }, { ...options, now: () => 99 })
  assert.deepEqual(chain.ranges, [])
  assert.deepEqual(commits, [0, 296, 99])
})

test('RPC calls are retried with backoff', async () => {
  let calls = 0
  const value = await withRetry(async () => {
    if (++calls < 3) throw new Error('rate limited')
    return 'ok'
  }, 5, 1)
  assert.equal(value, 'ok')
  assert.equal(calls, 3)
  await assert.rejects(withRetry(async () => Promise.reject(new Error('down')), 2, 1), /down/)
})
