import { z } from 'zod'
import { JobKindNames, JobStateNames, OutcomeNames, PackageStateNames } from './generated/contract.ts'
import { Address, Hex32, Uint, UnixMs, UnixSec, Wei } from './manifest.ts'

// HTTP contract between the event indexer (apps/indexer) and the NGO dashboard (apps/dashboard).
// Public read routes: the events are public, so anyone can run an indexer. No sign-in.
// Amounts are wei as decimal strings. Times: Unix seconds for chain times (`Sec`), milliseconds otherwise.

/** One contract event as the indexer stores it. uint256 values are decimal strings; smaller integers are numbers. */
export const StoredEvent = z.strictObject({
  blockNumber: Uint,
  logIndex: Uint,
  txHash: Hex32,
  /** Sender of the transaction: the NGO for registerPackage, the relayer for recordTransfer. */
  txFrom: Address,
  blockTimeSec: UnixSec,
  event: z.string(),
  args: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
})

export const IndexerStatus = z.strictObject({
  chainId: Uint,
  contract: Address,
  startBlock: Uint,
  /** Last block whose events are all stored; null before the first sync. */
  syncedBlock: Uint.nullable(),
  /** Time of the last completed sync, even when it found no new blocks. */
  syncedAt: UnixMs.nullable(),
  confirmations: Uint,
  events: Uint,
})

/** What the dashboard shows as the state of a package. Derived from the contract state and the legs. */
export const PACKAGE_STATUSES = [
  'AT_ORIGIN',
  'AUCTION',
  'AWAITING_PICKUP',
  'IN_TRANSIT',
  'DELIVERED',
  'PENDING_VERIFICATION',
  'VERIFIED',
  'DISPUTED',
  'NOT_DELIVERED',
] as const

/** Things the NGO should look at. Severity orders the "Needs your attention" list. */
export const ALERT_KINDS = [
  'LEG_FROZEN',
  'INCIDENT',
  'REJECTION',
  'LEG_ABANDONED',
  'LEG_OVERDUE',
  'AUCTION_UNCLOSED',
  'AUCTION_EXPIRED',
  'AUCTION_NO_BIDS',
  'AUCTION_ENDING',
  'PAYOUT_DEFERRED',
  'PACKAGE_DISPUTED',
] as const
export const ALERT_SEVERITIES = ['critical', 'warning', 'info'] as const
export const FREEZE_CAUSES = ['EXCEPTION', 'INCIDENT', 'VERIFICATION', 'UNKNOWN'] as const

export const Alert = z.strictObject({
  kind: z.enum(ALERT_KINDS),
  severity: z.enum(ALERT_SEVERITIES),
  packageId: Hex32,
  leg: Uint.nullable(),
  jobId: Hex32.nullable(),
  /** The link that caused it: exception, incident, rejection. */
  seq: Uint.nullable(),
  cause: z.enum(FREEZE_CAUSES).nullable(),
  amountWei: Wei.nullable(),
  account: Address.nullable(),
  /** When it happened, or when the auction ends. */
  atSec: UnixSec.nullable(),
  bids: Uint.nullable(),
  txHash: Hex32.nullable(),
})

export const Bid = z.strictObject({
  bidder: Address,
  orgId: Hex32,
  amountWei: Wei,
  txHash: Hex32,
  blockTimeSec: UnixSec,
})

/** The latest custody job of one leg. Earlier jobs of the same leg (expired, cancelled) stay in the activity. */
export const Leg = z.strictObject({
  leg: Uint,
  jobId: Hex32,
  kind: z.enum(JobKindNames),
  state: z.enum(JobStateNames),
  termsHash: Hex32,
  budgetWei: Wei,
  requiredStakeWei: Wei,
  biddingEndsSec: UnixSec,
  deadlineSec: UnixSec,
  bids: z.array(Bid),
  /** Best bidder while OPEN; winner afterwards. */
  taker: Address.nullable(),
  takerOrg: Hex32.nullable(),
  rewardWei: Wei.nullable(),
  paidWei: Wei,
  frozenWei: Wei,
  returnedWei: Wei,
  incidentDeclared: z.boolean(),
  createdTx: Hex32,
  createdAtSec: UnixSec,
})

export const LINK_KINDS = ['PICKUP', 'HANDOVER', 'DELIVERY', 'REJECTION', 'INCIDENT'] as const

