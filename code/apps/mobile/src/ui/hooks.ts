import { useFocusEffect } from 'expo-router'
import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiRequestError, describeError } from '../core/api-client.ts'
import { signOut } from '../state/store.ts'

/** Current time, refreshed every `intervalMs`. */
export function useNow(intervalMs = 1_000): number {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs)
    return () => clearInterval(timer)
  }, [intervalMs])
  return now
}

/** Loads data when the screen is focused and, with an interval, polls while it stays focused. */
export function usePoll<T>(load: () => Promise<T>, intervalMs: number | null, deps: readonly unknown[] = []) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const loadRef = useRef(load)
  loadRef.current = load

  const refresh = useCallback(async () => {
    setLoading(true)
    try {
      setData(await loadRef.current())
      setError(null)
    } catch (e) {
      // An expired token, or a restarted mock server: sign in again.
      if (e instanceof ApiRequestError && e.status === 401 && e.code !== 'CLIENT') signOut()
      setError(describeError(e))
    } finally {
      setLoading(false)
    }
  }, [])

  useFocusEffect(
    useCallback(() => {
      void refresh()
      if (intervalMs === null) return undefined
      const timer = setInterval(() => void refresh(), intervalMs)
      return () => clearInterval(timer)
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [refresh, intervalMs, ...deps]),
  )

  return { data, error, loading, refresh, setData }
}
