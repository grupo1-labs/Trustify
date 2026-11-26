// Sepolia seed of the NGO dashboard: two packages of NonGovOrg, run through the real API and relayer. Both go
// to the demo beneficiary wallet (DEMO_BENEFICIARY, the wallet of the demo phone).
//
//   A: two legs, carriers X then Z. Pickup, handover X → Z, delivery to the beneficiary. All clean. Placeholder photos.
//   B: two boxes of eggs, carriers X (carrier A) then Z (carrier B). Pickup clean. At X → Z one box is broken:
//      Z accepts 1 of 2 (damage), X acknowledges, and leg 1 freezes. Z carries the rest; not delivered yet.
//      Real photos from seed-photos/.
//
//   docker compose up -d --wait; pnpm --filter @poa/api start      (the API on Sepolia, code/.env)
//   DEMO_BENEFICIARY_PRIVATE_KEY=0x… node --env-file=../../.env scripts/seed-sepolia.ts
//
// The key of the demo beneficiary signs the delivery of A. Pass it in the environment only: never in a file.
//
// Idempotent: the run reads the chain and skips every finished step. New keys go to code/.env.seed (ignored
// by git, never printed). Progress goes to .scratch/seed-sepolia.json. The public labels go to
// apps/dashboard/src/data/labels.json. SIMULATED: organisation names, destinations, photos and device models.
// Testnet only. The NGO account pays budgets, gas and the funding of the new accounts.
import { JobState, OrgKind, PackageState, TERMS_SCHEMA, ZERO_ADDRESS, ZERO_HASH, contentsRoot, hashJson, randomBytes32, type JobTerms } from '@poa/protocol'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { formatEther, keccak256, parseEther, stringToBytes, type Address, type Hex, type PrivateKeyAccount } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { connect } from '../../api/src/db/index.ts'
import { jobs, packageItems, packages } from '../../api/src/db/schema.ts'
import { headless, sleep, type Phone, type Place } from '../../mobile/scripts/headless-phone.ts'
import { DEMO_BENEFICIARY, sepoliaSetup } from '../../mobile/scripts/sepolia-demo.ts'
import { PLACES as NAMED_PLACES, placeText } from '../../dashboard/src/lib/places.ts'
import { placeholderPng } from './placeholder-png.ts'

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url))
const SEED_ENV = path('../../../.env.seed')
const STATE = path('../../../../.scratch/seed-sepolia.json')
const LABELS = path('../../dashboard/src/data/labels.json')

// Leg terms name public places with their address (apps/dashboard/src/lib/places.ts). Seeds before 2026-09-25
// 10:00 used short names; their terms are fixed by termsHash on-chain.
const place = (id: string) => placeText(NAMED_PLACES.find((p) => p.id === id)!)

const BUDGET = parseEther('0.003')
const STAKE = parseEther('0.001')
const SHORT_WINDOW_SEC = 4 * 60
const PHOTOS = path('./seed-photos/')
const photo = (file: string) => ({ bytes: new Uint8Array(readFileSync(`${PHOTOS}${file}`)), mime: 'image/jpeg' })

const s = sepoliaSetup()
const apiUrl = process.env.API_URL ?? `http://localhost:${process.env.API_PORT ?? 3000}`
const { phone, handover } = headless(apiUrl)
const lower = (address: string) => address.toLowerCase() as Address
const eth = (wei: bigint) => `${formatEther(wei)} ETH`
const log = (text: string) => console.log(`${new Date().toISOString().slice(11, 19)} ${text}`)

// ─── Keys of the new accounts (code/.env.seed)

const KEY_NAMES = ['CARRIER_X', 'CARRIER_Z', 'RIVAL', 'BENEFICIARY_A', 'BENEFICIARY_B', 'BENEFICIARY_C'] as const
type KeyName = (typeof KEY_NAMES)[number]

