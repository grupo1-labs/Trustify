// Initial state for the phone demo on Ethereum Sepolia, with the local API (code/.env).
// It registers the carrier, creates one package in the custody of the warehouse and one auction for the
// leg warehouse → carrier. A rival bids first, so the carrier's lower bid refunds the rival's stake.
// The last handover, carrier → beneficiary, starts no job. The API database gets the off-chain part.
//
//   node --env-file=../../.env scripts/sepolia-demo.ts [--carrier 0x…] [--warehouse 0x…] [--beneficiary 0x…] [--minutes 4]
//
// Defaults: warehouse = the NGO account (DEPLOYER_PRIVATE_KEY); carrier = DELIVERER_PRIVATE_KEY; beneficiary = the
// demo beneficiary phone (DEMO_BENEFICIARY). Its key stays in that phone's MetaMask.
// Testnet only. The script spends Sepolia ETH of the NGO account: budget, gas, and top-ups for the relayer.
import { OrgKind, TERMS_SCHEMA, ZERO_HASH, contentsRoot, hashJson, proofOfAidAbi, randomBytes32, type JobTerms } from '@poa/protocol'
import { parseArgs } from 'node:util'
import {
  createPublicClient,
  createWalletClient,
  formatEther,
  http,
  keccak256,
  parseEther,
  stringToBytes,
  type Address,
  type Hex,
  type PrivateKeyAccount,
} from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { sepolia } from 'viem/chains'
import { connect } from '../../api/src/db/index.ts'
import { jobs, packageItems, packages } from '../../api/src/db/schema.ts'

export const BUDGET = parseEther('0.003')
export const STAKE = parseEther('0.001')
export const RIVAL_BID = parseEther('0.0028')

const env = (name: string): string => {
  const value = process.env[name]
  if (!value) throw new Error(`Set ${name} in code/.env`)
  return value
}
const key = (name: string) => privateKeyToAccount(env(name) as Hex)
const lower = (address: string) => address.toLowerCase() as Address

export function sepoliaSetup() {
  if (Number(env('CHAIN_ID')) !== sepolia.id) throw new Error('code/.env must point to Sepolia (CHAIN_ID=11155111)')
  const transport = http(env('RPC_URL'))
  const client = createPublicClient({ chain: sepolia, transport, pollingInterval: 2_000 })
  const contract = lower(env('PROOF_OF_AID_ADDRESS'))
  const accounts = {
    ngo: key('DEPLOYER_PRIVATE_KEY'), // NGO, identity attester and arbiter of the deployment
    notary: key('NOTARY_PRIVATE_KEY'), // relayer of the API: pays gas for closeAuction and recordTransfer
    carrier: key('DELIVERER_PRIVATE_KEY'),
    rival: key('BENEFICIARY_PRIVATE_KEY'), // a second funded account, used as the rival carrier
  }
  const read = <T>(functionName: string, args: readonly unknown[]) =>
    client.readContract({ address: contract, abi: proofOfAidAbi, functionName, args } as never) as Promise<T>
  async function write(from: PrivateKeyAccount, functionName: string, args: readonly unknown[], value?: bigint) {
    const wallet = createWalletClient({ account: from, chain: sepolia, transport })
    const { request } = await client.simulateContract({ account: from, address: contract, abi: proofOfAidAbi, functionName, args, value } as never)
    const hash = await wallet.writeContract(request as never)
    const receipt = await client.waitForTransactionReceipt({ hash })
    if (receipt.status !== 'success') throw new Error(`${functionName} reverted: ${hash}`)
    return hash
  }
  async function send(from: PrivateKeyAccount, to: Address, value: bigint) {
    const wallet = createWalletClient({ account: from, chain: sepolia, transport })
    await client.waitForTransactionReceipt({ hash: await wallet.sendTransaction({ to, value }) })
  }
  return { client, contract, accounts, read, write, send }
}

export type Setup = ReturnType<typeof sepoliaSetup>
const label = (text: string): Hex => keccak256(stringToBytes(text))

/** Tops up an account from the NGO when its balance is below `min`. */
async function topUp(s: Setup, to: Address, min: bigint, amount: bigint, name: string) {
  const balance = await s.client.getBalance({ address: to })
  if (balance >= min) return
  await s.send(s.accounts.ngo, to, amount)
  console.log(`  funded ${name} ${to} with ${formatEther(amount)} ETH`)
}

