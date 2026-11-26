import type { Location as ProtocolLocation } from '@poa/protocol'
import * as Location from 'expo-location'
import { useSyncExternalStore } from 'react'
import { Platform } from 'react-native'
import { toProtocolLocation, type RawReading } from '../core/location.ts'

// Location during a session. A watch keeps the latest reading, so a scan or a photo never waits for
// the GPS: presence nonces expire after 15 seconds. The GPS can fail; the handover continues.

export type LocationStatus = 'idle' | 'searching' | 'ok' | 'denied' | 'error'

type Snapshot = { status: LocationStatus; reading: RawReading | null }

let snapshot: Snapshot = { status: 'idle', reading: null }
let subscription: Location.LocationSubscription | null = null
let users = 0
const listeners = new Set<() => void>()

const set = (next: Partial<Snapshot>) => {
  snapshot = { ...snapshot, ...next }
  for (const listener of listeners) listener()
}

// expo-location uses the fused provider on Android: a reading from a live request is FUSED.
// A last known position can come from any provider and any time: it is UNKNOWN.
const toRaw = (location: Location.LocationObject, provider: RawReading['provider']): RawReading => ({
  latitude: location.coords.latitude,
  longitude: location.coords.longitude,
  accuracy: location.coords.accuracy,
  timestamp: location.timestamp,
  mocked: location.mocked,
  provider,
})

export async function startLocation(): Promise<void> {
  users += 1
  if (subscription !== null || snapshot.status === 'searching') return
  set({ status: 'searching' })
  try {
    const permission = await Location.requestForegroundPermissionsAsync()
    if (permission.status !== 'granted') {
      set({ status: 'denied' })
      return
    }
    const last = await Location.getLastKnownPositionAsync({ maxAge: 120_000 }).catch(() => null)
    if (last !== null && snapshot.reading === null) set({ status: 'ok', reading: toRaw(last, 'unknown') })
    subscription = await Location.watchPositionAsync(
      { accuracy: Location.Accuracy.High, timeInterval: 5_000, distanceInterval: 0 },
      (location) => set({ status: 'ok', reading: toRaw(location, Platform.OS === 'android' ? 'fused' : 'unknown') }),
      () => set({ status: 'error' }),
    )
    if (users === 0) stopLocation()
  } catch {
    set({ status: 'error' })
  }
}

export function stopLocation(): void {
  users = Math.max(0, users - 1)
  if (users === 0 && subscription !== null) {
    subscription.remove()
    subscription = null
    set({ status: 'idle' })
  }
}

/** Latest reading in protocol form, or null when it is missing, stale or without accuracy. */
export const currentLocation = (): ProtocolLocation | null => toProtocolLocation(snapshot.reading, Date.now())

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export const useLocationSnapshot = (): Snapshot => useSyncExternalStore(subscribe, () => snapshot)
