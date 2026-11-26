import {
  JobKind,
  JobKindNames,
  JobStateNames,
  Outcome,
  OutcomeNames,
  PackageStateNames,
  ZERO_ADDRESS,
  ZERO_HASH,
  type Alert,
  type Bid,
  type Leg,
  type Link,
  type Overview,
  type PackageDetail,
  type PackageStatus,
  type PackageSummary,
  type RouteEdge,
  type RouteNode,
  type StoredEvent,
} from './index.ts'
import type { Address, Hex } from 'viem'

// Pure derivation of packages, legs, bids, payments and freezes from the stored events.
// The contract is the source of truth; these functions replay its state changes from its events.
// The indexer serves them; the dashboard applies the events of its own receipts before the index has them.

type JobStateName = (typeof JobStateNames)[number]
type PackageStateName = (typeof PackageStateNames)[number]
type Cause = NonNullable<Alert['cause']>

type JobModel = {
  jobId: Hex
  packageId: Hex
  kind: number
  leg: number
  termsHash: Hex
  budget: bigint
  stake: bigint
  biddingEndsSec: number
  deadlineSec: number
  state: JobStateName
  bids: Bid[]
  taker: Address | null
  takerOrg: Hex | null
  reward: bigint | null
  paid: bigint
  frozen: bigint
  returned: bigint
  incident: boolean
  createdTx: Hex
  createdAtSec: number
  freeze: { seq: number | null; cause: Cause; atSec: number; txHash: Hex } | null
}

type PackageModel = {
  packageId: Hex
  ngo: Address
  registeredAtSec: number
  registeredTx: Hex
  initialCustodian: Address
  beneficiary: Address | null
  contentsRootZero: Hex
  headZero: Hex
  head: Hex
  state: PackageStateName
  custodian: Address
  seq: number
  activeJobId: Hex | null
  links: Link[]
  jobs: JobModel[]
  events: StoredEvent[]
  deferred: Array<{ account: Address; amount: bigint; atSec: number; txHash: Hex; blockNumber: number }>
}

export type Index = {
  packages: Map<Hex, PackageModel>
  withdrawals: Array<{ account: Address; blockNumber: number }>
}

const str = (event: StoredEvent, key: string) => String(event.args[key])
const num = (event: StoredEvent, key: string) => Number(event.args[key])
const wei = (event: StoredEvent, key: string) => BigInt(String(event.args[key]))
const hex = (event: StoredEvent, key: string) => str(event, key) as Hex
const addr = (event: StoredEvent, key: string) => str(event, key) as Address
const orNull = (address: Address) => (address === ZERO_ADDRESS ? null : address)
const byChainOrder = (a: StoredEvent, b: StoredEvent) => a.blockNumber - b.blockNumber || a.logIndex - b.logIndex

