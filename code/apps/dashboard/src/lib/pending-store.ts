// The events of the receipts of this browser's transactions, kept until the index has them (pending.ts).
// Kept for 15 minutes in localStorage, so that a reload in that time still shows them.
import type { StoredEvent } from '@poa/protocol'
import { useSyncExternalStore } from 'react'
import type { Hex } from 'viem'

const STORE = 'poa.dashboard.pending-events'
const TTL_MS = 15 * 60_000

/** packageId: the package of the event, read from the chain when the event names only a job. */
type Entry = { event: StoredEvent; packageId: Hex | null; at: number }
export type PendingSnapshot = { events: StoredEvent[]; packageIds: Array<Hex | null> }

function load(): Entry[] {
  try {
    const entries = JSON.parse(localStorage.getItem(STORE) ?? '[]') as Entry[]
    return entries.filter((entry) => Date.now() - entry.at < TTL_MS)
  } catch {
    return []
  }
}

let entries = load()
const snapshotOf = (list: Entry[]): PendingSnapshot => ({ events: list.map((entry) => entry.event), packageIds: list.map((entry) => entry.packageId ?? null) })
let snapshot = snapshotOf(entries)
const listeners = new Set<() => void>()

export function addPendingEvents(added: Array<{ event: StoredEvent; packageId: Hex | null }>) {
  if (added.length === 0) return
  const now = Date.now()
  entries = [...entries.filter((entry) => now - entry.at < TTL_MS), ...added.map((item) => ({ ...item, at: now }))]
  snapshot = snapshotOf(entries)
  try {
    localStorage.setItem(STORE, JSON.stringify(entries))
  } catch {
    // Storage can be blocked: the events then last until the next reload.
  }
  for (const listener of listeners) listener()
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** The pending events of this browser and their packages. The merge drops the ones that the index already has. */
export const usePending = (): PendingSnapshot => useSyncExternalStore(subscribe, () => snapshot)

export const usePendingEvents = (): StoredEvent[] => usePending().events
