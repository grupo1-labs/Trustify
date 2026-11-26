// The plan of a new package: items with salts, contents root, and the terms of each leg chained by place.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { contentsRoot, hashJson } from '@poa/protocol'
import { parseEther } from 'viem'
import { planPackage, type PackageInput } from '../src/lib/register.ts'

const input: PackageInput = {
  reference: 'PKG-D',
  items: [
    { description: 'Food box, 12 kg', quantity: 6 },
    { description: 'Hygiene kit', quantity: 2 },
  ],
  origin: 'NonGovOrg warehouse · Calle Alfred Nobel, Polígono Guadalhorce, 29004 Málaga',
  stops: ['Puerto Seco de Antequera · Centro Logístico de Andalucía, 29200 Antequera', 'Hospital de Antequera · Avenida Poeta Muñoz Rojas, 29200 Antequera'],
  beneficiary: '0x8c3a263892Fa7b378BB06a2582B7175240AFe43F',
  budgetEth: '0.003',
  stakeEth: '0.001',
  windowSec: 120,
  instructions: 'Keep the boxes dry.',
}

test('a plan chains the legs place by place, and the last leg is the last mile', () => {
  const plan = planPackage(input)
  assert.equal(plan.legs.length, 2)
  assert.deepEqual(plan.legs.map((leg) => [leg.leg, leg.terms.kind, leg.terms.origin.split(' · ')[0], leg.terms.destination.split(' · ')[0]]), [
    [1, 'TRANSPORT', 'NonGovOrg warehouse', 'Puerto Seco de Antequera'],
    [2, 'LAST_MILE', 'Puerto Seco de Antequera', 'Hospital de Antequera'],
  ])
  for (const leg of plan.legs) {
    assert.equal(leg.termsHash, hashJson(leg.terms))
    assert.equal(leg.budgetWei, parseEther('0.003'))
    assert.equal(leg.stakeWei, parseEther('0.001'))
  }
  assert.equal(plan.beneficiary, '0x8c3a263892fa7b378bb06a2582b7175240afe43f')
})

test('the contents root commits to the items and their fresh salts', () => {
  const a = planPackage(input)
  const b = planPackage(input)
  assert.equal(a.contentsRoot, contentsRoot(a.items))
  assert.notEqual(a.packageId, b.packageId)
  assert.notEqual(a.contentsRoot, b.contentsRoot)
  assert.deepEqual(a.items.map((item) => [item.description, item.quantity]), [
    ['Food box, 12 kg', 6],
    ['Hygiene kit', 2],
  ])
})

test('a single leg goes from the origin straight to the last stop', () => {
  const plan = planPackage({ ...input, stops: [input.stops[1]!] })
  assert.equal(plan.legs.length, 1)
  assert.equal(plan.legs[0]!.terms.kind, 'LAST_MILE')
})

test('invalid input is refused with a plain reason', () => {
  assert.throws(() => planPackage({ ...input, items: [] }), /at least one item/)
  assert.throws(() => planPackage({ ...input, items: [{ description: 'Food box', quantity: 0 }] }), /whole number from 1/)
  assert.throws(() => planPackage({ ...input, items: [{ description: ' ', quantity: 1 }] }), /Describe every item/)
  assert.throws(() => planPackage({ ...input, stops: [] }), /at least one stop/)
  assert.throws(() => planPackage({ ...input, stops: ['a', 'b', 'c', 'd'] }), /at most 3 legs/)
  assert.throws(() => planPackage({ ...input, stops: [input.origin] }), /same place/)
  assert.throws(() => planPackage({ ...input, beneficiary: '0x123' }), /wallet address/)
  assert.throws(() => planPackage({ ...input, budgetEth: '0' }), /budget/)
  assert.throws(() => planPackage({ ...input, stakeEth: 'abc' }), /stake/)
  assert.throws(() => planPackage({ ...input, stops: ['x'.repeat(201)] }), /200 characters/)
})

test('an interrupted plan survives a reload with its salts and amounts', async () => {
  const store = new Map<string, string>()
  ;(globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  }
  const { savePending, loadPending, clearPending } = await import('../src/lib/register.ts')
  const plan = planPackage(input)
  savePending(plan)
  assert.deepEqual(loadPending(), plan)
  clearPending()
  assert.equal(loadPending(), null)
})

test('any wallet can be the beneficiary: a checksummed address is stored in lowercase', () => {
  const plan = planPackage({ ...input, beneficiary: ' 0xD5667D8dfD5C84297E8C61B649CDcf3124dea659 ' })
  assert.equal(plan.beneficiary, '0xd5667d8dfd5c84297e8c61b649cdcf3124dea659')
})