/** One TransferRecorded event: a link of the custody chain. */
export const Link = z.strictObject({
  seq: Uint,
  kind: z.enum(LINK_KINDS),
  outcome: z.enum(OutcomeNames),
  from: Address,
  to: Address,
  jobId: Hex32,
  prevHead: Hex32,
  head: Hex32,
  contentsRoot: Hex32,
  manifestHash: Hex32,
  evidenceRoot: Hex32,
  challenge: Hex32,
  txHash: Hex32,
  blockNumber: Uint,
  logIndex: Uint,
  blockTimeSec: UnixSec,
})

export const ROUTE_ROLES = ['ORIGIN', 'CARRIER', 'BENEFICIARY'] as const

/** A custodian of the route. A carrier node carries its leg. */
export const RouteNode = z.strictObject({
  role: z.enum(ROUTE_ROLES),
  /** Null while nobody won the leg, or for a beneficiary without a phone. */
  address: Address.nullable(),
  leg: Uint.nullable(),
  reached: z.boolean(),
  current: z.boolean(),
})

/** The handover between node i and node i + 1. Null seq: it has not happened yet. */
export const RouteEdge = z.strictObject({
  kind: z.enum(['PICKUP', 'HANDOVER', 'DELIVERY']),
  seq: Uint.nullable(),
  outcome: z.enum(OutcomeNames).nullable(),
  txHash: Hex32.nullable(),
})

export const PackageSummary = z.strictObject({
  packageId: Hex32,
  /** Sender of registerPackage. */
  ngo: Address,
  registeredAtSec: UnixSec,
  registeredTx: Hex32,
  initialCustodian: Address,
  beneficiary: Address.nullable(),
  state: z.enum(PackageStateNames),
  status: z.enum(PACKAGE_STATUSES),
  custodian: Address,
  seq: Uint,
  legsTotal: Uint,
  legsDone: Uint,
  budgetWei: Wei,
  paidWei: Wei,
  frozenWei: Wei,
  returnedWei: Wei,
  alerts: z.array(Alert),
  lastActivitySec: UnixSec,
})

export const PackageDetail = z.strictObject({
  summary: PackageSummary,
  /** head_0 of the PackageRegistered event: prevHead of link 1. */
  headZero: Hex32,
  contentsRootZero: Hex32,
  route: z.strictObject({ nodes: z.array(RouteNode), edges: z.array(RouteEdge) }),
  legs: z.array(Leg),
  links: z.array(Link),
  /** Every event of the package, in chain order. */
  activity: z.array(StoredEvent),
})

export const ListPackagesQuery = z.strictObject({
  ngo: z.string().optional(),
  state: z.enum(PACKAGE_STATUSES).optional(),
  /** Registration time window, Unix seconds. */
  from: z.string().optional(),
  to: z.string().optional(),
  /** Package ids to leave out, comma-separated: for example the ones that the NGO withdrew (API). */
  exclude: z.string().optional(),
})

export const ListPackagesResponse = z.strictObject({ packages: z.array(PackageSummary) })

export const Overview = z.strictObject({
  totals: z.strictObject({
    packages: Uint,
    inTransit: Uint,
    delivered: Uint,
    atOrigin: Uint,
    budgetWei: Wei,
    paidWei: Wei,
    frozenWei: Wei,
    returnedWei: Wei,
  }),
  attention: z.array(Alert),
})

export const indexerRoutes = {
  status: { method: 'GET', path: '/status', response: IndexerStatus },
  listPackages: { method: 'GET', path: '/packages', query: ListPackagesQuery, response: ListPackagesResponse },
  getPackage: { method: 'GET', path: '/packages/:packageId', response: PackageDetail },
  overview: { method: 'GET', path: '/overview', query: ListPackagesQuery, response: Overview },
} as const

export type StoredEvent = z.infer<typeof StoredEvent>
export type IndexerStatus = z.infer<typeof IndexerStatus>
export type Alert = z.infer<typeof Alert>
export type Bid = z.infer<typeof Bid>
export type Leg = z.infer<typeof Leg>
export type Link = z.infer<typeof Link>
export type RouteNode = z.infer<typeof RouteNode>
export type RouteEdge = z.infer<typeof RouteEdge>
export type PackageSummary = z.infer<typeof PackageSummary>
export type PackageDetail = z.infer<typeof PackageDetail>
export type Overview = z.infer<typeof Overview>
export type PackageStatus = (typeof PACKAGE_STATUSES)[number]
