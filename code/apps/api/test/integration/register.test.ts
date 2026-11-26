// The NGO registers the off-chain part of a package and the terms of its jobs, after the on-chain transactions.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { ApiError, JobKind, JobState, ListJobsResponse, PackageState, ROLES, TERMS_SCHEMA, ZERO_HASH, contentsRoot, hashJson, type JobTerms } from '@poa/protocol'
import type { Hex } from 'viem'
import { jobs, packageItems, packages } from '../../src/db/schema.ts'
import { call, jobView, label, packageView, scenario, type Scenario } from './support.ts'

let s: Scenario
const NEW_PACKAGE = label('package/new')
const NEW_JOB = label('job/new')
const items = [
  { itemId: label('item/food'), description: 'Food box, 12 kg', salt: label('salt/food'), quantity: 6 },
  { itemId: label('item/kits'), description: 'Hygiene kit', salt: label('salt/kits'), quantity: 3 },
]
const terms: JobTerms = {
  schema: TERMS_SCHEMA,
  kind: 'TRANSPORT',
  origin: 'NonGovOrg warehouse · Calle Alfred Nobel 14, 29004 Málaga',
  destination: 'Cruz Roja Antequera · Calle Carrera 21, 29200 Antequera',
  instructions: 'Keep the boxes dry.',
}

before(async () => {
  s = await scenario()
  // The sender plays the NGO: the NGO role on the chain, and the creator of the new job.
  s.state.roles = [[ROLES.NGO, s.sender.address]]
  s.state.packages![NEW_PACKAGE] = packageView({
    custodian: s.sender.address,
    seq: 0n,
    contentsRoot: contentsRoot(items),
    beneficiary: s.beneficiary.address,
  })
  s.state.jobs![NEW_JOB] = jobView({ packageId: NEW_PACKAGE, leg: 1, state: JobState.OPEN, ngo: s.sender.address, termsHash: hashJson(terms), biddingEnds: 10n ** 10n })
})
after(() => s.drop())

const code = (payload: string) => ApiError.parse(JSON.parse(payload)).error.code
const body = { packageId: NEW_PACKAGE, beneficiary: '', items }

test('the NGO stores the items of a registered package; a second identical call changes nothing', async () => {
  const request = { ...body, beneficiary: s.beneficiary.account.address }
  const response = await call(s, s.sender, 'POST', '/packages', request)
  assert.equal(response.statusCode, 200, response.payload)
  assert.deepEqual(response.json(), { packageId: NEW_PACKAGE, items: 2 })
  assert.equal((await call(s, s.sender, 'POST', '/packages', request)).statusCode, 200)

  const stored = await s.database.db.select().from(packageItems)
  assert.deepEqual(
    stored.filter((row) => row.packageId === NEW_PACKAGE).map((row) => [row.position, row.description, row.quantity]),
    [
      [0, 'Food box, 12 kg', 6],
      [1, 'Hygiene kit', 3],
    ],
  )
  const [row] = (await s.database.db.select().from(packages)).filter((p) => p.packageId === NEW_PACKAGE)
  assert.equal(row!.beneficiary, s.beneficiary.address)
})

test('only an account with the NGO role stores a package', async () => {
  const response = await call(s, s.stranger, 'POST', '/packages', { ...body, beneficiary: s.beneficiary.address })
  assert.equal(response.statusCode, 403)
  assert.equal(code(response.payload), 'FORBIDDEN')
})

test('items that do not hash to the on-chain contents root are refused', async () => {
  const other = label('package/other')
  s.state.packages![other] = packageView({ custodian: s.sender.address, seq: 0n, contentsRoot: contentsRoot(items), beneficiary: s.beneficiary.address })
  const changed = items.map((item, i) => (i === 0 ? { ...item, quantity: 5 } : item))
  const response = await call(s, s.sender, 'POST', '/packages', { packageId: other, beneficiary: s.beneficiary.address, items: changed })
  assert.equal(response.statusCode, 422)
  assert.equal(code(response.payload), 'HASH_MISMATCH')
})

