import assert from 'node:assert/strict'
import { test } from 'node:test'
import { keccak256, stringToBytes } from 'viem'
import { ADJECTIVES, NOUNS, packageName } from '../src/names.ts'

// Readable package names: stable, two words and a number, and different for most ids.

test('a package id always gives the same readable name', () => {
  const id = keccak256(stringToBytes('poa-test/package-2'))
  assert.equal(packageName(id), packageName(id))
  assert.match(packageName(id), /^[A-Z][a-z]+ [A-Z][a-z]+ [1-9][0-9]$/)
  assert.equal(packageName(`0x${'00'.repeat(32)}`), 'Amber Badger 10')
})

test('the word lists have 64 distinct words each, and no word is in both', () => {
  assert.equal(new Set(ADJECTIVES).size, 64)
  assert.equal(new Set(NOUNS).size, 64)
  assert.deepEqual(
    ADJECTIVES.filter((a) => (NOUNS as readonly string[]).includes(a)),
    [],
  )
})

test('1000 package ids give almost 1000 names', () => {
  const names = new Set(Array.from({ length: 1000 }, (_, i) => packageName(keccak256(stringToBytes(`package-${i}`)))))
  assert.ok(names.size >= 995, `${names.size} distinct names`)
})
