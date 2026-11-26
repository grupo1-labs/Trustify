import {
  JobSummary,
  ListJobsResponse,
  ManifestResponse,
  Outcome,
  TERMS_SCHEMA,
  ZERO_HASH,
  contentsRoot,
  deviceCertificateTypes,
  devicePublicKey,
  hashJson,
  initialHead,
  poaDomain,
  transferRecordDigest,
  type DeviceCertificate,
  type DeviceContext,
  type JobTerms,
  type PackageStateNames,
} from '@poa/protocol'
import type { Address, Hex, LocalAccount } from 'viem'
import type { Timeline } from '../api-client.ts'
import type { BidEvent } from '../auction-outcome.ts'
import { label, testAccount, testDeviceSecret } from '../test-keys.ts'

// SIMULATED world of the mock mode, seeded from packages/protocol/fixtures.
// Changes to the fixtures, all documented here:
// - Times move relative to the sign-in time, so countdowns and deadlines make sense.
// - Leg 2 of the fixture package is AWARDED (the fixture shows it OPEN), so the handover can run.
// - Package 2 and its two auctions are added so that a bid, an outbid refund and an award can run.
// - An account that is not a fixture party replaces the fixture party of the chosen persona.

export type Persona = 'carrier' | 'distributor'

export type Party = {
  name: string
  address: Address
  orgId: Hex
  /** Simulated parties sign with public test keys. Null for the person using the app. */
  account: LocalAccount | null
  deviceSecret: Uint8Array | null
  certificate: DeviceCertificate | null
  context: DeviceContext | null
}

export type ContentState = { itemId: Hex; description: string; salt: Hex; quantity: number }

export type MockPackage = {
  packageId: Hex
  name: string
  state: (typeof PackageStateNames)[number]
  custodian: Address
  seq: number
  head: Hex
  contents: ContentState[]
  activeJobId: Hex
  beneficiary: Address
  links: Timeline['links']
}

export type MockJob = JobSummary & { incidentDeclared: boolean }

export type World = {
  chainId: number
  contract: Address
  parties: Map<Address, Party>
  packages: Map<Hex, MockPackage>
  jobs: Map<Hex, MockJob>
  claimable: Map<Address, bigint>
  /** BidPlaced events, in chain order. */
  bids: BidEvent[]
  /** The NGO of every job: its warehouse account registers the packages and creates the jobs. */
  ngo: Address
}

const lower = (address: string) => address.toLowerCase() as Address

export const rootOf = (contents: readonly ContentState[]) =>
  contentsRoot(contents.map((c) => ({ itemId: c.itemId, quantity: c.quantity, description: c.description, salt: c.salt })))

const context = (model: string, osVersion: string): DeviceContext => ({ platform: 'android', osVersion, appVersion: '0.1.0', model, connectivity: 'CELLULAR' })

async function simulatedParty(name: string, keyName: string, orgId: Hex, domain: ReturnType<typeof poaDomain>, nowMs: number, model: string): Promise<Party> {
  const account = testAccount(keyName)
  const deviceSecret = testDeviceSecret(keyName)
  const message = {
    participant: lower(account.address),
    devicePublicKey: devicePublicKey(deviceSecret),
    platform: 'android',
    attestationHash: ZERO_HASH,
    issuedAt: BigInt(Math.floor(nowMs / 1000) - 86_400),
  }
  const signature = await account.signTypedData({ domain, types: deviceCertificateTypes, primaryType: 'DeviceCertificate', message })
  return {
    name,
    address: lower(account.address),
    orgId,
    account,
    deviceSecret,
    certificate: { ...message, issuedAt: Number(message.issuedAt), signature: signature.toLowerCase() as Hex },
    context: context(model, '14'),
  }
}

export type Fixtures = { jobs: unknown; manifestResponse: unknown }

