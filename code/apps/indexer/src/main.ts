// Event indexer: copies the ProofOfAid events into PostgreSQL and serves the dashboard read routes.
//   node --env-file-if-exists=../../.env src/main.ts
import { readFileSync } from 'node:fs'
import { z } from 'zod'
import { rpcSource } from './chain.ts'
import { connect, migrate, pgStore } from './db.ts'
import { buildServer } from './server.ts'
import { DEFAULTS, syncOnce } from './sync.ts'

const Env = z.object({
  RPC_URL: z.url(),
  RPC_FALLBACK_URL: z.preprocess((value) => (value === '' ? undefined : value), z.url().optional()),
  CHAIN_ID: z.coerce.number().int().positive(),
  PROOF_OF_AID_ADDRESS: z
    .string()
    .regex(/^0x[0-9a-fA-F]{40}$/)
    .transform((value) => value.toLowerCase() as `0x${string}`),
  DATABASE_URL: z.url(),
  INDEXER_DATABASE_URL: z.url().optional(),
  INDEXER_PORT: z.coerce.number().int().positive().default(3100),
  INDEXER_POLL_MS: z.coerce.number().int().positive().default(15_000),
  // Blocks behind the chain head that the indexer never reads.
  INDEXER_CONFIRMATIONS: z.coerce.number().int().min(0).default(DEFAULTS.confirmations),
  // Default: the deployment block in contracts/deployments/<chainId>.json.
  INDEXER_START_BLOCK: z.coerce.bigint().optional(),
})
const env = Env.parse(process.env)

function deploymentBlock(): bigint {
  const file = new URL(`../../../contracts/deployments/${env.CHAIN_ID}.json`, import.meta.url)
  const deployment = JSON.parse(readFileSync(file, 'utf8')) as { deploymentBlock?: number; proofOfAid: string }
  if (deployment.proofOfAid.toLowerCase() !== env.PROOF_OF_AID_ADDRESS) throw new Error(`${file.pathname} names another contract. Set INDEXER_START_BLOCK.`)
  return BigInt(deployment.deploymentBlock ?? 0)
}

const target = { chainId: env.CHAIN_ID, contract: env.PROOF_OF_AID_ADDRESS }
const startBlock = env.INDEXER_START_BLOCK ?? deploymentBlock()
const sql = connect(env.INDEXER_DATABASE_URL ?? env.DATABASE_URL)
await migrate(sql)
const store = pgStore(sql, target)
const source = rpcSource(env.RPC_URL, env.PROOF_OF_AID_ADDRESS, env.RPC_FALLBACK_URL)

const app = buildServer(
  { target: { ...target, startBlock, confirmations: env.INDEXER_CONFIRMATIONS }, events: store.events, state: store.state, now: Date.now },
  { logger: true },
)
await app.listen({ host: '127.0.0.1', port: env.INDEXER_PORT })

async function loop() {
  try {
    const { stored, syncedBlock } = await syncOnce(source, store, { startBlock, ...DEFAULTS, confirmations: env.INDEXER_CONFIRMATIONS, now: Date.now })
    if (stored > 0) app.log.info({ stored, syncedBlock: syncedBlock?.toString() }, 'events stored')
  } catch (error) {
    app.log.error(error, 'sync failed; retrying at the next poll')
  }
  setTimeout(loop, env.INDEXER_POLL_MS)
}
void loop()
