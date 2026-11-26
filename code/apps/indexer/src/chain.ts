import { rpcTransport } from '@poa/protocol'
import { createPublicClient, type Address } from 'viem'
import type { Source } from './sync.ts'
import { withRetry } from './sync.ts'

/** eth_getLogs over the contract address, with retries. With `fallbackUrl`, a second node answers what the first refuses. */
export function rpcSource(rpcUrl: string, contract: Address, fallbackUrl?: string): Source {
  const client = createPublicClient({ transport: rpcTransport(rpcUrl, fallbackUrl, { retryCount: 0 }) })
  return {
    latestBlock: () => withRetry(() => client.getBlockNumber({ cacheTime: 0 })),
    logs: (fromBlock, toBlock) =>
      withRetry(async () =>
        (await client.getLogs({ address: contract, fromBlock, toBlock })).map((log) => ({
          blockNumber: log.blockNumber!,
          logIndex: log.logIndex!,
          transactionHash: log.transactionHash!,
          data: log.data,
          topics: log.topics,
        })),
      ),
    txFrom: (hash) => withRetry(async () => (await client.getTransaction({ hash })).from),
    blockTime: (blockNumber) => withRetry(async () => Number((await client.getBlock({ blockNumber })).timestamp)),
  }
}
