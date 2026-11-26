import { File } from 'expo-file-system'
import type { Address } from 'viem'
import { createApiClient, type Transport } from '../core/api-client.ts'
import type { AppConfig } from '../core/config.ts'
import { createMockBackend, type MockSettings } from '../core/mock/backend.ts'
import { localControls, remoteControls, type MockControls } from '../core/mock/controls.ts'
import { readBytes } from './files.ts'
import { fixtures } from './fixtures.ts'

// Real HTTP transport, the SIMULATED API inside the app (EXPO_PUBLIC_MOCK_API=1), or the SIMULATED API
// server on the laptop (EXPO_PUBLIC_MOCK_API=server). All go through the same typed client, so every
// response is parsed with its protocol schema in every mode.

function fetchTransport(baseUrl: string, extraHeaders: () => Record<string, string>): Transport {
  return async (request) => {
    const query =
      request.query === null || Object.keys(request.query).length === 0
        ? ''
        : `?${Object.entries(request.query)
            .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
            .join('&')}`
    const headers: Record<string, string> = { Accept: 'application/json', ...extraHeaders(), ...request.headers }
    let body: string | FormData | undefined
    if (request.multipart !== null) {
      const form = new FormData()
      for (const [key, value] of Object.entries(request.multipart.fields)) form.append(key, value)
      // expo/fetch (the global fetch of Expo SDK 57) rejects React Native's { uri } parts. An expo-file-system
      // File implements Blob: fetch sends its original bytes.
      form.append('file', new File(request.multipart.file.uri) as unknown as Blob, request.multipart.file.name)
      body = form
    } else if (request.json !== undefined) {
      headers['Content-Type'] = 'application/json'
      body = JSON.stringify(request.json)
    }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), request.multipart === null ? 30_000 : 120_000)
    try {
      const response = await fetch(`${baseUrl}${request.path}${query}`, { method: request.method, headers, body, signal: controller.signal })
      const text = await response.text()
      let parsed: unknown = null
      try {
        parsed = text === '' ? null : JSON.parse(text)
      } catch {
        parsed = { notJson: text.slice(0, 200) }
      }
      return { status: response.status, body: parsed }
    } finally {
      clearTimeout(timer)
    }
  }
}

export type Session = { token: () => string | null; account: () => Address | null; mockSettings: () => MockSettings }

export function createApi(config: AppConfig, session: Session): { api: ReturnType<typeof createApiClient>; mock: MockControls | null } {
  const bearer = (): Record<string, string> => {
    const token = session.token()
    return token === null ? {} : { Authorization: `Bearer ${token}` }
  }
  if (config.mockServer) {
    // The shared mock server reads the persona and the mock settings of the phone from these headers.
    const mockHeaders = () => ({ 'X-Mock-Persona': session.mockSettings().persona, 'X-Mock-Settings': JSON.stringify(session.mockSettings()) })
    return {
      api: createApiClient({ transport: fetchTransport(config.apiUrl, mockHeaders), token: session.token }),
      mock: remoteControls(config.apiUrl, () => ({ ...mockHeaders(), ...bearer() })),
    }
  }
  if (!config.mockApi) return { api: createApiClient({ transport: fetchTransport(config.apiUrl, () => ({})), token: session.token }), mock: null }
  const backend = createMockBackend({ fixtures, now: Date.now, readFile: readBytes, settings: session.mockSettings })
  // A short delay keeps the loading states visible, as with a real network.
  const transport: Transport = async (request) => {
    await new Promise((resolve) => setTimeout(resolve, 120))
    return backend.handle(request)
  }
  const me = () => {
    const account = session.account()
    if (account === null) throw new Error('Sign in first.')
    return account
  }
  return { api: createApiClient({ transport, token: session.token }), mock: localControls(backend, me) }
}