function seedKeys(): Record<KeyName, PrivateKeyAccount> {
  const stored = new Map<string, string>()
  if (existsSync(SEED_ENV)) {
    for (const line of readFileSync(SEED_ENV, 'utf8').split('\n')) {
      const match = /^SEED_([A-Z_]+)_PRIVATE_KEY=(0x[0-9a-f]{64})$/.exec(line.trim())
      if (match) stored.set(match[1]!, match[2]!)
    }
  }
  let added = false
  for (const name of KEY_NAMES) {
    if (stored.has(name)) continue
    stored.set(name, generatePrivateKey())
    added = true
  }
  if (added) {
    const lines = KEY_NAMES.map((name) => `SEED_${name}_PRIVATE_KEY=${stored.get(name)}`)
    writeFileSync(SEED_ENV, `# Sepolia seed accounts (apps/indexer/scripts/seed-sepolia.ts). Testnet only. Never commit.\n${lines.join('\n')}\n`, { mode: 0o600 })
    log('wrote new seed keys to code/.env.seed')
  }
  return Object.fromEntries(KEY_NAMES.map((name) => [name, privateKeyToAccount(stored.get(name) as Hex)])) as Record<KeyName, PrivateKeyAccount>
}

// ─── Progress (.scratch) and public labels (dashboard)

type Item = { itemId: Hex; description: string; salt: Hex; quantity: number }
type PackageSeed = { packageId: Hex; items: Item[]; jobs: Hex[]; registeredAtSec: number }
type State = { packages: Partial<Record<'A' | 'B', PackageSeed>>; transactions: Array<{ step: string; tx: Hex }> }

const state: State = existsSync(STATE) ? JSON.parse(readFileSync(STATE, 'utf8')) : { packages: {}, transactions: [] }
function save() {
  mkdirSync(dirname(STATE), { recursive: true })
  writeFileSync(STATE, `${JSON.stringify(state, null, 2)}\n`)
}
function recordTx(step: string, tx: Hex) {
  state.transactions.push({ step, tx })
  save()
  log(`  ${step}: https://sepolia.etherscan.io/tx/${tx}`)
}

// ─── Scenario

const keys = seedKeys()
const ngo = s.accounts.ngo
const X = keys.CARRIER_X
const Z = keys.CARRIER_Z
const RIVAL = keys.RIVAL

const ORGS: Array<{ account: PrivateKeyAccount; name: string }> = [
  { account: X, name: 'Rápidos Costa del Sol' },
  { account: Z, name: 'Transportes Sur' },
  { account: RIVAL, name: 'Logística Axarquía' },
  // The carriers of the team phones (code/.env). They bid live in the demo; the seed gives them no package.
  { account: s.accounts.carrier, name: 'Mensajería Guadalhorce' },
  { account: s.accounts.rival, name: 'Reparto Rápido' },
]

const PLACES = {
  warehouse: { latE7: 366_936_000, lonE7: -44_735_000 }, // Polígono Guadalhorce, Málaga
  antequera: { latE7: 370_194_000, lonE7: -45_612_000 },
  shelter: { latE7: 367_213_000, lonE7: -44_214_000 }, // Málaga centre
  campillos: { latE7: 370_480_000, lonE7: -48_617_000 },
} satisfies Record<string, Place>

type Scenario = {
  key: 'A' | 'B'
  name: string
  destination: string
  beneficiary: Address
  items: Array<{ description: string; quantity: number }>
  legs: Array<{ origin: string; destination: string; kind: JobTerms['kind'] }>
  windowSec: number
  bids: Array<{ leg: 1 | 2; account: PrivateKeyAccount; amount: bigint }>
}

const SCENARIOS: Scenario[] = [
  {
    key: 'A',
    name: 'PKG-A',
    destination: 'Málaga, demo beneficiary',
    beneficiary: DEMO_BENEFICIARY,
    items: [
      { description: 'Food box, 12 kg', quantity: 5 },
      { description: 'Hygiene kit', quantity: 2 },
    ],
    legs: [
      { origin: place('warehouse'), destination: place('antequera-hub'), kind: 'TRANSPORT' },
      { origin: place('antequera-hub'), destination: place('malaga-merced'), kind: 'LAST_MILE' },
    ],
    windowSec: SHORT_WINDOW_SEC,
    bids: [
      { leg: 1, account: RIVAL, amount: parseEther('0.0028') },
      { leg: 1, account: X, amount: parseEther('0.0025') },
      { leg: 2, account: Z, amount: parseEther('0.0022') },
    ],
  },
  {
    key: 'B',
    name: 'PKG-B',
    destination: 'Málaga, demo beneficiary',
    beneficiary: DEMO_BENEFICIARY,
    items: [{ description: 'Box of eggs, 30 eggs', quantity: 2 }],
    legs: [
      { origin: place('warehouse'), destination: place('antequera-hub'), kind: 'TRANSPORT' },
      { origin: place('antequera-hub'), destination: place('malaga-merced'), kind: 'LAST_MILE' },
    ],
    windowSec: SHORT_WINDOW_SEC,
    bids: [
      { leg: 1, account: RIVAL, amount: parseEther('0.0028') },
      { leg: 1, account: X, amount: parseEther('0.0025') },
      { leg: 2, account: Z, amount: parseEther('0.0024') },
    ],
  },
]

