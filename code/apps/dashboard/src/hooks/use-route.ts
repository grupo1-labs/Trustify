import { useEffect, useState } from 'react'
import type { Hex } from 'viem'

// Hash routes: #/ · #/packages/<id> · #/packages/<id>/handovers/<seq> · #/pitch[/<n>|/end] · #/presenter
export type Route =
  | { page: 'overview' }
  | { page: 'package'; packageId: Hex; seq: number | null }
  | { page: 'pitch'; slide: number | 'end' }
  | { page: 'presenter' }

export function parseRoute(hash: string): Route {
  const pitch = /^#\/pitch(?:\/(\d+|end))?\/?$/.exec(hash)
  if (pitch) return { page: 'pitch', slide: pitch[1] === 'end' ? 'end' : pitch[1] ? Math.max(0, Number(pitch[1]) - 1) : 0 }
  if (hash === '#/presenter') return { page: 'presenter' }
  const match = /^#\/packages\/(0x[0-9a-fA-F]{64})(?:\/handovers\/(\d+))?/.exec(hash)
  if (match) return { page: 'package', packageId: match[1]!.toLowerCase() as Hex, seq: match[2] ? Number(match[2]) : null }
  return { page: 'overview' }
}

export const href = {
  overview: () => '#/',
  package: (packageId: string) => `#/packages/${packageId}`,
  handover: (packageId: string, seq: number) => `#/packages/${packageId}/handovers/${seq}`,
  /** Slides are 0-based in code and 1-based in the address. */
  pitch: (slide: number) => `#/pitch/${slide + 1}`,
  pitchEnd: () => '#/pitch/end',
  presenter: () => '#/presenter',
}

export function navigate(to: string) {
  if (window.location.hash !== to) window.location.hash = to
}

export function useRoute(): Route {
  const [route, setRoute] = useState(() => parseRoute(window.location.hash))
  useEffect(() => {
    const onChange = () => {
      setRoute(parseRoute(window.location.hash))
    }
    window.addEventListener('hashchange', onChange)
    return () => window.removeEventListener('hashchange', onChange)
  }, [])
  return route
}
