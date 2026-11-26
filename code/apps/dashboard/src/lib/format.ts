import { formatEther } from 'viem'

/** "0.0035 ETH". Trims trailing zeros and keeps at most 5 decimals. */
export function eth(wei: string | bigint | null | undefined, unit = true): string {
  if (wei === null || wei === undefined) return '—'
  const value = formatEther(BigInt(wei))
  const [whole, fraction = ''] = value.split('.')
  const trimmed = fraction.slice(0, 5).replace(/0+$/, '')
  return `${whole}${trimmed ? `.${trimmed}` : ''}${unit ? ' ETH' : ''}`
}

export const ethNumber = (wei: string | bigint) => Number(formatEther(BigInt(wei)))

export const short = (value: string, head = 4, tail = 4) => (value.length <= head + tail + 2 ? value : `${value.slice(0, head + 2)}…${value.slice(-tail)}`)

const dateTime = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
const dateOnly = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
const timeOnly = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' })

export const when = (sec: number) => dateTime.format(new Date(sec * 1000))
export const day = (sec: number) => dateOnly.format(new Date(sec * 1000))
export const clock = (ms: number) => timeOnly.format(new Date(ms))

/** "20 s ago", "5 min ago", "3 h ago", "2 days ago". */
export function ago(ms: number, now = Date.now()): string {
  const seconds = Math.max(0, Math.round((now - ms) / 1000))
  if (seconds < 60) return `${seconds} s ago`
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.round(minutes / 60)
  if (hours < 48) return `${hours} h ago`
  return `${Math.round(hours / 24)} days ago`
}

/** "in 23 h", "in 5 min", "ended". */
export function until(sec: number, now = Date.now()): string {
  const seconds = Math.round(sec - now / 1000)
  if (seconds <= 0) return 'ended'
  if (seconds < 3600) return `in ${Math.max(1, Math.round(seconds / 60))} min`
  if (seconds < 48 * 3600) return `in ${Math.round(seconds / 3600)} h`
  return `in ${Math.round(seconds / 86400)} days`
}

export const bytes = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`)

/** 1e-7 degrees to "36.7213° N, 4.4214° W". */
export function coordinates(latE7: number, lonE7: number): string {
  const lat = latE7 / 1e7
  const lon = lonE7 / 1e7
  return `${Math.abs(lat).toFixed(4)}° ${lat >= 0 ? 'N' : 'S'}, ${Math.abs(lon).toFixed(4)}° ${lon >= 0 ? 'E' : 'W'}`
}
