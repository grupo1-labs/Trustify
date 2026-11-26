import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PackageDetail, Overview } from '@poa/protocol'
import { buildIndex, detail, listPackages, overview } from '@poa/protocol/derive'
import { BENEFICIARY, BUDGET, NGO, ORG_X, RIVAL, STAKE, X, Z, ZERO32, bid, chain, close, createJob, id, register, seedScenario, transfer } from './fixtures.ts'

const scenario = seedScenario()
const index = buildIndex(scenario.events)
const view = (pkg: `0x${string}`, now = scenario.now) => PackageDetail.parse(detail(index.packages.get(pkg)!, index, now))

test('package A: route, winner of each leg, both legs paid, delivered', () => {
  const a = view(scenario.A)
  assert.equal(a.summary.status, 'DELIVERED')
  assert.equal(a.summary.custodian, BENEFICIARY)
  assert.deepEqual(
    a.route.nodes.map((node) => [node.role, node.address, node.leg]),
    [
      ['ORIGIN', NGO, null],
      ['CARRIER', X, 1],
      ['CARRIER', Z, 2],
      ['BENEFICIARY', BENEFICIARY, null],
    ],
  )
  assert.deepEqual(
    a.route.edges.map((edge) => [edge.kind, edge.seq, edge.outcome]),
    [
      ['PICKUP', 1, 'ACCEPTED'],
      ['HANDOVER', 2, 'ACCEPTED'],
      ['DELIVERY', 3, 'ACCEPTED'],
    ],
  )
  assert.deepEqual(a.legs.map((leg) => [leg.leg, leg.state, leg.taker, leg.paidWei]), [
    [1, 'COMPLETED', X, '2500000000000000'],
    [2, 'COMPLETED', Z, '2200000000000000'],
  ])
  assert.equal(a.summary.paidWei, '4700000000000000')
  assert.equal(a.summary.frozenWei, '0')
  assert.equal(a.summary.returnedWei, (2n * BUDGET - 4_700_000_000_000_000n).toString())
  assert.equal(a.summary.legsDone, 2)
  assert.deepEqual(a.summary.alerts, [])
})

test('package A: each link chains to the head before it, starting at head_0', () => {
  const a = view(scenario.A)
  assert.equal(a.links[0]!.prevHead, a.headZero)
  for (let i = 1; i < a.links.length; i++) assert.equal(a.links[i]!.prevHead, a.links[i - 1]!.head)
})

test('package B: both bids, the winner, the pickup, the exception and the frozen leg 1', () => {
  const b = view(scenario.B)
  assert.equal(b.summary.status, 'IN_TRANSIT')
  assert.equal(b.summary.custodian, Z)
  const [leg1, leg2] = b.legs
  assert.deepEqual(leg1!.bids.map((bid) => [bid.bidder, bid.amountWei]), [
    [RIVAL, '2800000000000000'],
    [X, '2500000000000000'],
  ])
  assert.equal(leg1!.taker, X)
  assert.equal(leg1!.state, 'DISPUTED')
  assert.equal(leg1!.frozenWei, '3500000000000000')
  assert.equal(leg1!.paidWei, '0')
  assert.equal(leg2!.state, 'IN_PROGRESS')
  assert.deepEqual(b.links.map((link) => [link.kind, link.outcome]), [
    ['PICKUP', 'ACCEPTED'],
    ['HANDOVER', 'ACCEPTED_WITH_EXCEPTION'],
  ])
  assert.equal(b.summary.paidWei, '0')
  assert.equal(b.summary.frozenWei, '3500000000000000')
  const [alert] = b.summary.alerts
  assert.equal(alert!.kind, 'LEG_FROZEN')
  assert.equal(alert!.cause, 'EXCEPTION')
  assert.equal(alert!.seq, 2)
  assert.equal(alert!.leg, 1)
  assert.equal(alert!.account, X)
  // Future: the beneficiary is still ahead.
  assert.deepEqual(b.route.nodes.map((node) => [node.role, node.reached, node.current]), [
    ['ORIGIN', true, false],
    ['CARRIER', true, false],
    ['CARRIER', true, true],
    ['BENEFICIARY', false, false],
  ])
})

test('package C: auction open with two bids, ending within two days; leg 2 has no bids', () => {
  const c = view(scenario.C)
  assert.equal(c.summary.status, 'AUCTION')
  assert.equal(c.summary.legsDone, 0)
  assert.equal(c.summary.legsTotal, 2)
  assert.deepEqual(c.summary.alerts.map((alert) => [alert.kind, alert.leg, alert.bids]), [
    ['AUCTION_NO_BIDS', 2, 0],
    ['AUCTION_ENDING', 1, 2],
  ])
  assert.deepEqual(c.route.nodes.map((node) => [node.role, node.address]), [
    ['ORIGIN', NGO],
    ['CARRIER', null],
    ['CARRIER', null],
    ['BENEFICIARY', BENEFICIARY],
  ])
})

