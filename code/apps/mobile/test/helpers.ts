import { readFileSync } from 'node:fs'
import { fileHash } from '@poa/protocol'
import { stringToBytes } from 'viem'
import { createApiClient } from '../src/core/api-client.ts'
import { readConfig } from '../src/core/config.ts'
import { deviceKeyFromSecret, generateDeviceSecret } from '../src/core/device-key.ts'
import { enrolDevice, resolveChainTarget, signIn, uuidV4, uploadPhoto } from '../src/core/flows.ts'
import { createMockBackend, DEFAULT_MOCK_SETTINGS, type MockSettings } from '../src/core/mock/backend.ts'
import { localControls } from '../src/core/mock/controls.ts'
import type { LocalSession } from '../src/core/session-state.ts'
import { testKeySigner } from '../src/core/test-keys.ts'

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`../../../packages/protocol/fixtures/${name}`, import.meta.url), 'utf8'))

export const fixtures = { jobs: fixture('api.jobs.json'), manifestResponse: fixture('api.manifest-response.json') }
export const manifestFixture = () => structuredClone(fixtures.manifestResponse)

export const PEER_DELAY_MS = 1_000
export const BLOCK_MS = 2_000

type World = { backend: ReturnType<typeof createMockBackend>; files: Map<string, Uint8Array>; clock: { t: number }; settings: MockSettings }

function mockWorld(settings: MockSettings, sharedWorld: boolean): World {
  const clock = { t: Date.parse('2026-09-24T10:00:00Z') }
  const files = new Map<string, Uint8Array>()
  const backend = createMockBackend({
    fixtures,
    now: () => clock.t,
    readFile: async (uri) => {
      const bytes = files.get(uri)
      if (bytes === undefined) throw new Error(`no file ${uri}`)
      return bytes
    },
    settings: () => settings,
    peerDelayMs: PEER_DELAY_MS,
    blockMs: BLOCK_MS,
    sharedWorld,
  })
  return { backend, files, clock, settings }
}

/** A phone against the mock API: fake clock, test-key wallet, fresh device key. */
export async function mockPhone(persona: MockSettings['persona'], overrides: Partial<MockSettings> = {}, world?: World) {
  const { backend, files, clock, settings } = world ?? mockWorld({ ...DEFAULT_MOCK_SETTINGS, persona, ...overrides }, false)
  const now = () => clock.t
  let token: string | null = null
  const api = createApiClient({ transport: (request) => backend.handle(request), token: () => token })
  const signer = testKeySigner(persona === 'carrier' ? 'sender' : 'receiver')
  const key = deviceKeyFromSecret(generateDeviceSecret())
  const config = readConfig({ EXPO_PUBLIC_MOCK_API: '1' })

  const target = await resolveChainTarget(api, config, now())
  const auth = await signIn(api, signer, target, now)
  token = auth.token
  await enrolDevice(api, signer, key, target, { platform: 'android', osVersion: '16', appVersion: '0.1.0', model: 'Test phone', connectivity: 'WIFI' }, now())

  let photoCount = 0
  /** Takes a "photo": new bytes, hashed as the app does, then uploaded with signed metadata. */
  async function photo(session: LocalSession, purpose: LocalSession['evidence'][number]['purpose'] = 'HANDOVER') {
    photoCount += 1
    const bytes = stringToBytes(`test photo ${photoCount} of ${session.sessionId} by ${signer.address}`)
    const uri = `file:///test/${signer.address}/${photoCount}.jpg`
    files.set(uri, bytes)
    const evidenceId = uuidV4()
    const captured = { uri, sha256: fileHash(bytes), sizeBytes: bytes.length, capturedAt: now() }
    const { receipt } = await uploadPhoto(api, key, session, captured, evidenceId, null)
    session.evidence.push({ evidenceId, ...captured, purpose, hashMs: 0, receipt, error: null })
    return evidenceId
  }

  return {
    api,
    backend,
    mock: localControls(backend, () => signer.address),
    signer,
    key,
    target,
    auth,
    settings,
    now,
    advance: (ms: number) => {
      clock.t += ms
    },
    photo,
  }
}

/** Two phones against one shared mock world, as with scripts/mock-server.ts: nobody is simulated between them. */
export async function twoPhones() {
  const world = mockWorld({ ...DEFAULT_MOCK_SETTINGS }, true)
  const carrier = await mockPhone('carrier', {}, world)
  const distributor = await mockPhone('distributor', {}, world)
  return { carrier, distributor }
}
