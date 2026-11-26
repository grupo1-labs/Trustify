import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ZERO_HASH, type JobSummary } from '@poa/protocol'
import type { Hex } from 'viem'
import { deliveryStep, isFinalDelivery, legCount } from '../src/core/beneficiary.ts'
import { fixtures } from './helpers.ts'

// The beneficiary's view of a package, and the rule for the carrier's final delivery.

const PKG = `0x${'22'.repeat(32)}` as Hex
const LEG1 = `0x${'01'.repeat(32)}` as Hex
const LEG2 = `0x${'02'.repeat(32)}` as Hex
const base = fixtures.jobs.jobs[0] as JobSummary
const job = (jobId: Hex, leg: number, state: JobSummary['state']): JobSummary => ({ ...base, jobId, kind: 'CUSTODY', packageId: PKG, leg, state })
const jobs = [job(LEG1, 1, 'COMPLETED'), job(LEG2, 2, 'IN_PROGRESS')]
const at = (patch: Partial<{ state: 'IN_CUSTODY' | 'DELIVERED' | 'DISPUTED'; seq: number; activeJobId: Hex }>) => ({
  packageId: PKG,
  state: 'IN_CUSTODY' as const,
  seq: 1,
  activeJobId: LEG1,
  ...patch,
})

test('the carrier of the last leg may deliver to the beneficiary; an earlier carrier may not', () => {
  assert.equal(legCount(PKG, jobs), 2)
  assert.equal(isFinalDelivery(at({ activeJobId: LEG2 }), jobs), true)
  assert.equal(isFinalDelivery(at({ activeJobId: LEG1 }), jobs), false)
  assert.equal(isFinalDelivery(at({ seq: 0, activeJobId: ZERO_HASH }), jobs), false, 'the warehouse hands over to the winner of leg 1')
  assert.equal(isFinalDelivery(at({ seq: 0, activeJobId: ZERO_HASH }), []), true, 'a package without legs goes straight to the beneficiary')
})

test('the beneficiary sees where its package is: warehouse, on the way, last leg, delivered', () => {
  assert.equal(deliveryStep(at({ seq: 0, activeJobId: ZERO_HASH }), jobs).kind, 'AT_WAREHOUSE')
  const middle = deliveryStep(at({ activeJobId: LEG1 }), jobs)
  assert.deepEqual([middle.kind, middle.leg?.leg, middle.legs], ['IN_TRANSIT', 1, 2])
  assert.equal(deliveryStep(at({ seq: 2, activeJobId: LEG2 }), jobs).kind, 'LAST_LEG')
  assert.equal(deliveryStep(at({ state: 'DELIVERED', seq: 3 }), jobs).kind, 'DELIVERED')
  assert.equal(deliveryStep(at({ state: 'DISPUTED' }), jobs).kind, 'CLOSED')
})

test('against the simulated contract: the beneficiary finds the packages addressed to it', async () => {
  const { mockPhone } = await import('./helpers.ts')
  const { label } = await import('../src/core/test-keys.ts')
  const phone = await mockPhone('carrier')
  const package2 = label('poa-test/package-2')
  const view = await phone.mock.getPackage(package2)
  assert.ok(view)
  assert.ok((await phone.mock.beneficiaryPackages(view.beneficiary)).includes(package2))
  assert.deepEqual(await phone.mock.beneficiaryPackages(phone.signer.address), [], 'a carrier is no beneficiary')

  // Package 2 is still in the warehouse, and its first leg is open.
  const timeline = await phone.api.getPackage(package2)
  const { jobs } = await phone.api.listJobs({})
  assert.equal(deliveryStep(timeline, jobs).kind, 'AT_WAREHOUSE')
  assert.equal(isFinalDelivery(timeline, jobs), false)
})
