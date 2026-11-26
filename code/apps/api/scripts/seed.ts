// Seed: the NGO side of the demo. It writes the contract and the API database consistently:
// organizations with eligibility, members, one package with its salted contents, one auction per leg.
import { OrgKind, TERMS_SCHEMA, ZERO_HASH, contentsRoot, hashJson, proofOfAidAbi, randomBytes32, type JobTerms } from '@poa/protocol'
import { createWalletClient, http, keccak256, stringToBytes, type Account, type Address, type Hex, type PublicClient } from 'viem'
import type { Db } from '../src/db/index.ts'
import { jobs, packageItems, packages } from '../src/db/schema.ts'

/** An account that sends contract transactions: simulate, send, wait for the receipt. */
export type Signer = { address: Address; write: (request: { address: Address; abi: typeof proofOfAidAbi; functionName: string; args: readonly unknown[]; value?: bigint }) => Promise<void> }

export function signer(client: PublicClient, account: Account, rpcUrl: string): Signer {
  const wallet = createWalletClient({ account, chain: client.chain, transport: http(rpcUrl) })
  return {
    address: account.address.toLowerCase() as Address,
    async write(request) {
      const { request: prepared } = await client.simulateContract({ account, ...request } as never)
      const hash = await wallet.writeContract(prepared as never)
      const receipt = await client.waitForTransactionReceipt({ hash })
      if (receipt.status !== 'success') throw new Error(`${request.functionName} reverted`)
    },
  }
}

const keccak256OfText = (text: string): Hex => keccak256(stringToBytes(text))

export const BUDGET = 3_000_000_000_000_000n // 0.003 ETH per leg
export const STAKE = 1_000_000_000_000_000n // 0.001 ETH per bid
export const BIDDING_SECONDS = 60

export const ORGS = {
  ngo: keccak256OfText('org/ngo'),
  carrierX: keccak256OfText('org/carrier-x'),
  carrierZ: keccak256OfText('org/carrier-z'),
  // An individual: in the design, the orgId derives from a private uniqueness nullifier (simulated here).
  distributorD: keccak256OfText('nullifier/distributor-d'),
}

const terms = (kind: JobTerms['kind'], origin: string, destination: string): JobTerms => ({
  schema: TERMS_SCHEMA,
  kind,
  origin,
  destination,
  instructions: 'Keep the boxes dry. Photograph the label at each handover.',
})

export type SeedParties = {
  attester: Signer
  ngo: Signer
  carrierX: Signer
  carrierZ: Signer
  distributorD: Signer
  warehouse: Address
  driver: Address
  beneficiary: Address
}

export async function seed(db: Db, client: PublicClient, contract: Address, parties: SeedParties, nowSec: number) {
  const write = (from: Signer, functionName: string, args: readonly unknown[], value?: bigint) =>
    from.write({ address: contract, abi: proofOfAidAbi, functionName, args, value })
  const eligibleUntil = BigInt(nowSec + 365 * 86_400)

  // Identity attester: companies, one verified individual, and the NGO itself. Eligibility covers identity and insurance.
  await write(parties.attester, 'registerOrganization', [ORGS.ngo, parties.ngo.address, OrgKind.NGO, eligibleUntil])
  await write(parties.attester, 'registerOrganization', [ORGS.carrierX, parties.carrierX.address, OrgKind.COMPANY, eligibleUntil])
  await write(parties.attester, 'registerOrganization', [ORGS.carrierZ, parties.carrierZ.address, OrgKind.COMPANY, eligibleUntil])
  await write(parties.attester, 'registerOrganization', [ORGS.distributorD, parties.distributorD.address, OrgKind.INDIVIDUAL, eligibleUntil])
  // Members act for their organization: the warehouse operator for the NGO, the driver for carrier X.
  await write(parties.ngo, 'setMember', [parties.warehouse, true])
  await write(parties.carrierX, 'setMember', [parties.driver, true])

  const packageId = randomBytes32()
  const items = [
    { itemId: randomBytes32(), description: 'Food box, 12 kg', salt: randomBytes32(), quantity: 5 },
    { itemId: randomBytes32(), description: 'Hygiene kit', salt: randomBytes32(), quantity: 2 },
  ]
  await write(parties.ngo, 'registerPackage', [packageId, contentsRoot(items), parties.warehouse, parties.beneficiary, ZERO_HASH])

  const legs = [
    terms('TRANSPORT', 'NGO warehouse A', 'Distribution point B'),
    terms('LAST_MILE', 'Distribution point B', 'Beneficiary (with phone)'),
  ]
  const biddingEnds = BigInt(nowSec + BIDDING_SECONDS)
  const jobIds: Hex[] = []
  for (const [index, legTerms] of legs.entries()) {
    const leg = index + 1
    await write(parties.ngo, 'createJob', [packageId, leg, hashJson(legTerms), STAKE, biddingEnds, biddingEnds + 86_400n], BUDGET)
    jobIds.push(await client.readContract({ address: contract, abi: proofOfAidAbi, functionName: 'jobOfLeg', args: [packageId, leg] }))
  }

  // The off-chain part of the NGO: contents with salts, terms, beneficiary account.
  await db.insert(packages).values({ packageId, beneficiary: parties.beneficiary })
  await db.insert(packageItems).values(items.map((item, position) => ({ packageId, position, ...item })))
  await db.insert(jobs).values(legs.map((legTerms, index) => ({ jobId: jobIds[index]!, packageId, leg: index + 1, terms: legTerms })))
  return { packageId, jobIds, items, root: contentsRoot(items) }
}