/** Replays the events in chain order. */
export function buildIndex(events: readonly StoredEvent[]): Index {
  const packages = new Map<Hex, PackageModel>()
  const jobs = new Map<Hex, JobModel>()
  const packageOfTx = new Map<Hex, Hex>()
  const withdrawals: Index['withdrawals'] = []

  for (const event of [...events].sort(byChainOrder)) {
    const pkg = packageOf(event)
    if (pkg) {
      pkg.events.push(event)
      packageOfTx.set(event.txHash, pkg.packageId)
    }
    apply(event, pkg)
  }
  return { packages, withdrawals }

  function packageOf(event: StoredEvent): PackageModel | undefined {
    if ('packageId' in event.args && event.event !== 'PackageRegistered') return packages.get(hex(event, 'packageId'))
    if ('jobId' in event.args) {
      const job = jobs.get(hex(event, 'jobId'))
      return job ? packages.get(job.packageId) : undefined
    }
    if (event.event === 'PayoutDeferred') {
      const id = packageOfTx.get(event.txHash)
      return id ? packages.get(id) : undefined
    }
    return undefined
  }

  function apply(event: StoredEvent, pkg: PackageModel | undefined) {
    const job = 'jobId' in event.args ? jobs.get(hex(event, 'jobId')) : undefined
    switch (event.event) {
      case 'PackageRegistered': {
        const packageId = hex(event, 'packageId')
        const created: PackageModel = {
          packageId,
          ngo: event.txFrom,
          registeredAtSec: event.blockTimeSec,
          registeredTx: event.txHash,
          initialCustodian: addr(event, 'initialCustodian'),
          beneficiary: orNull(addr(event, 'beneficiary')),
          contentsRootZero: hex(event, 'contentsRoot'),
          headZero: hex(event, 'head'),
          head: hex(event, 'head'),
          state: 'IN_CUSTODY',
          custodian: addr(event, 'initialCustodian'),
          seq: 0,
          activeJobId: null,
          links: [],
          jobs: [],
          events: [event],
          deferred: [],
        }
        packages.set(packageId, created)
        packageOfTx.set(event.txHash, packageId)
        return
      }
      case 'BeneficiaryChanged': {
        // The NGO named another beneficiary wallet before the delivery.
        if (pkg) pkg.beneficiary = orNull(addr(event, 'beneficiary'))
        return
      }
      case 'JobCreated': {
        if (!pkg) return
        const created: JobModel = {
          jobId: hex(event, 'jobId'),
          packageId: pkg.packageId,
          kind: num(event, 'kind'),
          leg: num(event, 'leg'),
          termsHash: hex(event, 'termsHash'),
          budget: wei(event, 'budget'),
          stake: wei(event, 'requiredStake'),
          biddingEndsSec: num(event, 'biddingEnds'),
          deadlineSec: num(event, 'deadline'),
          state: 'OPEN',
          bids: [],
          taker: null,
          takerOrg: null,
          reward: null,
          paid: 0n,
          frozen: 0n,
          returned: 0n,
          incident: false,
          createdTx: event.txHash,
          createdAtSec: event.blockTimeSec,
          freeze: null,
        }
        jobs.set(created.jobId, created)
        pkg.jobs.push(created)
        return
      }
      case 'BidPlaced':
        if (!job) return
        job.bids.push({
          bidder: addr(event, 'bidder'),
          orgId: hex(event, 'orgId'),
          amountWei: str(event, 'amount'),
          txHash: event.txHash,
          blockTimeSec: event.blockTimeSec,
        })
        job.taker = addr(event, 'bidder')
        job.takerOrg = hex(event, 'orgId')
        job.reward = wei(event, 'amount')
        return
      case 'AuctionClosed':
        if (!job) return
        job.returned += wei(event, 'refundedToNgo')
        if (addr(event, 'winner') === ZERO_ADDRESS) {
          job.state = 'EXPIRED'
          job.taker = null
          job.reward = null
        } else {
          job.state = 'AWARDED'
          job.taker = addr(event, 'winner')
          job.reward = wei(event, 'winningBid')
        }
        return
      case 'JobCancelled':
        if (!job) return
        job.state = 'CANCELLED'
        job.returned += wei(event, 'refundedToNgo')
        return
      case 'JobAbandoned':
        if (!job) return
        job.state = 'ABANDONED'
        job.frozen = wei(event, 'frozenStake')
        job.returned += job.reward ?? 0n
        job.freeze = { seq: null, cause: 'UNKNOWN', atSec: event.blockTimeSec, txHash: event.txHash }
        return
      case 'VerifierAssigned':
        if (!job) return
        job.state = 'AWARDED'
        job.taker = addr(event, 'verifier')
        job.reward = job.budget
        return
      case 'AssignmentAccepted':
        if (job) job.state = 'IN_PROGRESS'
        return
      case 'TransferRecorded': {
        if (!pkg) return
        const outcome = num(event, 'outcome')
        const jobId = hex(event, 'jobId')
        const to = addr(event, 'to')
        const moves = outcome === Outcome.ACCEPTED || outcome === Outcome.ACCEPTED_WITH_EXCEPTION
        const kind: Link['kind'] =
          outcome === Outcome.REJECTED
            ? 'REJECTION'
            : outcome === Outcome.INCIDENT_REPORTED
              ? 'INCIDENT'
              : jobId === ZERO_HASH
                ? 'DELIVERY'
                : pkg.links.some((link) => link.kind === 'PICKUP' || link.kind === 'HANDOVER')
                  ? 'HANDOVER'
                  : 'PICKUP'
        pkg.links.push({
          seq: num(event, 'seq'),
          kind,
          outcome: OutcomeNames[outcome - 1]!,
          from: addr(event, 'from'),
          to,
          jobId,
          prevHead: pkg.head,
          head: hex(event, 'head'),
          contentsRoot: hex(event, 'contentsRoot'),
          manifestHash: hex(event, 'manifestHash'),
          evidenceRoot: hex(event, 'evidenceRoot'),
          challenge: hex(event, 'challenge'),
          txHash: event.txHash,
          blockNumber: event.blockNumber,
          logIndex: event.logIndex,
          blockTimeSec: event.blockTimeSec,
        })
        pkg.head = hex(event, 'head')
        pkg.seq = num(event, 'seq')
        const active = pkg.activeJobId ? jobs.get(pkg.activeJobId) : undefined
        if (outcome === Outcome.INCIDENT_REPORTED && active) active.incident = true
        if (!moves) return
        pkg.custodian = to
        if (jobId !== ZERO_HASH) {
          const next = jobs.get(jobId)
          if (next) next.state = 'IN_PROGRESS'
          pkg.activeJobId = jobId
        } else if (to !== ZERO_ADDRESS) {
          pkg.activeJobId = null
        } else if (active) {
          // Delivery without a phone: the verification result settles the last leg. A freeze in this tx overrides.
          active.state = 'AWAITING_VERIFICATION'
        }
        return
      }
      case 'PackageStateChanged':
        if (pkg) pkg.state = PackageStateNames[num(event, 'state') - 1] ?? pkg.state
        return
      case 'JobSettled':
        if (!job) return
        job.state = 'COMPLETED'
        job.paid = wei(event, 'reward')
        return
      case 'JobDisputed': {
        if (!job || !pkg) return
        const seq = num(event, 'seq')
        const link = pkg.links.find((l) => l.seq === seq && l.txHash === event.txHash)
        const cause: Cause =
          link?.outcome === 'ACCEPTED_WITH_EXCEPTION'
            ? 'EXCEPTION'
            : job.incident
              ? 'INCIDENT'
              : link
                ? 'UNKNOWN'
                : 'VERIFICATION'
        job.state = 'DISPUTED'
        job.frozen = wei(event, 'frozenAmount')
        job.freeze = { seq: link ? seq : null, cause, atSec: event.blockTimeSec, txHash: event.txHash }
        return
      }
      case 'DisputeResolved': {
        if (!job) return
        const toNgo = wei(event, 'toNgo')
        // The NGO spent the reward and got toNgo back. What goes back beyond the reward is part of the stake.
        job.paid = job.reward !== null && job.reward > toNgo ? job.reward - toNgo : 0n
        job.returned += toNgo
        job.frozen = 0n
        job.state = 'RESOLVED'
        return
      }
      case 'AssessmentRevealed':
        if (job) job.state = 'COMPLETED'
        return
      case 'PayoutDeferred':
        pkg?.deferred.push({
          account: addr(event, 'account'),
          amount: wei(event, 'amount'),
          atSec: event.blockTimeSec,
          txHash: event.txHash,
          blockNumber: event.blockNumber,
        })
        return
      case 'Withdrawn':
        withdrawals.push({ account: addr(event, 'account'), blockNumber: event.blockNumber })
        return
      default:
        return
    }
  }
}

