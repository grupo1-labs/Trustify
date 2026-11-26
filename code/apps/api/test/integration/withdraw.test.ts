// The NGO withdraws a package entered by mistake, or replaces it with a corrected one. The chain keeps the package.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { ApiError, JobState, ListWithdrawalsResponse, PackageState, PackageWithdrawal, ROLES, TERMS_SCHEMA, contentsRoot, hashJson, type JobTerms } from '@poa/protocol'
import type { Address, Hex } from 'viem'
import { call, jobView, label, packageView, scenario, type Scenario } from './support.ts'

let s: Scenario
let ngo: Address
const terms: JobTerms = { schema: TERMS_SCHEMA, kind: 'TRANSPORT', origin: 'Warehouse', destination: 'Hub', instructions: '' }
const code = (payload: string) => ApiError.parse(JSON.parse(payload)).error.code

/** A package that the NGO holds and that never moved. */
function fresh(name: string, fields: Parameters<typeof packageView>[0] = {}): Hex {
  const packageId = label(`package/${name}`)
  s.state.packages![packageId] = packageView({ custodian: ngo, seq: 0n, beneficiary: s.beneficiary.address, ...fields })
  return packageId
}

function job(packageId: Hex, name: string, state: number, leg = 1): Hex {
  const jobId = label(`job/${name}`)
  s.state.jobs![jobId] = jobView({ packageId, leg, state, ngo, termsHash: hashJson(terms) })
  return jobId
}

const withdraw = (packageId: Hex, body: object = {}, who = s.sender) => call(s, who, 'POST', `/packages/${packageId}/withdraw`, body)

before(async () => {
  s = await scenario()
  ngo = s.sender.address
  s.state.roles = [[ROLES.NGO, ngo]]
})
after(() => s.drop())

test('the NGO withdraws a package whose auctions expired or were cancelled; anyone lists it', async () => {
  const packageId = fresh('expired')
  job(packageId, 'expired/1', JobState.EXPIRED, 1)
  job(packageId, 'cancelled/2', JobState.CANCELLED, 2)
  const response = await withdraw(packageId)
  assert.equal(response.statusCode, 200, response.payload)
  const withdrawal = PackageWithdrawal.parse(response.json())
  assert.deepEqual(withdrawal, { packageId, withdrawnBy: ngo, withdrawnAt: s.clock.now, replacedBy: null })

  // A second call changes nothing.
  s.clock.now += 1_000
  assert.deepEqual((await withdraw(packageId)).json(), withdrawal)

  const list = await s.app.inject({ method: 'GET', url: '/packages/withdrawn' })
  assert.equal(list.statusCode, 200, list.payload)
  assert.deepEqual(ListWithdrawalsResponse.parse(list.json()).packages, [withdrawal])
})

test('a corrected package replaces the withdrawn one', async () => {
  const wrong = fresh('wrong')
  const corrected = fresh('corrected')
  const response = await withdraw(wrong, { replacedBy: corrected })
  assert.equal(response.statusCode, 200, response.payload)
  assert.equal(PackageWithdrawal.parse(response.json()).replacedBy, corrected)
})

test('a package with a live auction or a winner cannot be withdrawn', async () => {
  for (const state of [JobState.OPEN, JobState.AWARDED]) {
    const packageId = fresh(`live/${state}`)
    job(packageId, `live/${state}`, state, 2)
    const response = await withdraw(packageId)
    assert.equal(response.statusCode, 409, response.payload)
    assert.equal(code(response.payload), 'INVALID_STATE')
  }
})

test('a package that moved, that another account holds, or that does not exist cannot be withdrawn', async () => {
  const moved = fresh('moved', { seq: 1n })
  assert.equal(code((await withdraw(moved)).payload), 'INVALID_STATE')

  const delivered = fresh('delivered', { state: PackageState.DELIVERED })
  assert.equal(code((await withdraw(delivered)).payload), 'INVALID_STATE')

  const foreign = fresh('foreign', { custodian: s.receiver.address })
  assert.equal((await withdraw(foreign)).statusCode, 403)

  assert.equal((await withdraw(label('package/missing'))).statusCode, 404)
})

test('only an account with the NGO role withdraws', async () => {
  const packageId = fresh('stranger', { custodian: s.stranger.address })
  const response = await withdraw(packageId, {}, s.stranger)
  assert.equal(response.statusCode, 403)
  assert.equal(code(response.payload), 'FORBIDDEN')
})

test('the replacement must be another package of the same NGO on-chain', async () => {
  const wrong = fresh('replace/wrong')
  assert.equal((await withdraw(wrong, { replacedBy: label('package/unregistered') })).statusCode, 404)
  assert.equal(code((await withdraw(wrong, { replacedBy: wrong })).payload), 'INVALID_STATE')
  const foreign = fresh('replace/foreign', { custodian: s.receiver.address })
  assert.equal((await withdraw(wrong, { replacedBy: foreign })).statusCode, 403)
  const listed = ListWithdrawalsResponse.parse((await s.app.inject({ method: 'GET', url: '/packages/withdrawn' })).json())
  assert.equal(listed.packages.some((row) => row.packageId === wrong), false)
})

test('no new terms are stored for a withdrawn package', async () => {
  const items = [{ itemId: label('item/a'), description: 'Blanket', salt: label('salt/a'), quantity: 1 }]
  const packageId = fresh('no-terms', { contentsRoot: contentsRoot(items) })
  assert.equal((await call(s, s.sender, 'POST', '/packages', { packageId, beneficiary: s.beneficiary.address, items })).statusCode, 200)
  assert.equal((await withdraw(packageId)).statusCode, 200)
  const late = job(packageId, 'late', JobState.OPEN)
  const response = await call(s, s.sender, 'POST', '/jobs', { jobId: late, terms })
  assert.equal(response.statusCode, 409, response.payload)
  assert.equal(code(response.payload), 'INVALID_STATE')
})
