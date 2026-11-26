import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { test } from 'node:test'
import { fileHash } from '@poa/protocol'
import { openFile, sealFile } from '../src/evidence.ts'

const masterKey = randomBytes(32)
const photo = new TextEncoder().encode('photo: four food boxes and two hygiene kits')
const sha256 = fileHash(photo)

test('a sealed file opens with the master key and its hash', () => {
  const sealed = sealFile(photo, sha256, masterKey)
  assert.notDeepEqual(new Uint8Array(sealed.ciphertext.subarray(12, 12 + photo.length)), photo)
  assert.deepEqual(new Uint8Array(openFile(sealed, sha256, masterKey)), photo)
})

test('each file gets its own data key', () => {
  const [a, b] = [sealFile(photo, sha256, masterKey), sealFile(photo, sha256, masterKey)]
  assert.notDeepEqual(a.wrappedKey, b.wrappedKey)
  assert.notDeepEqual(a.ciphertext, b.ciphertext)
})

test('a changed byte, another master key or another file hash does not open', () => {
  const sealed = sealFile(photo, sha256, masterKey)
  const flipped = Buffer.from(sealed.ciphertext)
  flipped[20] ^= 1
  assert.throws(() => openFile({ ...sealed, ciphertext: flipped }, sha256, masterKey))
  assert.throws(() => openFile(sealed, sha256, randomBytes(32)))
  assert.throws(() => openFile(sealed, fileHash(new Uint8Array([1])), masterKey))
})

test('deleting the wrapped key makes the file unreadable (crypto-shredding)', () => {
  const sealed = sealFile(photo, sha256, masterKey)
  assert.throws(() => openFile({ ...sealed, wrappedKey: randomBytes(sealed.wrappedKey.length) }, sha256, masterKey))
})