type JobView = { state: number; taker: Address; reward: bigint; biddingEnds: bigint }
type PackageView = { state: number; seq: bigint; custodian: Address }

async function topUp(to: Address, min: bigint, amount: bigint, name: string) {
  const balance = await s.client.getBalance({ address: to })
  if (balance >= min) return
  await s.send(ngo, to, amount)
  log(`funded ${name} with ${eth(amount)} (had ${eth(balance)})`)
}

async function ensureOrganization(account: PrivateKeyAccount, name: string) {
  const org = await s.read<Hex>('orgOf', [account.address])
  if (org !== ZERO_HASH) return
  const orgId = keccak256(stringToBytes(`org/${name}`))
  const eligibleUntil = BigInt(Math.floor(Date.now() / 1000) + 365 * 86_400)
  recordTx(`register ${name}`, await s.write(ngo, 'registerOrganization', [orgId, account.address, OrgKind.COMPANY, eligibleUntil]))
}

async function register(scenario: Scenario, db: Awaited<ReturnType<typeof connect>>): Promise<PackageSeed> {
  let seed = state.packages[scenario.key]
  if (!seed) {
    seed = {
      packageId: randomBytes32(),
      items: scenario.items.map((item) => ({ itemId: randomBytes32(), salt: randomBytes32(), ...item })),
      jobs: [],
      registeredAtSec: Math.floor(Date.now() / 1000),
    }
    state.packages[scenario.key] = seed
    save()
  }
  const { packageId, items } = seed
  const pkg = await s.read<PackageView>('getPackage', [packageId])
  if (pkg.state === PackageState.NONE) {
    const root = contentsRoot(items)
    recordTx(`${scenario.name} registered`, await s.write(ngo, 'registerPackage', [packageId, root, lower(ngo.address), lower(scenario.beneficiary), ZERO_HASH]))
  }
  // The off-chain part of the NGO, in the database of the API.
  await db.insert(packages).values({ packageId, beneficiary: lower(scenario.beneficiary) }).onConflictDoNothing()
  await db
    .insert(packageItems)
    .values(items.map((item, position) => ({ packageId, position, ...item })))
    .onConflictDoNothing()

  for (const [index, leg] of scenario.legs.entries()) {
    const number = index + 1
    const terms: JobTerms = {
      schema: TERMS_SCHEMA,
      kind: leg.kind,
      origin: leg.origin,
      destination: leg.destination,
      instructions: 'Keep the boxes dry. Photograph the label at each handover.',
    }
    let jobId = await s.read<Hex>('jobOfLeg', [packageId, number])
    if (jobId === ZERO_HASH) {
      const now = Number((await s.client.getBlock()).timestamp)
      const biddingEnds = BigInt(now + scenario.windowSec)
      recordTx(
        `${scenario.name} leg ${number} auction`,
        await s.write(ngo, 'createJob', [packageId, number, hashJson(terms), STAKE, biddingEnds, biddingEnds + 3n * 86_400n], BUDGET),
      )
      jobId = await s.read<Hex>('jobOfLeg', [packageId, number])
    }
    seed.jobs[index] = jobId
    await db.insert(jobs).values({ jobId, packageId, leg: number, terms }).onConflictDoNothing()
  }
  save()
  return seed
}