// ─── Views

const HOUR = 3_600
const ENDING_SOON_SEC = 48 * HOUR
const SEVERITY_ORDER = { critical: 0, warning: 1, info: 2 } as const
const DONE: JobStateName[] = ['COMPLETED', 'DISPUTED', 'RESOLVED', 'AWAITING_VERIFICATION']

/** The latest custody job of each leg, by leg number. */
function latestLegs(pkg: PackageModel): JobModel[] {
  const byLeg = new Map<number, JobModel>()
  for (const job of pkg.jobs) if (job.kind === JobKind.CUSTODY) byLeg.set(job.leg, job)
  return [...byLeg.values()].sort((a, b) => a.leg - b.leg)
}

function status(pkg: PackageModel): PackageStatus {
  switch (pkg.state) {
    case 'DELIVERED':
      return 'DELIVERED'
    case 'DELIVERED_PENDING_VERIFICATION':
      return 'PENDING_VERIFICATION'
    case 'VERIFIED':
      return 'VERIFIED'
    case 'DISPUTED':
      return 'DISPUTED'
    case 'NOT_DELIVERED':
      return 'NOT_DELIVERED'
  }
  if (pkg.links.some((link) => link.kind === 'PICKUP' || link.kind === 'HANDOVER')) return 'IN_TRANSIT'
  const first = latestLegs(pkg)[0]
  if (first?.state === 'OPEN') return 'AUCTION'
  if (first?.state === 'AWARDED') return 'AWAITING_PICKUP'
  return 'AT_ORIGIN'
}

