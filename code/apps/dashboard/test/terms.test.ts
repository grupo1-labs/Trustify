// Where each leg goes: terms from the API, checked against the on-chain termsHash, or the seed labels.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { TERMS_SCHEMA, hashJson, type JobTerms } from '@poa/protocol'
import type { Hex } from 'viem'
import { legTerms } from '../src/lib/terms.ts'

const terms: JobTerms = {
  schema: TERMS_SCHEMA,
  kind: 'TRANSPORT',
  origin: 'NonGovOrg warehouse, Málaga',
  destination: 'Vélez-Málaga depot',
  instructions: 'Keep the boxes dry.',
}
const JOB = `0x${'01'.repeat(32)}` as Hex
const OTHER = `0x${'02'.repeat(32)}` as Hex
const leg = { leg: 1, jobId: JOB, termsHash: hashJson(terms) }

test('API terms that hash to the on-chain termsHash are verified', () => {
  const result = legTerms([leg], [{ jobId: JOB, terms }], [])
  assert.deepEqual(result.get(JOB), { origin: terms.origin, destination: terms.destination, kind: 'TRANSPORT', instructions: terms.instructions, source: 'verified' })
})

test('API terms that differ from the on-chain termsHash are a mismatch: the chain wins', () => {
  const changed = { ...terms, destination: 'Somewhere else' }
  const result = legTerms([leg], [{ jobId: JOB, terms: changed }], ['NonGovOrg warehouse, Málaga → Vélez-Málaga depot'])
  assert.equal(result.get(JOB)?.source, 'mismatch')
  assert.equal(result.get(JOB)?.destination, 'Somewhere else')
})

test('without API terms, the seed label of the leg is used and marked as a label', () => {
  const result = legTerms([leg, { leg: 2, jobId: OTHER, termsHash: hashJson(terms) }], [], ['A → B', 'B → Family #12'])
  assert.deepEqual(result.get(JOB), { origin: 'A', destination: 'B', kind: null, instructions: null, source: 'label' })
  assert.equal(result.get(OTHER)?.destination, 'Family #12')
})

test('without terms or labels a leg has no route', () => {
  assert.equal(legTerms([leg], [], []).has(JOB), false)
  assert.equal(legTerms([leg], [{ jobId: OTHER, terms }], ['no arrow here']).has(JOB), false)
})