test('overview: totals and the attention list, most severe first', () => {
  const view = Overview.parse(overview(index, { ngo: NGO }, scenario.now))
  assert.equal(view.totals.packages, 3)
  assert.equal(view.totals.inTransit, 1)
  assert.equal(view.totals.delivered, 1)
  assert.equal(view.totals.atOrigin, 1)
  assert.equal(view.totals.paidWei, '4700000000000000')
  assert.equal(view.totals.frozenWei, '3500000000000000')
  assert.deepEqual(view.attention.map((alert) => alert.kind), ['LEG_FROZEN', 'AUCTION_NO_BIDS', 'AUCTION_ENDING'])
})

test('filters: by NGO, status and registration time', () => {
  assert.equal(listPackages(index, { ngo: X }, scenario.now).length, 0)
  assert.deepEqual(listPackages(index, { status: 'DELIVERED' }, scenario.now).map((row) => row.packageId), [scenario.A])
  const registeredC = index.packages.get(scenario.C)!.registeredAtSec
  assert.deepEqual(listPackages(index, { fromSec: registeredC }, scenario.now).map((row) => row.packageId), [scenario.C])
})

test('filters: the viewer hides packages, for example the ones its NGO withdrew', () => {
  assert.deepEqual(listPackages(index, { exclude: [scenario.A, scenario.B] }, scenario.now).map((row) => row.packageId), [scenario.C])
  const view = Overview.parse(overview(index, { ngo: NGO, exclude: [scenario.C] }, scenario.now))
  assert.equal(view.totals.packages, 2)
  assert.equal(view.totals.atOrigin, 0)
  assert.deepEqual(view.attention.map((alert) => alert.kind), ['LEG_FROZEN'])
})

test('unfinished states: awarded but not picked up, expired auction, unclosed auction, rejection, incident', () => {
  const c = chain()
  const [p1, p2, p3, p4] = ['p1', 'p2', 'p3', 'p4'].map((name) => id(`pkg/${name}`)) as [`0x${string}`, `0x${string}`, `0x${string}`, `0x${string}`]
  const [j1, j2, j3, j4] = ['j1', 'j2', 'j3', 'j4'].map((name) => id(`job/${name}`)) as [`0x${string}`, `0x${string}`, `0x${string}`, `0x${string}`]
  const t = c.time()
  register(c, p1)
  createJob(c, p1, j1, 1, t + 100)
  bid(c, j1, X, ORG_X, 2_000_000_000_000_000n)
  close(c, j1, X, 2_000_000_000_000_000n)
  register(c, p2)
  createJob(c, p2, j2, 1, t + 100)
  close(c, j2, `0x${'0'.repeat(40)}`, 0n)
  register(c, p3)
  createJob(c, p3, j3, 1, t + 50)
  register(c, p4)
  createJob(c, p4, j4, 1, t + 100)
  bid(c, j4, X, ORG_X, 2_000_000_000_000_000n)
  close(c, j4, X, 2_000_000_000_000_000n)
  transfer(c, p4, 1, NGO, X, j4, 'ACCEPTED')
  transfer(c, p4, 2, X, X, ZERO32, 'INCIDENT_REPORTED')
  transfer(c, p4, 3, X, BENEFICIARY, ZERO32, 'REJECTED')
  const idx = buildIndex(c.events)
  const now = t + 10 * 86_400
  const at = (pkg: `0x${string}`) => detail(idx.packages.get(pkg)!, idx, now)

  assert.equal(at(p1).summary.status, 'AWAITING_PICKUP')
  assert.deepEqual(at(p1).summary.alerts.map((a) => a.kind), ['LEG_OVERDUE'])
  assert.equal(at(p2).summary.status, 'AT_ORIGIN')
  assert.equal(at(p2).summary.returnedWei, BUDGET.toString())
  assert.deepEqual(at(p2).summary.alerts.map((a) => a.kind), ['AUCTION_EXPIRED'])
  assert.equal(at(p3).summary.status, 'AUCTION')
  assert.deepEqual(at(p3).summary.alerts.map((a) => a.kind), ['AUCTION_UNCLOSED'])
  const p4view = at(p4)
  assert.equal(p4view.summary.status, 'IN_TRANSIT')
  assert.equal(p4view.summary.custodian, X)
  assert.deepEqual(p4view.links.map((l) => l.kind), ['PICKUP', 'INCIDENT', 'REJECTION'])
  assert.deepEqual(p4view.summary.alerts.map((a) => a.kind).sort(), ['INCIDENT', 'LEG_OVERDUE', 'REJECTION'])
  // The rejection does not move custody: the route still ends at the carrier, beneficiary ahead.
  assert.deepEqual(p4view.route.nodes.map((n) => [n.role, n.current]), [
    ['ORIGIN', false],
    ['CARRIER', true],
    ['BENEFICIARY', false],
  ])
})

