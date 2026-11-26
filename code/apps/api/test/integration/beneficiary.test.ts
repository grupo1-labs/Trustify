// After changeBeneficiary on-chain, the API's copy of the beneficiary follows the chain. The copy gives the role at sign-in.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { ApiError, ROLES, SyncBeneficiaryResponse } from '@poa/protocol'
import { eq } from 'drizzle-orm'
import type { Address, Hex } from 'viem'
import { packages } from '../../src/db/schema.ts'
import { call, label, packageView, scenario, type Scenario } from './support.ts'

let s: Scenario
let ngo: Address
const code = (payload: string) => ApiError.parse(JSON.parse(payload)).error.code
const sync = (packageId: Hex, who = s.sender) => call(s, who, 'POST', `/packages/${packageId}/beneficiary`)

before(async () => {
  s = await scenario()
  ngo = s.sender.address
  s.state.roles = [[ROLES.NGO, ngo]]
})
after(() => s.drop())

test('the NGO syncs the beneficiary that it changed on-chain; the API copy follows the chain', async () => {
  const packageId = label('package/changed')
  const previous = '0x00000000000000000000000000000000000000c1' as Address
  const next = '0x00000000000000000000000000000000000000c2' as Address
  await s.database.db.insert(packages).values({ packageId, beneficiary: previous })
  s.state.packages![packageId] = packageView({ custodian: ngo, seq: 0n, beneficiary: next })

  const response = await sync(packageId)
  assert.equal(response.statusCode, 200, response.payload)
  assert.deepEqual(SyncBeneficiaryResponse.parse(response.json()), { packageId, beneficiary: next })
  const [row] = await s.database.db.select().from(packages).where(eq(packages.packageId, packageId))
  assert.equal(row?.beneficiary, next)
})

test('only an NGO syncs, and only a package that exists on-chain', async () => {
  const packageId = label('package/other')
  s.state.packages![packageId] = packageView({ custodian: ngo, seq: 0n, beneficiary: s.beneficiary.address })
  const stranger = await sync(packageId, s.receiver)
  assert.equal(stranger.statusCode, 403, stranger.payload)
  assert.equal(code(stranger.payload), 'FORBIDDEN')

  const missing = await sync(label('package/none'))
  assert.equal(missing.statusCode, 404, missing.payload)
  assert.equal(code(missing.payload), 'NOT_FOUND')
})
