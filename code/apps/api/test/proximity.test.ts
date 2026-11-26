import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { CustodyManifest, type Location, type PresenceSignal } from '@poa/protocol'
import { THRESHOLDS, distanceM, locationStatus, proximity, proximityLevel } from '../src/proximity.ts'

const fixture = CustodyManifest.parse(
  JSON.parse(readFileSync(new URL('../../../packages/protocol/fixtures/manifest.exception.json', import.meta.url), 'utf8')),
)

const at = (latE7: number, fields: Partial<Location> = {}): Location => ({
  latE7,
  lonE7: -44_214_000,
  accuracyM: 10,
  source: 'FUSED',
  observedAt: 1_000_000,
  mocked: false,
  ...fields,
})
const reading = (location: Location | null, scannedAt = 1_000_000) => ({ location, scannedAt })

test('distance is the haversine distance in whole metres', () => {
  assert.equal(distanceM(at(367_213_000), at(367_213_000)), 0)
  // 0.0009 degrees of latitude on a sphere of 6 371 008.8 m is 100.08 m.
  assert.equal(distanceM(at(367_213_000), at(367_222_000)), 100)
  assert.equal(distanceM(at(0, { lonE7: 0 }), at(0, { lonE7: 10_000_000 })), 111_195)
})

test('two recent, accurate, real readings within 100 m are CONSISTENT', () => {
  assert.deepEqual(locationStatus(reading(at(367_213_000)), reading(at(367_213_900))), { status: 'CONSISTENT', distanceM: 10 })
})

test('a missing, inaccurate, mock or stale reading makes the location UNAVAILABLE', () => {
  const good = reading(at(367_213_000))
  for (const bad of [
    reading(null),
    reading(at(367_213_000, { accuracyM: THRESHOLDS.maxAccuracyM + 1 })),
    reading(at(367_213_000, { mocked: true })),
    reading(at(367_213_000), 1_000_000 + 60_001),
  ]) {
    assert.deepEqual(locationStatus(good, bad), { status: 'UNAVAILABLE', distanceM: null })
    assert.deepEqual(locationStatus(bad, good), { status: 'UNAVAILABLE', distanceM: null })
  }
})

test('two accurate readings farther apart than 100 m are INCONSISTENT', () => {
  assert.deepEqual(locationStatus(reading(at(367_213_000)), reading(at(367_300_000))), { status: 'INCONSISTENT', distanceM: 967 })
})

test('the proximity level follows the rule of the architecture', () => {
  const scan = (scannerRole: 'SENDER' | 'RECEIVER', method: 'QR' | 'NFC' = 'QR') =>
    ({ statement: { scannerRole, method } }) as PresenceSignal
  const cases: Array<[PresenceSignal[], 'CONSISTENT' | 'UNAVAILABLE' | 'INCONSISTENT', string]> = [
    [[], 'CONSISTENT', 'PL0'],
    [[scan('RECEIVER')], 'UNAVAILABLE', 'PL1'],
    [[scan('RECEIVER')], 'INCONSISTENT', 'PL1'],
    [[scan('RECEIVER')], 'CONSISTENT', 'PL2'],
    [[scan('RECEIVER'), scan('SENDER')], 'UNAVAILABLE', 'PL2'],
    [[scan('RECEIVER'), scan('SENDER')], 'INCONSISTENT', 'PL2'],
    [[scan('RECEIVER'), scan('SENDER')], 'CONSISTENT', 'PL3'],
    [[scan('RECEIVER', 'NFC')], 'UNAVAILABLE', 'PL3'],
  ]
  for (const [signals, status, level] of cases) assert.equal(proximityLevel(signals, status), level, `${level} ${status}`)
})

test('the fixture manifest reaches the level and location status that it records', () => {
  const computed = proximity(fixture.proximity.signals)
  assert.equal(computed.level, fixture.proximity.level)
  assert.equal(computed.locationStatus, fixture.proximity.locationStatus)
  assert.deepEqual(computed.thresholds, fixture.proximity.thresholds)
})