/** The carrier needs an eligible organization: a verified individual when it has none. */
async function ensureOrganization(s: Setup, member: Address, name: string) {
  const org = await s.read<Hex>('orgOf', [member])
  const eligibleUntil = BigInt(Math.floor(Date.now() / 1000) + 365 * 86_400)
  if (org === ZERO_HASH) {
    await s.write(s.accounts.ngo, 'registerOrganization', [label(`nullifier/${member}`), member, OrgKind.INDIVIDUAL, eligibleUntil])
    console.log(`  registered ${name} ${member} as a verified individual`)
    return
  }
  const view = await s.read<{ admin: Address; kind: number; eligibleUntil: bigint }>('getOrganization', [org])
  if (view.eligibleUntil * 1000n <= BigInt(Date.now())) {
    await s.write(s.accounts.ngo, 'registerOrganization', [org, view.admin, view.kind, eligibleUntil])
    console.log(`  renewed the eligibility of ${name}`)
  }
}

/** The beneficiary account of the demo phone. Also the default beneficiary of the dashboard form (labels.json). */
export const DEMO_BENEFICIARY: Address = '0xd5667d8dfd5c84297e8c61b649cdcf3124dea659'

export type DemoOptions = { carrier: Address; warehouse: Address; beneficiary: Address; minutes: number; rivalBid: boolean }

export async function seedDemo(s: Setup, options: DemoOptions) {
  console.log(`Contract ${s.contract} on Sepolia. Carrier ${options.carrier}.`)
  await topUp(s, s.accounts.notary.address, parseEther('0.02'), parseEther('0.05'), 'the relayer')
  await topUp(s, options.carrier, parseEther('0.004'), parseEther('0.01'), 'the carrier')
  await ensureOrganization(s, options.carrier, 'the carrier')
  if (options.rivalBid) {
    await topUp(s, s.accounts.rival.address, parseEther('0.004'), parseEther('0.01'), 'the rival carrier')
    await ensureOrganization(s, lower(s.accounts.rival.address), 'the rival carrier')
  }

  const packageId = randomBytes32()
  const items = [
    { itemId: randomBytes32(), description: 'Food box, 12 kg', salt: randomBytes32(), quantity: 5 },
    { itemId: randomBytes32(), description: 'Hygiene kit', salt: randomBytes32(), quantity: 2 },
  ]
  await s.write(s.accounts.ngo, 'registerPackage', [packageId, contentsRoot(items), options.warehouse, options.beneficiary, ZERO_HASH])

  const terms: JobTerms = {
    schema: TERMS_SCHEMA,
    kind: 'TRANSPORT',
    origin: 'NGO warehouse A',
    destination: 'Beneficiary (with phone)',
    instructions: 'Keep the boxes dry. Photograph the label at each handover.',
  }
  const now = Number((await s.client.getBlock()).timestamp)
  const biddingEnds = BigInt(now + options.minutes * 60)
  await s.write(s.accounts.ngo, 'createJob', [packageId, 1, hashJson(terms), STAKE, biddingEnds, biddingEnds + 86_400n], BUDGET)
  const jobId = await s.read<Hex>('jobOfLeg', [packageId, 1])
  if (options.rivalBid) await s.write(s.accounts.rival, 'placeBid', [jobId, RIVAL_BID], STAKE)

  // The off-chain part of the NGO, in the database of the API.
  const db = await connect(env('DATABASE_URL'))
  await db.insert(packages).values({ packageId, beneficiary: options.beneficiary })
  await db.insert(packageItems).values(items.map((item, position) => ({ packageId, position, ...item })))
  await db.insert(jobs).values({ jobId, packageId, leg: 1, terms })
  await db.$client.end()

  console.log(`Package ${packageId}: 5 food boxes and 2 hygiene kits, in the custody of ${options.warehouse}.`)
  console.log(`Auction ${jobId}: budget 0.003 ETH, stake 0.001 ETH${options.rivalBid ? ', rival bid 0.0028 ETH' : ''}.`)
  console.log(`Bidding ends ${new Date(Number(biddingEnds) * 1000).toISOString()}. The API closes the auction within a minute after that.`)
  return { packageId, jobId, items, biddingEnds }
}

if (import.meta.main) {
  const s = sepoliaSetup()
  const { values } = parseArgs({
    options: {
      carrier: { type: 'string' },
      warehouse: { type: 'string' },
      beneficiary: { type: 'string' },
      minutes: { type: 'string' },
      'no-rival': { type: 'boolean' },
    },
  })
  const ngo = lower(s.accounts.ngo.address)
  await seedDemo(s, {
    carrier: lower(values.carrier ?? s.accounts.carrier.address),
    warehouse: lower(values.warehouse ?? ngo),
    beneficiary: lower(values.beneficiary ?? DEMO_BENEFICIARY),
    minutes: Number(values.minutes ?? 4),
    rivalBid: !values['no-rival'],
  })
}