function alert(pkg: PackageModel, fields: Partial<Alert> & Pick<Alert, 'kind' | 'severity'>): Alert {
  return {
    packageId: pkg.packageId,
    leg: null,
    jobId: null,
    seq: null,
    cause: null,
    amountWei: null,
    account: null,
    atSec: null,
    bids: null,
    txHash: null,
    ...fields,
  }
}

function alerts(pkg: PackageModel, index: Index, nowSec: number): Alert[] {
  const list: Alert[] = []
  const open = pkg.state === 'IN_CUSTODY'
  const legs = latestLegs(pkg)
  const verification = pkg.jobs.filter((job) => job.kind === JobKind.VERIFICATION)
  for (const job of [...legs, ...verification]) {
    const base = { leg: job.kind === JobKind.CUSTODY ? job.leg : null, jobId: job.jobId }
    if (job.state === 'DISPUTED' && job.freeze) {
      list.push(
        alert(pkg, {
          ...base,
          kind: 'LEG_FROZEN',
          severity: 'critical',
          seq: job.freeze.seq,
          cause: job.freeze.cause,
          amountWei: job.frozen.toString(),
          account: job.taker,
          atSec: job.freeze.atSec,
          txHash: job.freeze.txHash,
        }),
      )
    }
    if (job.state === 'ABANDONED' && job.freeze) {
      list.push(
        alert(pkg, { ...base, kind: 'LEG_ABANDONED', severity: 'critical', amountWei: job.frozen.toString(), account: job.taker, atSec: job.freeze.atSec, txHash: job.freeze.txHash }),
      )
    }
    if (!open || job.kind !== JobKind.CUSTODY) continue
    if (job.state === 'OPEN') {
      const bids = job.bids.length
      if (job.biddingEndsSec <= nowSec) {
        list.push(alert(pkg, { ...base, kind: 'AUCTION_UNCLOSED', severity: 'warning', atSec: job.biddingEndsSec, bids }))
      } else if (job.biddingEndsSec - nowSec <= ENDING_SOON_SEC) {
        list.push(
          alert(pkg, {
            ...base,
            kind: bids === 0 ? 'AUCTION_NO_BIDS' : 'AUCTION_ENDING',
            severity: bids === 0 ? 'warning' : 'info',
            atSec: job.biddingEndsSec,
            bids,
            amountWei: job.reward?.toString() ?? null,
            account: job.taker,
          }),
        )
      }
    }
    if (job.state === 'EXPIRED') list.push(alert(pkg, { ...base, kind: 'AUCTION_EXPIRED', severity: 'warning', atSec: job.biddingEndsSec, bids: 0 }))
    if ((job.state === 'AWARDED' || job.state === 'IN_PROGRESS') && job.deadlineSec < nowSec) {
      list.push(alert(pkg, { ...base, kind: 'LEG_OVERDUE', severity: 'warning', account: job.taker, atSec: job.deadlineSec }))
    }
  }
  if (open) {
    const last = pkg.links.at(-1)
    if (last?.kind === 'REJECTION') {
      list.push(alert(pkg, { kind: 'REJECTION', severity: 'warning', seq: last.seq, account: last.to, atSec: last.blockTimeSec, txHash: last.txHash }))
    }
    const active = pkg.activeJobId ? pkg.jobs.find((job) => job.jobId === pkg.activeJobId) : undefined
    const incident = [...pkg.links].reverse().find((link) => link.kind === 'INCIDENT')
    if (active?.incident && active.state === 'IN_PROGRESS' && incident) {
      list.push(
        alert(pkg, { kind: 'INCIDENT', severity: 'warning', leg: active.leg, jobId: active.jobId, seq: incident.seq, account: incident.from, atSec: incident.blockTimeSec, txHash: incident.txHash }),
      )
    }
  }
  if (pkg.state === 'DISPUTED') list.push(alert(pkg, { kind: 'PACKAGE_DISPUTED', severity: 'critical' }))
  for (const deferred of pkg.deferred) {
    const withdrawn = index.withdrawals.some((w) => w.account === deferred.account && w.blockNumber >= deferred.blockNumber)
    if (!withdrawn) {
      list.push(
        alert(pkg, { kind: 'PAYOUT_DEFERRED', severity: 'info', account: deferred.account, amountWei: deferred.amount.toString(), atSec: deferred.atSec, txHash: deferred.txHash }),
      )
    }
  }
  return list.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || (b.atSec ?? 0) - (a.atSec ?? 0))
}

