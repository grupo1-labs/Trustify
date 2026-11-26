import type { StoredEvent } from '@poa/protocol'
import type { Address, Hex } from 'viem'
import { decodeLog, type RawLog } from '@poa/protocol/decode'

/** Read side of the chain. The RPC implementation is in chain.ts; tests use a fake. */
export type Source = {
  latestBlock(): Promise<bigint>
  logs(fromBlock: bigint, toBlock: bigint): Promise<RawLog[]>
  txFrom(hash: Hex): Promise<Address>
  blockTime(blockNumber: bigint): Promise<number>
}

/** Write side. `commit` stores the events and the cursor in one transaction. Duplicates are ignored. */
export type Store = {
  /** First block not yet synced; null before the first sync. */
  nextBlock(): Promise<bigint | null>
  commit(events: StoredEvent[], nextBlock: bigint, syncedAt: number): Promise<void>
}

export type SyncOptions = {
  startBlock: bigint
  /** Blocks behind the chain head that the indexer never reads. */
  confirmations: number
  /** Maximum blocks per eth_getLogs call. */
  chunk: number
  now: () => number
}

export const DEFAULTS = { confirmations: 5, chunk: 2_000 } as const

/**
 * Reads the logs from the cursor to latest − confirmations, in chunks, and commits each chunk with its cursor.
 * A restart continues from the saved cursor. Running it twice over the same blocks stores nothing new.
 */
export async function syncOnce(source: Source, store: Store, options: SyncOptions): Promise<{ stored: number; syncedBlock: bigint | null }> {
  const safe = (await source.latestBlock()) - BigInt(options.confirmations)
  let from = (await store.nextBlock()) ?? options.startBlock
  let stored = 0
  if (from > safe) {
    await store.commit([], from, options.now())
    return { stored, syncedBlock: from - 1n }
  }
  while (from <= safe) {
    const to = from + BigInt(options.chunk) - 1n < safe ? from + BigInt(options.chunk) - 1n : safe
    const events: StoredEvent[] = []
    const senders = new Map<Hex, Address>()
    const times = new Map<bigint, number>()
    for (const log of await source.logs(from, to)) {
      if (log.blockNumber < from || log.blockNumber > to) continue
      if (!senders.has(log.transactionHash)) senders.set(log.transactionHash, await source.txFrom(log.transactionHash))
      if (!times.has(log.blockNumber)) times.set(log.blockNumber, await source.blockTime(log.blockNumber))
      const event = decodeLog(log, senders.get(log.transactionHash)!, times.get(log.blockNumber)!)
      if (event) events.push(event)
    }
    await store.commit(events, to + 1n, options.now())
    stored += events.length
    from = to + 1n
  }
  return { stored, syncedBlock: from - 1n }
}

/** Retries an RPC call with exponential backoff. RPC nodes reject bursts and large ranges now and then. */
export async function withRetry<T>(call: () => Promise<T>, attempts = 5, baseMs = 500): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await call()
    } catch (error) {
      if (attempt >= attempts) throw error
      await new Promise((resolve) => setTimeout(resolve, baseMs * 2 ** (attempt - 1)))
    }
  }
}
