import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { CustodyManifest, type CustodyManifest as Manifest } from '@poa/protocol'
import { manifestViolations, sessionCounts } from '../src/manifest.ts'

const fixture: Manifest = CustodyManifest.parse(
  JSON.parse(readFileSync(new URL('../../../packages/protocol/fixtures/manifest.exception.json', import.meta.url), 'utf8')),
)
const onChainRoot = fixture.package.contentsRootBefore

/** A copy of the fixture with one change. */
const changed = (edit: (manifest: Manifest) => void) => {
  const copy = structuredClone(fixture)
  edit(copy)
  return copy
}

test('the fixture manifest satisfies every invariant', async () => {
  assert.deepEqual(await manifestViolations(fixture, onChainRoot), [])
})

test('each broken invariant is reported', async () => {
  const cases: Array<[string, Manifest, RegExp]> = [
    ['received quantities', changed((m) => void (m.contents[1]!.receivedQuantity = 1)), /contentsRootAfter/],
    ['declared quantities', changed((m) => void (m.contents[0]!.declaredQuantity = 6)), /contentsRootBefore/],
    ['a clean outcome with a new baseline', changed((m) => void (m.transfer.outcome = 'ACCEPTED')), /baseline/],
    ['a rejection on an exception', changed((m) => void (m.rejection = { reasonClass: 'OTHER', description: '', evidenceIds: [] })), /rejection/],
    ['no sender position on an exception', changed((m) => void (m.senderPosition = null)), /senderPosition/],
    ['a missing storage receipt', changed((m) => void m.storage.receipts.pop()), /receipt/],
    ['evidence of another session', changed((m) => void (m.evidence.items[0]!.metadata.sessionId = '00000000-0000-4000-8000-000000000099')), /session/],
    ['an evidence root that does not match', changed((m) => void (m.evidence.root = m.package.contentsRootAfter)), /evidence root/],
    ['a device signature that does not verify', changed((m) => void (m.proximity.signals[0]!.statement.scannedAt += 1)), /signature/],
    ['a certificate signed by nobody in the manifest', changed((m) => void (m.participants[0]!.certificate.platform = 'ios')), /certificate/],
  ]
  for (const [name, manifest, expected] of cases) {
    const violations = await manifestViolations(manifest, onChainRoot)
    assert.ok(violations.some((v) => expected.test(v)), `${name}: ${violations.join('; ') || 'no violation'}`)
  }
  assert.ok((await manifestViolations(fixture, fixture.package.contentsRootAfter)).some((v) => /contract/.test(v)))
})

test('session counts come from the log of calls', () => {
  const call = (route: string, status: number, code?: string) => ({ route, status, code })
  assert.deepEqual(
    sessionCounts([
      call('presence', 410, 'EXPIRED'),
      call('presence', 200),
      call('evidence', 422, 'HASH_MISMATCH'),
      call('evidence', 422, 'HASH_MISMATCH'),
      call('evidence', 200),
      call('decision', 200),
    ]),
    { errors: 3, interruptions: 1, retries: 2 },
  )
})
