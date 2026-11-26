import type { StoredEvent } from '@poa/protocol'
import postgres from 'postgres'
import type { Address, Hex } from 'viem'
import type { Store } from './sync.ts'

export type Sql = postgres.Sql

/**
 * Tables of the indexer, in their own schema of the API database. chain_events is append-only:
 * triggers refuse UPDATE, DELETE and TRUNCATE (the pattern of apps/api/drizzle/0003_append_only_logs.sql).
 */
export async function migrate(sql: Sql, schema = 'indexer'): Promise<void> {
  const s = sql(schema)
  await sql`create schema if not exists ${s}`
  await sql`
    create table if not exists ${s}.chain_events (
      block_number bigint not null,
      log_index integer not null,
      tx_hash text not null,
      tx_from text not null,
      block_time_sec bigint not null,
      event text not null,
      args jsonb not null,
      primary key (block_number, log_index)
    )`
  await sql`
    create table if not exists ${s}.sync_state (
      id smallint primary key check (id = 1),
      chain_id integer not null,
      contract text not null,
      next_block bigint not null,
      synced_at bigint not null
    )`
  await sql`
    create or replace function ${s}.forbid_change() returns trigger language plpgsql as $$
    begin
      raise exception '% is append-only', TG_TABLE_NAME;
    end
    $$`
  await sql`drop trigger if exists chain_events_append_only on ${s}.chain_events`
  await sql`
    create trigger chain_events_append_only before update or delete on ${s}.chain_events
      for each row execute function ${s}.forbid_change()`
  await sql`drop trigger if exists chain_events_no_truncate on ${s}.chain_events`
  await sql`
    create trigger chain_events_no_truncate before truncate on ${s}.chain_events
      for each statement execute function ${s}.forbid_change()`
}

export type Target = { chainId: number; contract: Address }

/** Store of the sync loop. The cursor belongs to one chain and one contract: another one is refused. */
export function pgStore(sql: Sql, target: Target, schema = 'indexer'): Store & { events(): Promise<StoredEvent[]>; state(): Promise<{ nextBlock: bigint; syncedAt: number } | null> } {
  const s = sql(schema)
  async function state() {
    const [row] = await sql<Array<{ chain_id: number; contract: string; next_block: string; synced_at: string }>>`
      select chain_id, contract, next_block, synced_at from ${s}.sync_state where id = 1`
    if (!row) return null
    if (row.chain_id !== target.chainId || row.contract !== target.contract) {
      throw new Error(`The index belongs to contract ${row.contract} on chain ${row.chain_id}. Use another schema or database.`)
    }
    return { nextBlock: BigInt(row.next_block), syncedAt: Number(row.synced_at) }
  }
  return {
    state,
    async nextBlock() {
      return (await state())?.nextBlock ?? null
    },
    async commit(events, nextBlock, syncedAt) {
      await sql.begin(async (tx) => {
        for (const event of events) {
          await tx`
            insert into ${s}.chain_events (block_number, log_index, tx_hash, tx_from, block_time_sec, event, args)
            values (${event.blockNumber}, ${event.logIndex}, ${event.txHash}, ${event.txFrom}, ${event.blockTimeSec}, ${event.event}, ${tx.json(event.args)})
            on conflict (block_number, log_index) do nothing`
        }
        await tx`
          insert into ${s}.sync_state (id, chain_id, contract, next_block, synced_at)
          values (1, ${target.chainId}, ${target.contract}, ${nextBlock.toString()}, ${syncedAt})
          on conflict (id) do update set next_block = excluded.next_block, synced_at = excluded.synced_at`
      })
    },
    async events() {
      const rows = await sql<
        Array<{ block_number: string; log_index: number; tx_hash: string; tx_from: string; block_time_sec: string; event: string; args: StoredEvent['args'] }>
      >`select * from ${s}.chain_events order by block_number, log_index`
      return rows.map((row) => ({
        blockNumber: Number(row.block_number),
        logIndex: row.log_index,
        txHash: row.tx_hash as Hex,
        txFrom: row.tx_from as Address,
        blockTimeSec: Number(row.block_time_sec),
        event: row.event,
        args: row.args,
      }))
    },
  }
}

export const connect = (url: string) => postgres(url, { onnotice: () => {} })
