import { formatEther } from 'viem'

// Display helpers. Amounts stay in wei (bigint or decimal string) until they reach the screen.

export function formatEth(wei: bigint | string | null | undefined, maxDecimals = 6): string {
  if (wei === null || wei === undefined) return '—'
  const text = formatEther(typeof wei === 'bigint' ? wei : BigInt(wei))
  const [whole, fraction = ''] = text.split('.')
  const trimmed = fraction.slice(0, maxDecimals).replace(/0+$/, '')
  return `${trimmed === '' ? whole : `${whole}.${trimmed}`} ETH`
}

export const shortHex = (hex: string | null | undefined, head = 6, tail = 4): string =>
  hex === null || hex === undefined ? '—' : hex.length <= head + tail + 2 ? hex : `${hex.slice(0, head + 2)}…${hex.slice(-tail)}`

/** "2 h 05 min", "4 min 10 s", "45 s" or "ended". */
export function timeLeft(seconds: number): string {
  if (seconds <= 0) return 'ended'
  const s = Math.floor(seconds)
  const days = Math.floor(s / 86_400)
  const hours = Math.floor((s % 86_400) / 3_600)
  const minutes = Math.floor((s % 3_600) / 60)
  const rest = s % 60
  if (days > 0) return `${days} d ${hours} h`
  if (hours > 0) return `${hours} h ${String(minutes).padStart(2, '0')} min`
  if (minutes > 0) return `${minutes} min ${String(rest).padStart(2, '0')} s`
  return `${rest} s`
}

const pad = (n: number) => String(n).padStart(2, '0')

/** Local date and time, "2026-09-24 17:05". */
export function formatTime(ms: number): string {
  const d = new Date(ms)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export const OUTCOME_LABELS = {
  ACCEPTED: 'Accepted',
  REJECTED: 'Rejected',
  ACCEPTED_WITH_EXCEPTION: 'Accepted with exception',
  INCIDENT_REPORTED: 'Incident reported',
} as const

export const REASON_LABELS = {
  MISSING: 'Missing items',
  DAMAGED: 'Damaged items',
  TAMPERED: 'Tampered package',
  SUBSTITUTED: 'Substituted items',
  OTHER: 'Other',
} as const

export const PROXIMITY_LABELS: Record<string, string> = {
  PL0: 'PL0 · no proximity signal',
  PL1: 'PL1 · one-way QR scan',
  PL2: 'PL2 · mutual QR scan, or one scan with consistent location',
  PL3: 'PL3 · mutual QR scan with consistent location, or NFC',
}

export const LOCATION_LABELS: Record<string, string> = {
  CONSISTENT: 'Consistent: two accurate readings close together',
  UNAVAILABLE: 'Unavailable: a reading is missing, inaccurate or mocked (does not block)',
  INCONSISTENT: 'Inconsistent: accurate readings far apart (auditors see a conflict)',
}
