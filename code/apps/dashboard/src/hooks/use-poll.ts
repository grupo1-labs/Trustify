import { useCallback, useEffect, useRef, useState } from 'react'

/** Loads now and every `ms`. Keeps the last good value while a refresh fails. */
export function usePoll<T>(load: () => Promise<T>, ms: number, deps: readonly unknown[]) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<Error | null>(null)
  const [loading, setLoading] = useState(true)
  const loader = useRef(load)
  loader.current = load

  const refresh = useCallback(async () => {
    try {
      const value = await loader.current()
      setData(value)
      setError(null)
    } catch (caught) {
      setError(caught as Error)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    setLoading(true)
    void refresh()
    const timer = setInterval(() => void refresh(), ms)
    return () => clearInterval(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)

  return { data, error, loading, refresh }
}

/** Re-renders every `ms`, for "20 s ago" labels. */
export function useNow(ms = 1000) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), ms)
    return () => clearInterval(timer)
  }, [ms])
  return now
}
