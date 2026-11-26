import { buildApp } from './app.ts'
import { closeExpiredAuctions } from './auctions.ts'
import { createChain } from './chain.ts'
import { loadConfig } from './config.ts'
import { connect } from './db/index.ts'
import { createEvidenceStore } from './evidence.ts'

const config = loadConfig(process.env)
const store = createEvidenceStore({
  endpoint: config.S3_ENDPOINT,
  region: config.S3_REGION,
  accessKeyId: config.S3_ACCESS_KEY,
  secretAccessKey: config.S3_SECRET_KEY,
  bucket: config.S3_BUCKET,
})
await store.ensureBucket()
const deps = {
  // Every phone polls GET /jobs: a 10-second cache keeps the RPC provider under its rate limit.
  config: { chainId: config.CHAIN_ID, contract: config.PROOF_OF_AID_ADDRESS, siweDomain: config.SIWE_DOMAIN, jobCacheMs: 10_000 },
  now: Date.now,
  db: await connect(config.DATABASE_URL),
  chain: createChain(config.RPC_URL, config.CHAIN_ID, config.PROOF_OF_AID_ADDRESS, config.NOTARY_PRIVATE_KEY, config.RPC_FALLBACK_URL),
  evidence: { store, masterKey: config.EVIDENCE_MASTER_KEY },
}
const app = buildApp(deps, { logger: true })
// 0.0.0.0: phones on a hotspot reach the API through the LAN address of the laptop.
await app.listen({ host: '0.0.0.0', port: config.API_PORT })
setInterval(() => void closeExpiredAuctions(deps, console).catch((error) => app.log.error(error)), 60_000)