const sum = (values: bigint[]) => values.reduce((total, value) => total + value, 0n)

export function summary(pkg: PackageModel, index: Index, nowSec: number): PackageSummary {
  const legs = latestLegs(pkg)
  return {
    packageId: pkg.packageId,
    ngo: pkg.ngo,
    registeredAtSec: pkg.registeredAtSec,
    registeredTx: pkg.registeredTx,
    initialCustodian: pkg.initialCustodian,
    beneficiary: pkg.beneficiary,
    state: pkg.state,
    status: status(pkg),
    custodian: pkg.custodian,
    seq: pkg.seq,
    legsTotal: legs.length,
    legsDone: legs.filter((job) => DONE.includes(job.state)).length,
    budgetWei: sum(pkg.jobs.map((job) => job.budget)).toString(),
    paidWei: sum(pkg.jobs.map((job) => job.paid)).toString(),
    frozenWei: sum(pkg.jobs.map((job) => job.frozen)).toString(),
    returnedWei: sum(pkg.jobs.map((job) => job.returned)).toString(),
    alerts: alerts(pkg, index, nowSec),
    lastActivitySec: pkg.events.at(-1)?.blockTimeSec ?? pkg.registeredAtSec,
  }
}

function legView(job: JobModel): Leg {
  return {
    leg: job.leg,
    jobId: job.jobId,
    kind: JobKindNames[job.kind - 1] ?? 'CUSTODY',
    state: job.state,
    termsHash: job.termsHash,
    budgetWei: job.budget.toString(),
    requiredStakeWei: job.stake.toString(),
    biddingEndsSec: job.biddingEndsSec,
    deadlineSec: job.deadlineSec,
    bids: job.bids,
    taker: job.taker,
    takerOrg: job.takerOrg,
    rewardWei: job.reward?.toString() ?? null,
    paidWei: job.paid.toString(),
    frozenWei: job.frozen.toString(),
    returnedWei: job.returned.toString(),
    incidentDeclared: job.incident,
    createdTx: job.createdTx,
    createdAtSec: job.createdAtSec,
  }
}