async function bid(scenario: Scenario, seed: PackageSeed, entry: Scenario['bids'][number]) {
  const jobId = seed.jobs[entry.leg - 1]!
  const job = await s.read<JobView>('getJob', [jobId])
  // Done when the job left OPEN, or when the best bid is this bid or lower.
  if (job.state !== JobState.OPEN || (job.taker !== ZERO_ADDRESS && job.reward <= entry.amount)) return
  const org = ORGS.find((o) => o.account === entry.account)!.name
  recordTx(`${scenario.name} leg ${entry.leg} bid ${eth(entry.amount)} by ${org}`, await s.write(entry.account, 'placeBid', [jobId, entry.amount], STAKE))
}

/** The API closes auctions within a minute after the bidding ends. The seed closes them itself after that. */
async function awarded(jobId: Hex, name: string) {
  for (;;) {
    const job = await s.read<JobView>('getJob', [jobId])
    if (job.state !== JobState.OPEN) return
    const overdueMs = Date.now() - Number(job.biddingEnds) * 1000
    if (overdueMs > 120_000) {
      recordTx(`${name} auction closed by the seed`, await s.write(ngo, 'closeAuction', [jobId]))
      continue
    }
    await sleep(15_000)
  }
}

async function main() {
  log(`Seed on Sepolia. Contract ${s.contract}. API ${apiUrl}.`)
  const health = await fetch(`${apiUrl}/health`).then((r) => r.json() as Promise<{ chainId: number; contract: Address }>)
  const target = { chainId: health.chainId, contract: health.contract }

  const db = await connect(process.env.DATABASE_URL!)
  await topUp(lower(s.accounts.notary.address), parseEther('0.05'), parseEther('0.06'), 'the relayer')
  await topUp(lower(X.address), parseEther('0.006'), parseEther('0.012'), 'carrier X')
  await topUp(lower(Z.address), parseEther('0.005'), parseEther('0.01'), 'carrier Z')
  await topUp(lower(RIVAL.address), parseEther('0.005'), parseEther('0.01'), 'the rival')
  for (const org of ORGS) await ensureOrganization(org.account, org.name)

  const seeds = {} as Record<Scenario['key'], PackageSeed>
  for (const scenario of SCENARIOS) seeds[scenario.key] = await register(scenario, db)
  writeLabels(seeds)
  for (const scenario of SCENARIOS) for (const entry of scenario.bids) await bid(scenario, seeds[scenario.key], entry)
  await db.$client.end()

  // Phones: one per account, with a device model. SIMULATED models and photos.
  const phones = new Map<string, Phone>()
  const phoneOf = async (account: PrivateKeyAccount, name: string, model: string) => {
    const known = phones.get(account.address)
    if (known) return known
    const created = await phone(name, account, target, model)
    phones.set(account.address, created)
    return created
  }
  const hues: Record<string, [number, number, number]> = {
    NonGovOrg: [120, 170, 200],
    'Carrier X': [200, 160, 110],
    'Transportes Sur': [150, 190, 140],
    Beneficiary: [190, 150, 190],
  }
  const photos = (label: string) => (name: string, n: number) => ({
    bytes: placeholderPng(`${label} ${name} #${n}`, hues[name] ?? [160, 160, 160]),
    mime: 'image/png',
  })

  const seq = async (key: 'A' | 'B') => (await s.read<PackageView>('getPackage', [seeds[key].packageId])).seq
  // Carrier A and carrier B of the egg story. Their phones take the photos of seed-photos/.
  const CARRIER_A = 'Carrier X'
  const CARRIER_B = 'Transportes Sur'
  const eggs = {
    pickup: (name: string) => photo(name === CARRIER_A ? 'eggs-carrier-a-pickup.jpg' : 'eggs-warehouse.jpg'),
    broken: (name: string) => photo(name === CARRIER_A ? 'eggs-broken-carrier-a.jpg' : 'eggs-broken-carrier-b.jpg'),
  }

  for (const key of ['A', 'B'] as const) {
    const seed = seeds[key]
    const name = `PKG-${key}`
    await awarded(seed.jobs[0]!, `${name} leg 1`)
    await awarded(seed.jobs[1]!, `${name} leg 2`)
    const warehouse = await phoneOf(ngo, 'NonGovOrg', 'Samsung Galaxy A54')
    const carrierX = await phoneOf(X, CARRIER_A, 'Pixel 7')
    const carrierZ = await phoneOf(Z, CARRIER_B, 'Xiaomi Redmi Note 13')

    if ((await seq(key)) < 1n) {
      const link = await handover(warehouse, carrierX, seed.packageId, seed.jobs[0]!, target, {
        place: PLACES.warehouse,
        photos: key === 'B' ? eggs.pickup : photos(name),
      })
      recordTx(`${name} pickup NonGovOrg → Carrier X (${link.level})`, link.txHash)
    }
    if ((await seq(key)) < 2n) {
      const exception =
        key === 'B'
          ? {
              missing: 1,
              reasonClass: 'DAMAGED' as const,
              description: 'One box of eggs arrived broken. The eggs are not usable.',
              position: 'ACKNOWLEDGED' as const,
              statement: 'The box fell in my van during the trip.',
            }
          : undefined
      const link = await handover(carrierX, carrierZ, seed.packageId, seed.jobs[1]!, target, {
        place: PLACES.antequera,
        photos: key === 'B' ? eggs.broken : photos(name),
        exception,
      })
      recordTx(`${name} handover Carrier X → Transportes Sur${exception ? ' (1 of 2, acknowledged)' : ''}`, link.txHash)
    }
    if (key === 'A' && (await seq(key)) < 3n) {
      const key = process.env.DEMO_BENEFICIARY_PRIVATE_KEY as Hex | undefined
      const account = key ? privateKeyToAccount(key) : null
      if (account === null || lower(account.address) !== DEMO_BENEFICIARY) {
        throw new Error(`Set DEMO_BENEFICIARY_PRIVATE_KEY to the key of ${DEMO_BENEFICIARY} (environment only) for the delivery of PKG-A.`)
      }
      const beneficiary = await phoneOf(account, 'Beneficiary', 'Samsung Galaxy A15')
      const link = await handover(carrierZ, beneficiary, seed.packageId, ZERO_HASH, target, { place: PLACES.shelter, photos: photos(name) })
      recordTx(`${name} delivered to the beneficiary`, link.txHash)
    }
  }
  log('Seed complete.')
  for (const key of ['A', 'B'] as const) log(`  PKG-${key} ${seeds[key].packageId}`)
  process.exit(0)
}

