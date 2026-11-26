// PostgreSQL rules of the index. Needs DATABASE_URL: docker compose up -d --wait.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { connect, migrate, pgStore } from '../../src/db.ts'
import { syncOnce, type Source } from '../../src/sync.ts'
import { seedScenario } from '../fixtures.ts'

const SCHEMA = `indexer_test_${process.pid}`
const sql = connect(process.env.DATABASE_URL ?? 'postgres://poa:poa@localhost:5432/poa')
const target = { chainId: 11155111, contract: `0x${'dd'.repeat(20)}` as const }
const store = pgStore(sql, target, SCHEMA)
const { events } = seedScenario()

before(async () => {
  await migrate(sql, SCHEMA)
  await migrate(sql, SCHEMA) // idempotent
})
after(async () => {
  await sql`drop schema ${sql(SCHEMA)} cascade`
  await sql.end()
})

test('events and cursor are committed together; a second commit of the same events adds no rows', async () => {
  await store.commit(events, 500n, 1)
  await store.commit(events, 500n, 2)
  assert.equal((await store.events()).length, events.length)
  assert.deepEqual(await store.state(), { nextBlock: 500n, syncedAt: 2 })
  assert.deepEqual(await store.events(), events)
})

test('an update, a delete or a truncate on chain_events fails', async () => {
  const table = sql`${sql(SCHEMA)}.chain_events`
  await assert.rejects(sql`update ${table} set event = 'Forged'`, /append-only/)
  await assert.rejects(sql`delete from ${table}`, /append-only/)
  await assert.rejects(sql`truncate ${table}`, /append-only/)
  assert.equal((await store.events()).length, events.length)
})

test('a failed commit stores neither the events nor the cursor', async () => {
  const bad = { ...events[0]!, blockNumber: 999, event: 'Broken', args: { value: 'x' }, txHash: null as never }
  await assert.rejects(store.commit([{ ...events[0]!, blockNumber: 998 }, bad], 1000n, 3))
  assert.equal((await store.events()).length, events.length)
  assert.equal((await store.state())!.nextBlock, 500n)
})

test('the index refuses a cursor of another contract', async () => {
  const other = pgStore(sql, { chainId: 11155111, contract: `0x${'ee'.repeat(20)}` }, SCHEMA)
  await assert.rejects(other.nextBlock(), /belongs to contract/)
})

test('a sync after a restart continues from the stored cursor', async () => {
  const ranges: Array<[bigint, bigint]> = []
  const source: Source = {
    latestBlock: async () => 600n,
    logs: async (from, to) => (ranges.push([from, to]), []),
    txFrom: async () => `0x${'aa'.repeat(20)}`,
    blockTime: async () => 0,
  }
  await syncOnce(source, pgStore(sql, target, SCHEMA), { startBlock: 1n, confirmations: 5, chunk: 2_000, now: () => 4 })
  assert.deepEqual(ranges, [[500n, 595n]])
})