/** One node per custodian, one edge per handover. Future legs and the beneficiary follow while in custody. */
function route(pkg: PackageModel): PackageDetail['route'] {
  const nodes: RouteNode[] = [{ role: 'ORIGIN', address: pkg.initialCustodian, leg: null, reached: true, current: false }]
  const edges: RouteEdge[] = []
  const legOf = (jobId: Hex) => pkg.jobs.find((job) => job.jobId === jobId)?.leg ?? null
  for (const link of pkg.links) {
    if (link.kind !== 'PICKUP' && link.kind !== 'HANDOVER' && link.kind !== 'DELIVERY') continue
    nodes.push(
      link.kind === 'DELIVERY'
        ? { role: 'BENEFICIARY', address: orNull(link.to), leg: null, reached: true, current: false }
        : { role: 'CARRIER', address: link.to, leg: legOf(link.jobId), reached: true, current: false },
    )
    edges.push({ kind: link.kind, seq: link.seq, outcome: link.outcome, txHash: link.txHash })
  }
  if (pkg.state === 'IN_CUSTODY') {
    const currentLeg = pkg.activeJobId ? (legOf(pkg.activeJobId) ?? 0) : 0
    for (const job of latestLegs(pkg).filter((j) => j.leg > currentLeg)) {
      const winner = job.state === 'AWARDED' || job.state === 'IN_PROGRESS' ? job.taker : null
      edges.push({ kind: nodes.length === 1 ? 'PICKUP' : 'HANDOVER', seq: null, outcome: null, txHash: null })
      nodes.push({ role: 'CARRIER', address: winner, leg: job.leg, reached: false, current: false })
    }
    edges.push({ kind: 'DELIVERY', seq: null, outcome: null, txHash: null })
    nodes.push({ role: 'BENEFICIARY', address: pkg.beneficiary, leg: null, reached: false, current: false })
  }
  const reached = nodes.filter((node) => node.reached)
  const last = reached.at(-1)
  if (last) last.current = true
  return { nodes, edges }
}

export function detail(pkg: PackageModel, index: Index, nowSec: number): PackageDetail {
  return {
    summary: summary(pkg, index, nowSec),
    headZero: pkg.headZero,
    contentsRootZero: pkg.contentsRootZero,
    route: route(pkg),
    legs: [...latestLegs(pkg), ...pkg.jobs.filter((job) => job.kind === JobKind.VERIFICATION)].map(legView),
    links: pkg.links,
    activity: pkg.events,
  }
}

export type PackageFilter = { ngo?: Address; status?: PackageStatus; fromSec?: number; toSec?: number; exclude?: readonly Hex[] }

export function listPackages(index: Index, filter: PackageFilter, nowSec: number): PackageSummary[] {
  return [...index.packages.values()]
    .filter((pkg) => !filter.ngo || pkg.ngo === filter.ngo)
    .filter((pkg) => !filter.exclude?.includes(pkg.packageId))
    .filter((pkg) => filter.fromSec === undefined || pkg.registeredAtSec >= filter.fromSec)
    .filter((pkg) => filter.toSec === undefined || pkg.registeredAtSec <= filter.toSec)
    .map((pkg) => summary(pkg, index, nowSec))
    .filter((row) => !filter.status || row.status === filter.status)
    .sort((a, b) => b.registeredAtSec - a.registeredAtSec)
}

export function overview(index: Index, filter: PackageFilter, nowSec: number): Overview {
  return overviewOf(listPackages(index, filter, nowSec))
}

/** Totals and the attention list of some packages. The dashboard also uses it after its own receipts. */
export function overviewOf(rows: readonly PackageSummary[]): Overview {
  const total = (key: 'budgetWei' | 'paidWei' | 'frozenWei' | 'returnedWei') => sum(rows.map((row) => BigInt(row[key]))).toString()
  return {
    totals: {
      packages: rows.length,
      inTransit: rows.filter((row) => row.status === 'IN_TRANSIT').length,
      delivered: rows.filter((row) => ['DELIVERED', 'VERIFIED'].includes(row.status)).length,
      atOrigin: rows.filter((row) => ['AT_ORIGIN', 'AUCTION', 'AWAITING_PICKUP'].includes(row.status)).length,
      budgetWei: total('budgetWei'),
      paidWei: total('paidWei'),
      frozenWei: total('frozenWei'),
      returnedWei: total('returnedWei'),
    },
    attention: rows
      .flatMap((row) => row.alerts)
      .sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || (b.atSec ?? 0) - (a.atSec ?? 0)),
  }
}
