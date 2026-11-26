import type { LOCATION_STATUSES, Location, PROXIMITY_LEVELS, PresenceSignal } from '@poa/protocol'

type LocationStatus = (typeof LOCATION_STATUSES)[number]
type ProximityLevel = (typeof PROXIMITY_LEVELS)[number]

/** Defaults of the architecture. The manifest records the values in use. */
export const THRESHOLDS = { maxAccuracyM: 50, maxDistanceM: 100 }
/** A reading is recent when the device observed it at most 60 s before or after the scan (same device clock). */
const MAX_READING_AGE_MS = 60_000
const EARTH_RADIUS_M = 6_371_008.8

const radians = (e7: number) => (e7 / 1e7) * (Math.PI / 180)

/** Haversine distance in whole metres between two readings (coordinates in 1e-7 degrees). */
export function distanceM(a: Location, b: Location): number {
  const dLat = radians(b.latE7 - a.latE7)
  const dLon = radians(b.lonE7 - a.lonE7)
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(radians(a.latE7)) * Math.cos(radians(b.latE7)) * Math.sin(dLon / 2) ** 2
  return Math.round(2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(h)))
}

type Reading = { location: Location | null; scannedAt: number }

const usable = ({ location, scannedAt }: Reading, thresholds: typeof THRESHOLDS): boolean =>
  location !== null &&
  !location.mocked &&
  location.accuracyM <= thresholds.maxAccuracyM &&
  Math.abs(scannedAt - location.observedAt) <= MAX_READING_AGE_MS

/** CONSISTENT, UNAVAILABLE or INCONSISTENT, from the latest reading of each phone. Location never blocks. */
export function locationStatus(
  sender: Reading,
  receiver: Reading,
  thresholds = THRESHOLDS,
): { status: LocationStatus; distanceM: number | null } {
  if (!usable(sender, thresholds) || !usable(receiver, thresholds)) return { status: 'UNAVAILABLE', distanceM: null }
  const distance = distanceM(sender.location!, receiver.location!)
  return { status: distance <= thresholds.maxDistanceM ? 'CONSISTENT' : 'INCONSISTENT', distanceM: distance }
}

/** PL1: one-way QR. PL2: mutual QR, or one-way QR with CONSISTENT location. PL3: NFC, or mutual QR with CONSISTENT location. */
export function proximityLevel(signals: Pick<PresenceSignal, 'statement'>[], status: LocationStatus): ProximityLevel {
  const consistent = status === 'CONSISTENT'
  const qrBy = new Set(signals.filter((s) => s.statement.method === 'QR').map((s) => s.statement.scannerRole))
  const mutual = qrBy.has('SENDER') && qrBy.has('RECEIVER')
  if (signals.some((s) => s.statement.method === 'NFC') || (mutual && consistent)) return 'PL3'
  if (mutual || (qrBy.size > 0 && consistent)) return 'PL2'
  return qrBy.size > 0 ? 'PL1' : 'PL0'
}

const latestReading = (signals: PresenceSignal[], role: 'SENDER' | 'RECEIVER'): Reading => {
  const last = signals.filter((s) => s.statement.scannerRole === role).at(-1)
  return { location: last?.statement.location ?? null, scannedAt: last?.statement.scannedAt ?? 0 }
}

/** The proximity block of the manifest, from the accepted presence signals in the order they arrived. */
export function proximity(signals: PresenceSignal[]) {
  const location = locationStatus(latestReading(signals, 'SENDER'), latestReading(signals, 'RECEIVER'))
  return {
    level: proximityLevel(signals, location.status),
    signals,
    locationStatus: location.status,
    distanceM: location.distanceM,
    thresholds: THRESHOLDS,
  }
}

export const LEVELS = ['PL0', 'PL1', 'PL2', 'PL3'] as const
/** The default policy of the architecture. */
export const REQUIRED_LEVEL: ProximityLevel = 'PL2'
export const reaches = (level: ProximityLevel, required = REQUIRED_LEVEL) => LEVELS.indexOf(level) >= LEVELS.indexOf(required)
