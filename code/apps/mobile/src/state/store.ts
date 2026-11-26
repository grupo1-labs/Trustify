import type { JobSummary } from '@poa/protocol'
import { useSyncExternalStore } from 'react'
import type { Address, Hex } from 'viem'
import type { BidHistory } from '../core/auction-outcome.ts'
import type { ChainTarget } from '../core/flows.ts'
import { DEFAULT_MOCK_SETTINGS, type MockSettings } from '../core/mock/backend.ts'
import type { LocalSession } from '../core/session-state.ts'
import { config } from '../platform/env.ts'
import { loadJson, loadSecret, removeSecret, saveJson, saveSecret } from '../platform/storage.ts'

// App state. Persisted, so that a session survives the trip to MetaMask, the background and a restart.
// In mock mode the simulated API restarts empty with the app, so sign-in and sessions are not restored.

export type Auth = { token: string; expiresAt: number; address: Address; orgId: Hex | null; roles: string[] }

export type LocalBid = {
  jobId: Hex
  amountWei: string
  stakeWei: string
  txHash: Hex
  status: 'pending' | 'confirmed' | 'reverted'
  errorName: string | null
  at: number
}

export type AuctionView = {
  jobs: JobSummary[]
  /** Null until the first event read succeeds. A failed read keeps the last one. */
  history: BidHistory | null
  /** NGO accounts only: the NGO of each job, to mark its own auctions. */
  jobNgos: Record<Hex, Address>
  /** Packages this account registered as their first custodian: its warehouse. */
  warehousePackages: Hex[]
  /** Packages whose beneficiary is this account. */
  beneficiaryPackages: Hex[]
  error: string | null
  at: number
}

export type AppState = {
  hydrated: boolean
  auth: Auth | null
  target: ChainTarget | null
  /** API server time minus phone time, from GET /health: countdowns of QR nonces use server time. */
  serverOffsetMs: number
  /** Device enrolled for this participant account. */
  device: { deviceId: Hex; participant: Address } | null
  /** The API refused the device record: the device screen says why it asks for a new certificate. */
  deviceRejected: boolean
  sessions: Record<string, LocalSession>
  bids: LocalBid[]
  /** Every job and the bid events of this account, read every few seconds while the tabs are open. */
  auctions: AuctionView | null
  /** Outbid and not-won outcomes the bidder saw on the Payouts tab (keys of noticeKey). */
  seenNotices: string[]
  /** Packages this phone has looked at: the warehouse holds packages without a job. */
  packages: Hex[]
  mock: MockSettings
}

const STATE_KEY = config.mockApi ? 'poa.mock-state.v1' : 'poa.state.v1'
const AUTH_KEY = 'poa.auth.v1'

let state: AppState = {
  hydrated: false,
  auth: null,
  target: null,
  serverOffsetMs: 0,
  device: null,
  deviceRejected: false,
  sessions: {},
  bids: [],
  auctions: null,
  seenNotices: [],
  packages: [],
  mock: DEFAULT_MOCK_SETTINGS,
}

const listeners = new Set<() => void>()
let saveTimer: ReturnType<typeof setTimeout> | null = null

function persist() {
  if (saveTimer !== null) clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    const { hydrated: _, auth, ...rest } = state
    void saveJson(STATE_KEY, rest)
    if (!config.mockApi || config.mockServer) void (auth === null ? removeSecret(AUTH_KEY) : saveSecret(AUTH_KEY, JSON.stringify(auth)))
  }, 250)
}

export const getState = () => state

export function setState(update: Partial<AppState> | ((current: AppState) => Partial<AppState>)) {
  state = { ...state, ...(typeof update === 'function' ? update(state) : update) }
  for (const listener of listeners) listener()
  if (state.hydrated) persist()
}

export function updateSession(sessionId: string, update: Partial<LocalSession> | ((current: LocalSession) => Partial<LocalSession>)) {
  setState((current) => {
    const session = current.sessions[sessionId]
    if (session === undefined) return {}
    const patch = typeof update === 'function' ? update(session) : update
    return { sessions: { ...current.sessions, [sessionId]: { ...session, ...patch } } }
  })
}

export function rememberPackage(packageId: Hex) {
  setState((current) => (current.packages.includes(packageId) ? {} : { packages: [packageId, ...current.packages].slice(0, 20) }))
}

export async function hydrate() {
  const saved = await loadJson<Omit<AppState, 'hydrated' | 'auth'>>(STATE_KEY)
  let auth: Auth | null = null
  if (!config.mockApi || config.mockServer) {
    const text = await loadSecret(AUTH_KEY)
    auth = text === null ? null : (JSON.parse(text) as Auth)
    if (auth !== null && auth.expiresAt <= Date.now()) auth = null
  }
  const restored: Partial<Omit<AppState, 'hydrated' | 'auth'>> = saved ?? {}
  // A sign-in for another contract (the app was built for a new deployment): sign in and certify the device again.
  if (config.contract !== null && restored.target != null && restored.target.contract.toLowerCase() !== config.contract) {
    auth = null
    Object.assign(restored, { target: null, device: null, sessions: {}, bids: [], auctions: null, seenNotices: [] })
  }
  setState({
    ...restored,
    // A device record belongs to a sign-in: after an expired one, the next sign-in certifies the device again.
    ...(auth === null ? { device: null } : {}),
    // The in-app mock restarts empty; the mock server and the real API keep their state.
    ...(config.mockApi && !config.mockServer ? { target: null, device: null, sessions: {}, bids: [], auctions: null, seenNotices: [] } : {}),
    mock: { ...DEFAULT_MOCK_SETTINGS, ...(saved?.mock ?? {}) },
    auth,
    hydrated: true,
  })
}

export function signOut() {
  setState({ auth: null, target: null, device: null, sessions: {}, bids: [], auctions: null, seenNotices: [] })
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Reads one field of the state. The selector must return a stored value, not a new object. */
export const useAppState = <T>(selector: (s: AppState) => T): T => useSyncExternalStore(subscribe, () => selector(state))