/** Public labels for the dashboard. SIMULATED: no organisation has a name on-chain. */
function writeLabels(seeds: Record<Scenario['key'], PackageSeed>) {
  const labels = {
    note: 'SIMULATED labels for the demo. Organisations have no name on-chain. Written by apps/indexer/scripts/seed-sepolia.ts.',
    accounts: {
      [lower(ngo.address)]: { name: 'NonGovOrg', role: 'NGO' },
      [lower(s.accounts.notary.address)]: { name: 'Notary', role: 'Platform operator' },
      [lower(s.accounts.carrier.address)]: { name: 'Mensajería Guadalhorce', role: 'Carrier (smoke tests)' },
      [lower(s.accounts.rival.address)]: { name: 'Reparto Rápido', role: 'Carrier (smoke tests)' },
      [lower(X.address)]: { name: 'Rápidos Costa del Sol', role: 'Carrier' },
      [lower(Z.address)]: { name: 'Transportes Sur', role: 'Carrier' },
      [lower(RIVAL.address)]: { name: 'Logística Axarquía', role: 'Carrier' },
      [DEMO_BENEFICIARY]: { name: 'Beneficiary · demo phone', role: 'Beneficiary' },
    },
    packages: Object.fromEntries(
      SCENARIOS.map((scenario) => [
        seeds[scenario.key].packageId,
        {
          name: scenario.name,
          destination: scenario.destination,
          legs: scenario.legs.map((leg) => `${leg.origin} → ${leg.destination}`),
          contents: scenario.items.map((item) => `${item.quantity} × ${item.description}`),
        },
      ]),
    ),
  }
  mkdirSync(dirname(LABELS), { recursive: true })
  writeFileSync(LABELS, `${JSON.stringify(labels, null, 2)}\n`)
}

await main()
