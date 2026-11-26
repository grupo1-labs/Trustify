import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import {
  ApiError,
  AuthSessionResponse,
  EvidenceUploadResponse,
  JobState,
  ListJobsResponse,
  PackageTimeline,
  hashJson,
} from '@poa/protocol'
import { closeExpiredAuctions } from '../../src/auctions.ts'
import {
  FOOD,
  JOB_1,
  JOB_2,
  KITS,
  PACKAGE,
  RECEIVER_ORG,
  T0,
  call,
  label,
  manifestFor,
  photo,
  presenceOk,
  publish,
  scenario,
  settled,
  sign,
  stock,
  terms,
  upload,
  type Scenario,
} from './support.ts'

let s: Scenario
const JOB_3 = label('job/leg-3')
const NOW_SEC = Math.floor(T0 / 1000)

before(async () => {
  s = await scenario()
  await stock(s)
  await publish(s, JOB_1, 1, terms('TRANSPORT', 'NGO warehouse A', 'Distribution point B'), {
    state: JobState.IN_PROGRESS,
    taker: s.sender.address,
    biddingEnds: BigInt(NOW_SEC - 7_200),
    deadline: BigInt(NOW_SEC + 86_400),
  })
  await publish(s, JOB_2, 2, terms('LAST_MILE', 'Distribution point B', 'Beneficiary'), {
    state: JobState.AWARDED,
    taker: s.receiver.address,
    takerOrg: RECEIVER_ORG,
    biddingEnds: BigInt(NOW_SEC - 60),
  })
  // Terms that do not match the hash on the contract: the API never shows them.
  await publish(s, JOB_3, 3, terms('LAST_MILE', 'B', 'C'), { termsHash: label('other terms') })
})
after(() => s.drop())
beforeEach(() => {
  s.clock.now = T0
})

const jobsFor = async (query = '', who = s.receiver) => {
  const response = await call(s, who, 'GET', `/jobs${query}`)
  assert.equal(response.statusCode, 200, response.payload)
  return ListJobsResponse.parse(response.json()).jobs
}

test('jobs come from the contract, with the terms that match their hash', async () => {
  const listed = await jobsFor()
  assert.deepEqual(listed.map((job) => job.jobId), [JOB_1, JOB_2])
  const [first] = listed
  assert.deepEqual(first, {
    jobId: JOB_1,
    packageId: PACKAGE,
    kind: 'CUSTODY',
    state: 'IN_PROGRESS',
    leg: 1,
    terms: terms('TRANSPORT', 'NGO warehouse A', 'Distribution point B'),
    termsHash: hashJson(terms('TRANSPORT', 'NGO warehouse A', 'Distribution point B')),
    budgetWei: '3000000000000000',
    requiredStakeWei: '1000000000000000',
    rewardWei: '2000000000000000',
    taker: s.sender.address,
    takerOrgId: null,
    biddingEndsSec: NOW_SEC - 7_200,
    deadlineSec: NOW_SEC + 86_400,
    frozenWei: '0',
  })
})

test('jobs filter by state, package and the jobs of my organization', async () => {
  assert.deepEqual((await jobsFor('?state=AWARDED')).map((job) => job.jobId), [JOB_2])
  assert.deepEqual((await jobsFor(`?packageId=${label('package/other')}`)).map((job) => job.jobId), [])
  assert.deepEqual((await jobsFor('?mine=true')).map((job) => job.jobId), [JOB_2])
  assert.deepEqual((await jobsFor('?mine=true', s.sender)).map((job) => job.jobId), [JOB_1])
  assert.equal((await call(s, s.receiver, 'GET', '/jobs?state=NOPE')).statusCode, 400)
})

test('the relayer closes the auctions whose bidding time has passed', async () => {
  await publish(s, label('job/open-late'), 4, terms('TRANSPORT', 'C', 'D'), { state: JobState.OPEN, biddingEnds: BigInt(NOW_SEC - 1), taker: s.receiver.address })
  await publish(s, label('job/open-early'), 5, terms('TRANSPORT', 'D', 'E'), { state: JobState.OPEN, biddingEnds: BigInt(NOW_SEC + 60) })
  await closeExpiredAuctions({ db: s.database.db, chain: s.chain, now: () => s.clock.now }, console)
  assert.deepEqual(s.state.closed, [label('job/open-late')])
  assert.equal(s.state.jobs![label('job/open-late')]!.state, JobState.AWARDED)
})

test('the package timeline lists each confirmed link with its exception and proximity level', async () => {
  const session = await presenceOk(s)
  const { receipt } = EvidenceUploadResponse.parse((await upload(s, s.receiver, session, photo('empty slot'))).json())
  const evidenceId = (await s.database.db.query.evidence.findFirst({ where: (e, { eq }) => eq(e.sha256, receipt.sha256) }))!.evidenceId
  await call(s, s.receiver, 'POST', `/sessions/${session.sessionId}/decision`, {
    decision: 'ACCEPT_WITH_EXCEPTION',
    received: [
      { itemId: FOOD, quantity: 4 },
      { itemId: KITS, quantity: 2 },
    ],
    exception: { reasonClass: 'MISSING', description: 'One box is missing.', notTaken: [], evidenceIds: [evidenceId], affectedSeq: null },
    rejection: null,
  })
  await call(s, s.sender, 'POST', `/sessions/${session.sessionId}/sender-position`, { position: 'ACKNOWLEDGED', statement: '', evidenceIds: [] })
  const manifest = await manifestFor(s, s.sender, session.sessionId)
  await sign(s, s.sender, 'SENDER', manifest)
  await sign(s, s.receiver, 'RECEIVER', manifest)
  const status = await settled(s, s.sender, session.sessionId)
  assert.equal(status.state, 'CONFIRMED')

  const response = await call(s, s.stranger, 'GET', `/packages/${PACKAGE}`)
  assert.equal(response.statusCode, 200, response.payload)
  const timeline = PackageTimeline.parse(response.json())
  assert.deepEqual(
    { state: timeline.state, custodian: timeline.custodian, seq: timeline.seq, head: timeline.head },
    { state: 'IN_CUSTODY', custodian: s.receiver.address, seq: 2, head: manifest.digest },
  )
  assert.deepEqual(timeline.links, [
    {
      seq: 2,
      outcome: 'ACCEPTED_WITH_EXCEPTION',
      from: s.sender.address,
      to: s.receiver.address,
      jobId: JOB_2,
      head: manifest.digest,
      contentsRoot: manifest.record.contentsRoot,
      manifestHash: manifest.manifestHash,
      evidenceRoot: manifest.record.evidenceRoot,
      proximityLevel: 'PL2',
      exception: { reasonClass: 'MISSING', declared: 5, received: 4 },
      txHash: status.txHash!,
      blockTimeSec: NOW_SEC + 12,
    },
  ])
})

test('an unknown package is NOT_FOUND', async () => {
  const response = await call(s, s.receiver, 'GET', `/packages/${label('package/unknown')}`)
  assert.equal(response.statusCode, 404)
  assert.equal(ApiError.parse(response.json()).error.code, 'NOT_FOUND')
})

test('the beneficiary of a package signs in with the BENEFICIARY role', async () => {
  const challenge = await s.app.inject({ method: 'POST', url: '/auth/challenge', payload: { address: s.beneficiary.address } })
  const { message } = challenge.json()
  const session = await s.app.inject({
    method: 'POST',
    url: '/auth/session',
    payload: { message, signature: await s.beneficiary.account.signMessage({ message }) },
  })
  assert.deepEqual(AuthSessionResponse.parse(session.json()).roles, ['BENEFICIARY'])
})
