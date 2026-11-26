// End-to-end run of the app flows on Ethereum Sepolia, with the local API (code/.env): the same use cases as
// the screens (src/core/flows.ts, src/core/review.ts, src/platform/chain.ts), two headless "phones", real HTTP.
// Phones sign with the testnet keys of code/.env instead of MetaMask; everything else is real:
// API, PostgreSQL, RustFS, notary and relayer, and the ProofOfAid contract on Sepolia.
//
//   node --env-file=../../.env scripts/e2e-sepolia.ts [--exception]
//
// Scenario: seed (sepolia-demo.ts) → the carrier outbids the rival → the API closes the auction →
// warehouse → carrier (clean) → carrier → beneficiary (clean: payout; --exception: 4 of 5, frozen).
import { ZERO_HASH } from '@poa/protocol'
import { parseArgs } from 'node:util'
import { createWalletClient, formatEther, http, parseEther, type Address } from 'viem'
import { sepolia } from 'viem/chains'
import { createApiClient, describeError } from '../src/core/api-client.ts'
import { readConfig, txUrl, type ConfigEnv } from '../src/core/config.ts'
import { resolveChainTarget, type ChainTarget } from '../src/core/flows.ts'
import { rpcChain } from '../src/platform/chain.ts'
import { check, headless, sleep } from './headless-phone.ts'
import { RIVAL_BID, STAKE, seedDemo, sepoliaSetup } from './sepolia-demo.ts'

process.on('unhandledRejection', (error) => {
  console.error(describeError(error))
  process.exit(1)
})

const { values } = parseArgs({ options: { exception: { type: 'boolean' }, minutes: { type: 'string' } } })
const config = readConfig(process.env as ConfigEnv)
if (config.mockApi) throw new Error('Unset EXPO_PUBLIC_MOCK_API: this run uses the real API.')
const s = sepoliaSetup()
const CARRIER_BID = parseEther('0.0025')
const { transport, phone, handover } = headless(config.apiUrl)

let step = 0
const done = (text: string) => console.log(`✓ ${++step}. ${text}`)
const eth = (wei: bigint) => `${formatEther(wei)} ETH`

// ─── Run

const health = await resolveChainTarget(createApiClient({ transport: transport(), token: () => null }), config, Date.now())
const target: ChainTarget = { chainId: health.chainId, contract: health.contract }
console.log(`Trustify end-to-end on Sepolia. API ${config.apiUrl}, contract ${target.contract}.`)

const seed = await seedDemo(s, {
  carrier: s.accounts.carrier.address.toLowerCase() as Address,
  warehouse: s.accounts.ngo.address.toLowerCase() as Address,
  beneficiary: s.accounts.ngo.address.toLowerCase() as Address,
  minutes: Number(values.minutes ?? 2),
  rivalBid: true,
})
done(`Seed: package ${seed.packageId.slice(0, 10)}…, one auction, rival bid ${eth(RIVAL_BID)}.`)

const warehouse = await phone('warehouse', s.accounts.ngo, target) // the NGO account: warehouse and beneficiary
const carrier = await phone('carrier', s.accounts.carrier, target)
done(`Sign-in (SIWE) and device certificates (EIP-712) for ${warehouse.address} and ${carrier.address}.`)

// The carrier bids through the app's contract port (MetaMask in the app; its key here).
const chain = rpcChain(config, target, async () => ({
  signer: carrier.signer,
  walletClient: createWalletClient({ account: carrier.account, chain: sepolia, transport: http(config.rpcUrl!) }),
  disconnect: async () => {},
}))
const rivalBefore = await s.client.getBalance({ address: s.accounts.rival.address })
const bidTx = await chain.placeBid(seed.jobId, CARRIER_BID, STAKE)
check((await chain.waitForReceipt(bidTx)).status === 'success', 'the bid is mined')
const board = (await carrier.api.listJobs({ packageId: seed.packageId })).jobs[0]!
check(board.taker === carrier.address && board.rewardWei === CARRIER_BID.toString(), 'the carrier holds the best bid')
check((await s.client.getBalance({ address: s.accounts.rival.address })) - rivalBefore === STAKE, 'the rival got its stake back')
done(`Bid ${eth(CARRIER_BID)} + stake ${eth(STAKE)}: the carrier leads; the rival got its ${eth(STAKE)} stake back. ${txUrl(config, bidTx)}`)

process.stdout.write('  waiting for the end of the bidding and the auction closer of the API')
for (;;) {
  const job = (await carrier.api.listJobs({ packageId: seed.packageId })).jobs[0]!
  if (job.state === 'AWARDED') break
  check(job.state === 'OPEN', `the auction is ${job.state}`)
  process.stdout.write('.')
  await sleep(10_000)
}
console.log('')
done('The API relayer closed the auction: AWARDED to the carrier.')

const link1 = await handover(warehouse, carrier, seed.packageId, seed.jobId, target)
done(`Link 1, warehouse → carrier: ACCEPTED at ${link1.level} (location ${link1.locationStatus}). ${txUrl(config, link1.txHash)}`)

const carrierBefore = await s.client.getBalance({ address: carrier.address })
const link2 = await handover(
  carrier,
  warehouse,
  seed.packageId,
  ZERO_HASH,
  target,
  values.exception
    ? {
        exception: {
          missing: 1,
          reasonClass: 'MISSING',
          description: 'One food box is missing at handover.',
          position: 'CONTESTED',
          statement: 'Five boxes were loaded at the warehouse.',
        },
      }
    : {},
)
const job = (await carrier.api.listJobs({ packageId: seed.packageId })).jobs[0]!
const timeline = await warehouse.api.getPackage(seed.packageId)
check(timeline.links.length === 2 && timeline.head === link2.digest, 'the timeline has both links, and its head is the digest both phones signed')
if (values.exception) {
  check(job.state === 'DISPUTED' && job.frozenWei === (CARRIER_BID + STAKE).toString(), 'the leg is DISPUTED with bid and stake frozen')
  done(`Link 2, carrier → beneficiary: ACCEPTED_WITH_EXCEPTION (4 of 5). ${eth(CARRIER_BID + STAKE)} frozen for the arbiter. ${txUrl(config, link2.txHash)}`)
} else {
  const paid = (await s.client.getBalance({ address: carrier.address })) - carrierBefore
  check(job.state === 'COMPLETED' && paid === CARRIER_BID + STAKE, `the carrier received bid + stake (got ${eth(paid)})`)
  done(`Link 2, carrier → beneficiary: ACCEPTED. Package ${timeline.state}; the carrier received ${eth(paid)} (bid + stake). ${txUrl(config, link2.txHash)}`)
}
console.log(`All checks passed. Package ${seed.packageId}.`)
process.exit(0)