test('an incident during a leg freezes it at the next handover, and a ruling releases it', () => {
  const c = chain()
  const p = id('pkg/incident')
  const j = id('job/incident')
  register(c, p)
  createJob(c, p, j, 1, c.time() + 100)
  bid(c, j, X, ORG_X, 2_000_000_000_000_000n)
  close(c, j, X, 2_000_000_000_000_000n)
  transfer(c, p, 1, NGO, X, j, 'ACCEPTED')
  transfer(c, p, 2, X, X, ZERO32, 'INCIDENT_REPORTED')
  transfer(c, p, 3, X, BENEFICIARY, ZERO32, 'ACCEPTED', ['JobDisputed', { jobId: j, packageId: p, seq: 3, frozenAmount: (2_000_000_000_000_000n + STAKE).toString() }], ['PackageStateChanged', { packageId: p, state: 2 }])
  let idx = buildIndex(c.events)
  const frozen = detail(idx.packages.get(p)!, idx, c.time())
  assert.equal(frozen.summary.alerts[0]!.cause, 'INCIDENT')
  assert.equal(frozen.summary.frozenWei, '3000000000000000')

  c.tx(NGO, ['DisputeResolved', { jobId: j, toTaker: '2500000000000000', toNgo: '500000000000000' }])
  idx = buildIndex(c.events)
  const resolved = detail(idx.packages.get(p)!, idx, c.time())
  assert.equal(resolved.legs[0]!.state, 'RESOLVED')
  assert.equal(resolved.summary.frozenWei, '0')
  assert.equal(resolved.summary.paidWei, '1500000000000000')
  assert.deepEqual(resolved.summary.alerts, [])
})

test('a deferred payout is an alert until the account withdraws', () => {
  const c = chain()
  const p = id('pkg/deferred')
  const j = id('job/deferred')
  register(c, p)
  createJob(c, p, j, 1, c.time() + 100)
  bid(c, j, X, ORG_X, 2_000_000_000_000_000n)
  close(c, j, X, 2_000_000_000_000_000n)
  transfer(c, p, 1, NGO, X, j, 'ACCEPTED')
  transfer(
    c,
    p,
    2,
    X,
    BENEFICIARY,
    ZERO32,
    'ACCEPTED',
    ['JobSettled', { jobId: j, taker: X, reward: '2000000000000000', stake: STAKE.toString() }],
    ['PackageStateChanged', { packageId: p, state: 2 }],
    ['PayoutDeferred', { account: X, amount: '3000000000000000' }],
  )
  let idx = buildIndex(c.events)
  assert.deepEqual(detail(idx.packages.get(p)!, idx, c.time()).summary.alerts.map((a) => a.kind), ['PAYOUT_DEFERRED'])
  c.tx(X, ['Withdrawn', { account: X, amount: '3000000000000000' }])
  idx = buildIndex(c.events)
  assert.deepEqual(detail(idx.packages.get(p)!, idx, c.time()).summary.alerts, [])
})

test('events arrive in any order and are replayed in chain order', () => {
  const shuffled = [...scenario.events].reverse()
  const again = buildIndex(shuffled)
  assert.deepEqual(detail(again.packages.get(scenario.B)!, again, scenario.now), detail(index.packages.get(scenario.B)!, index, scenario.now))
})

test('the NGO changes the beneficiary: the package shows the new wallet, and the change is in the activity', () => {
  const c = chain()
  const pkg = id('pkg/beneficiary-change')
  register(c, pkg)
  const next = `0x${'d5'.repeat(20)}` as `0x${string}`
  c.tx(NGO, ['BeneficiaryChanged', { packageId: pkg, previous: BENEFICIARY, beneficiary: next }])
  const built = buildIndex(c.events)
  const shown = PackageDetail.parse(detail(built.packages.get(pkg)!, built, c.time()))
  assert.equal(shown.summary.beneficiary, next)
  assert.deepEqual(
    shown.activity.map((e) => e.event),
    ['PackageRegistered', 'BeneficiaryChanged'],
  )
})
