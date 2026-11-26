import { useCallback, useEffect, useRef, useState } from 'react'
import { href, navigate, type Route } from '@/hooks/use-route'
import { resolveSlide } from './script'

// The deck window and the presenter window talk over a BroadcastChannel (same browser, same origin).
// The pitch clock lives in localStorage, so it survives the switch from the slides to the dashboard.

export type PitchState = { phase: 'slides'; slide: number } | { phase: 'demo' }
type Message =
  | { type: 'state'; state: PitchState; startedAt: number | null }
  | { type: 'hello' }
  | { type: 'goto'; slide: number }
  | { type: 'demo' }
  | { type: 'reset' }

const CHANNEL = 'poa.pitch'
const CLOCK_KEY = 'poa.pitch.startedAt'

function openChannel(): BroadcastChannel | null {
  try {
    return new BroadcastChannel(CHANNEL)
  } catch {
    return null
  }
}

export function readClock(): number | null {
  try {
    const value = Number(localStorage.getItem(CLOCK_KEY))
    return Number.isFinite(value) && value > 0 ? value : null
  } catch {
    return null
  }
}

/** Starts the clock once. Later calls keep the first start. */
export function startClock() {
  if (readClock() !== null) return
  try {
    localStorage.setItem(CLOCK_KEY, String(Date.now()))
  } catch {
    // Storage can be blocked: the timer then stays at 0:00.
  }
}

export function resetClock() {
  try {
    localStorage.removeItem(CLOCK_KEY)
  } catch {
    // Storage can be blocked.
  }
}

export function stateOf(route: Route): PitchState {
  return route.page === 'pitch' ? { phase: 'slides', slide: resolveSlide(route.slide) } : { phase: 'demo' }
}

/** Runs in the window that shows the slides and the dashboard. Reports where it is, and obeys the presenter window. */
export function usePitchHost(route: Route) {
  const channel = useRef<BroadcastChannel | null>(null)
  const state = stateOf(route)
  const key = state.phase === 'slides' ? `slides:${state.slide}` : 'demo'
  const latest = useRef(state)
  latest.current = state

  const publish = useCallback(() => {
    channel.current?.postMessage({ type: 'state', state: latest.current, startedAt: readClock() } satisfies Message)
  }, [])

  useEffect(() => {
    const opened = openChannel()
    channel.current = opened
    if (!opened) return
    opened.onmessage = (event: MessageEvent<Message>) => {
      const message = event.data
      if (message.type === 'hello') publish()
      else if (message.type === 'goto') {
        startClock()
        navigate(href.pitch(message.slide))
      } else if (message.type === 'demo') navigate(href.overview())
      else if (message.type === 'reset') {
        resetClock()
        publish()
      }
    }
    return () => {
      opened.close()
      channel.current = null
    }
  }, [publish])

  useEffect(publish, [key, publish])
  return publish
}

/** Runs in the presenter window. */
export function usePitchRemote() {
  const channel = useRef<BroadcastChannel | null>(null)
  const [state, setState] = useState<PitchState | null>(null)
  const [startedAt, setStartedAt] = useState<number | null>(readClock)

  useEffect(() => {
    const opened = openChannel()
    channel.current = opened
    if (!opened) return
    opened.onmessage = (event: MessageEvent<Message>) => {
      if (event.data.type !== 'state') return
      setState(event.data.state)
      setStartedAt(event.data.startedAt)
    }
    opened.postMessage({ type: 'hello' } satisfies Message)
    return () => {
      opened.close()
      channel.current = null
    }
  }, [])

  // The deck window can reset the clock by itself: localStorage tells the other windows.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === CLOCK_KEY) setStartedAt(readClock())
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])

  const send = useCallback((message: Exclude<Message, { type: 'state' | 'hello' }>) => channel.current?.postMessage(message), [])
  return { state, startedAt, send }
}

export function clockText(ms: number) {
  const total = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}