/** Accounts of the fixture parties: the public test keys of Carrier Y and Distributor B. */
export const fixtureAccounts = (fixtures: Fixtures): Address[] => ManifestResponse.parse(fixtures.manifestResponse).manifest.participants.map((p) => p.address)

/** Seeds the world. `replace` puts an account that is not a test key in the place of a persona. */
export async function seedWorld(fixtures: Fixtures, replace: { address: Address; persona: Persona } | null, nowMs: number): Promise<World> {
  const fixture = ManifestResponse.parse(fixtures.manifestResponse)
  const fixtureJobs = ListJobsResponse.parse(fixtures.jobs).jobs
  const { manifest } = fixture
  const chainId = manifest.chainId
  const contract = manifest.contract
  const domain = poaDomain(chainId, contract)
  const nowSec = Math.floor(nowMs / 1000)

  const fixtureParty = (role: 'SENDER' | 'RECEIVER', name: string, keyName: string): Party => {
    const p = manifest.participants.find((x) => x.role === role)
    if (p === undefined) throw new Error(`fixture has no ${role}`)
    return {
      name,
      address: p.address,
      orgId: p.orgId,
      account: testAccount(keyName),
      deviceSecret: testDeviceSecret(keyName),
      certificate: p.certificate,
      context: p.context,
    }
  }
  const carrierFixture = fixtureParty('SENDER', 'Carrier Y', 'sender')
  const distributorFixture = fixtureParty('RECEIVER', 'Distributor B', 'receiver')
  const self = (from: Party, address: Address): Party => ({ ...from, address, account: null, deviceSecret: null, certificate: null, context: null })
  const carrier = replace?.persona === 'carrier' ? self(carrierFixture, replace.address) : carrierFixture
  const distributor = replace?.persona === 'distributor' ? self(distributorFixture, replace.address) : distributorFixture
  const warehouse = await simulatedParty('NGO warehouse A', 'warehouse', label('org/ngo'), domain, nowMs, 'Pixel 8')
  const beneficiary = await simulatedParty('Beneficiary', 'beneficiary', ZERO_HASH, domain, nowMs, 'Moto G')
  const carrierX = await simulatedParty('Carrier X', 'carrier-x', label('org/carrier-x'), domain, nowMs, 'Galaxy S23')
  const parties = new Map([carrier, distributor, warehouse, beneficiary, carrierX].map((p) => [p.address, p]))

  // Package 1: the fixture package, handed from the warehouse to Carrier Y on leg 1.
  const [leg1Fixture, leg2Fixture] = fixtureJobs
  const contents1: ContentState[] = manifest.contents.map((c) => ({ itemId: c.itemId, description: c.description, salt: c.salt, quantity: c.declaredQuantity }))
  const root1 = rootOf(contents1)
  const packageId1 = manifest.package.packageId
  const record1 = {
    packageId: packageId1,
    seq: 1n,
    prevHead: initialHead(packageId1, root1, warehouse.address),
    from: warehouse.address,
    to: carrier.address,
    jobId: leg1Fixture.jobId,
    outcome: Outcome.ACCEPTED,
    contentsRoot: root1,
    manifestHash: label('mock/package-1/manifest-1'),
    evidenceRoot: label('mock/package-1/evidence-1'),
    challenge: label('mock/package-1/challenge-1'),
    deadline: BigInt(nowSec - 82_800),
  }
  const head1 = transferRecordDigest(domain, record1)
  const package1: MockPackage = {
    packageId: packageId1,
    name: 'Food and hygiene · route A → B → beneficiary',
    state: 'IN_CUSTODY',
    custodian: carrier.address,
    seq: 1,
    head: head1,
    contents: contents1,
    activeJobId: leg1Fixture.jobId,
    beneficiary: beneficiary.address,
    links: [
      {
        seq: 1,
        outcome: 'ACCEPTED',
        from: warehouse.address,
        to: carrier.address,
        jobId: leg1Fixture.jobId,
        head: head1,
        contentsRoot: root1,
        manifestHash: record1.manifestHash,
        evidenceRoot: record1.evidenceRoot,
        proximityLevel: 'PL3',
        exception: null,
        txHash: label('mock/package-1/tx-1'),
        blockTimeSec: nowSec - 86_000,
      },
    ],
  }

  // Package 2: still in the warehouse; its first leg is open for bids.
  const packageId2 = label('poa-test/package-2')
  const contents2: ContentState[] = [
    { itemId: label('item/water-container'), description: 'Water container, 20 l', salt: label('salt/water-container'), quantity: 10 },
    { itemId: label('item/blanket'), description: 'Blanket', salt: label('salt/blanket'), quantity: 4 },
  ]
  const root2 = rootOf(contents2)
  const package2: MockPackage = {
    packageId: packageId2,
    name: 'Water and blankets · route A → C → beneficiary',
    state: 'IN_CUSTODY',
    custodian: warehouse.address,
    seq: 0,
    head: initialHead(packageId2, root2, warehouse.address),
    contents: contents2,
    activeJobId: ZERO_HASH,
    beneficiary: beneficiary.address,
    links: [],
  }

  const terms = (kind: JobTerms['kind'], origin: string, destination: string): JobTerms => ({
    schema: TERMS_SCHEMA,
    kind,
    origin,
    destination,
    instructions: 'Keep the goods dry. Photograph the label at each handover.',
  })
  const job = (fields: Omit<JobSummary, 'termsHash' | 'kind' | 'frozenWei'>): MockJob => ({
    ...JobSummary.parse({ ...fields, kind: 'CUSTODY', termsHash: hashJson(fields.terms), frozenWei: '0' }),
    incidentDeclared: false,
  })

  const jobs: MockJob[] = [
    {
      ...leg1Fixture,
      taker: carrier.address,
      takerOrgId: carrier.orgId,
      biddingEndsSec: nowSec - 7_200,
      deadlineSec: nowSec + 86_400,
      incidentDeclared: false,
    },
    {
      ...leg2Fixture,
      state: 'AWARDED',
      taker: distributor.address,
      takerOrgId: distributor.orgId,
      biddingEndsSec: nowSec - 600,
      deadlineSec: nowSec + 172_800,
      incidentDeclared: false,
    },
    job({
      jobId: label('job/package-2/leg-1'),
      packageId: packageId2,
      state: 'OPEN',
      leg: 1,
      terms: terms('TRANSPORT', 'NGO warehouse A', 'Shelter C'),
      budgetWei: '3000000000000000',
      requiredStakeWei: '1000000000000000',
      rewardWei: '2500000000000000',
      taker: carrierX.address,
      takerOrgId: carrierX.orgId,
      biddingEndsSec: nowSec + 300,
      deadlineSec: nowSec + 172_800,
    }),
    job({
      jobId: label('job/package-2/leg-2'),
      packageId: packageId2,
      state: 'OPEN',
      leg: 2,
      terms: terms('LAST_MILE', 'Shelter C', 'Beneficiary (with phone)'),
      budgetWei: '2000000000000000',
      requiredStakeWei: '500000000000000',
      rewardWei: null,
      taker: null,
      takerOrgId: null,
      biddingEndsSec: nowSec + 5_400,
      deadlineSec: nowSec + 259_200,
    }),
  ]

  return {
    chainId,
    contract,
    parties,
    packages: new Map([package1, package2].map((p) => [p.packageId, p])),
    jobs: new Map(jobs.map((j) => [j.jobId, j])),
    claimable: new Map(),
    // The best bid of Carrier X on package 2, leg 1, placed before the sign-in.
    ngo: warehouse.address,
    bids: [{ jobId: label('job/package-2/leg-1'), bidder: carrierX.address, amountWei: '2500000000000000', txHash: label('tx/package-2/leg-1/carrier-x') }],
  }
}