test('another beneficiary than the one on-chain is refused', async () => {
  const other = label('package/beneficiary')
  s.state.packages![other] = packageView({ custodian: s.sender.address, seq: 0n, contentsRoot: contentsRoot(items), beneficiary: s.beneficiary.address })
  const response = await call(s, s.sender, 'POST', '/packages', { packageId: other, beneficiary: s.stranger.address, items })
  assert.equal(response.statusCode, 422)
  assert.equal(code(response.payload), 'HASH_MISMATCH')
})

test('a package that is not on-chain, or that already moved, is refused', async () => {
  const missing = await call(s, s.sender, 'POST', '/packages', { packageId: label('package/missing'), beneficiary: s.beneficiary.address, items })
  assert.equal(missing.statusCode, 404)
  const moved = label('package/moved')
  s.state.packages![moved] = packageView({ custodian: s.receiver.address, seq: 1n, contentsRoot: contentsRoot(items), beneficiary: s.beneficiary.address, state: PackageState.IN_CUSTODY })
  const response = await call(s, s.sender, 'POST', '/packages', { packageId: moved, beneficiary: s.beneficiary.address, items })
  assert.equal(response.statusCode, 409)
  assert.equal(code(response.payload), 'INVALID_STATE')
})

test('the NGO stores the terms of its job; the job board then lists it', async () => {
  const response = await call(s, s.sender, 'POST', '/jobs', { jobId: NEW_JOB, terms })
  assert.equal(response.statusCode, 200, response.payload)
  assert.deepEqual(response.json(), { jobId: NEW_JOB, packageId: NEW_PACKAGE, leg: 1 })
  assert.equal((await call(s, s.sender, 'POST', '/jobs', { jobId: NEW_JOB, terms })).statusCode, 200)
  const board = ListJobsResponse.parse((await call(s, s.receiver, 'GET', `/jobs?packageId=${NEW_PACKAGE}`)).json())
  assert.deepEqual(board.jobs.map((job) => [job.jobId, job.terms.destination]), [[NEW_JOB, terms.destination]])
})

test('terms that do not hash to termsHash are refused', async () => {
  const job = label('job/changed')
  s.state.jobs![job] = jobView({ packageId: NEW_PACKAGE, leg: 2, state: JobState.OPEN, ngo: s.sender.address, termsHash: hashJson(terms) })
  const response = await call(s, s.sender, 'POST', '/jobs', { jobId: job, terms: { ...terms, destination: 'Somewhere else' } })
  assert.equal(response.statusCode, 422)
  assert.equal(code(response.payload), 'HASH_MISMATCH')
})

test('terms of a job of another NGO, of an unknown job, or before the package are refused', async () => {
  const foreign = label('job/foreign')
  s.state.jobs![foreign] = jobView({ packageId: NEW_PACKAGE, leg: 2, state: JobState.OPEN, ngo: s.receiver.address, termsHash: hashJson(terms) })
  assert.equal((await call(s, s.sender, 'POST', '/jobs', { jobId: foreign, terms })).statusCode, 403)

  const unknown = await call(s, s.sender, 'POST', '/jobs', { jobId: label('job/unknown'), terms })
  assert.equal(unknown.statusCode, 404)

  const orphan = label('job/orphan')
  s.state.jobs![orphan] = jobView({ packageId: label('package/unstored'), leg: 1, state: JobState.OPEN, ngo: s.sender.address, termsHash: hashJson(terms) })
  const response = await call(s, s.sender, 'POST', '/jobs', { jobId: orphan, terms })
  assert.equal(response.statusCode, 409)
  assert.equal(code(response.payload), 'INVALID_STATE')

  const verification = label('job/verification')
  s.state.jobs![verification] = jobView({ packageId: NEW_PACKAGE, kind: JobKind.VERIFICATION, ngo: s.sender.address, termsHash: hashJson(terms) })
  assert.equal((await call(s, s.sender, 'POST', '/jobs', { jobId: verification, terms })).statusCode, 404)

  assert.equal((await s.database.db.select().from(jobs)).some((row) => [foreign, orphan, verification].includes(row.jobId as Hex)), false)
  assert.notEqual(ZERO_HASH, NEW_JOB)
})
