import { Location } from '@poa/protocol'

// Location readings in the protocol form: 1e-7 degrees, whole metres, milliseconds, no floats.

/** A reading as the platform returns it (expo-location on Android). */
export type RawReading = {
  latitude: number
  longitude: number
  /** Metres. Null when the provider gives no accuracy. */
  accuracy: number | null
  /** Milliseconds since the epoch. */
  timestamp: number
  /** Android marks readings from a mock location app. */
  mocked?: boolean
  /** 'fused' when the fused provider answered a current-position request; 'unknown' otherwise. */
  provider: 'fused' | 'unknown'
}

/** Older readings do not describe the place of a scan or a photo. */
export const MAX_READING_AGE_MS = 120_000

/**
 * Converts a reading to the protocol Location. Returns null when the reading is missing, too old,
 * or has no accuracy: the handover continues with the mutual QR code.
 */
export function toProtocolLocation(reading: RawReading | null, nowMs: number): Location | null {
  if (reading === null) return null
  if (reading.accuracy === null || !Number.isFinite(reading.accuracy) || reading.accuracy < 0) return null
  if (!Number.isFinite(reading.latitude) || !Number.isFinite(reading.longitude)) return null
  const observedAt = Math.round(reading.timestamp)
  if (nowMs - observedAt > MAX_READING_AGE_MS) return null
  const parsed = Location.safeParse({
    latE7: Math.round(reading.latitude * 1e7),
    lonE7: Math.round(reading.longitude * 1e7),
    accuracyM: Math.round(reading.accuracy),
    source: reading.provider === 'fused' ? 'FUSED' : 'UNKNOWN',
    observedAt,
    mocked: reading.mocked === true,
  })
  return parsed.success ? parsed.data : null
}

/** Haversine distance in whole metres between two protocol locations. */
export function distanceM(a: Location, b: Location): number {
  const rad = (e7: number) => (e7 / 1e7) * (Math.PI / 180)
  const dLat = rad(b.latE7 - a.latE7)
  const dLon = rad(b.lonE7 - a.lonE7)
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.latE7)) * Math.cos(rad(b.latE7)) * Math.sin(dLon / 2) ** 2
  return Math.round(2 * 6_371_000 * Math.asin(Math.min(1, Math.sqrt(h))))
}
