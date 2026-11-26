import type { PackageWithdrawal } from '@poa/protocol'
import { useEffect, useMemo } from 'react'
import type { Hex } from 'viem'
import { api } from '@/lib/api'
import { WITHDRAWN_EVENT } from '@/lib/registration'
import { usePoll } from './use-poll'

/** The packages that their NGO withdrew, from the API. Empty while the API does not answer: nothing is hidden. */
export function useWithdrawals(): { withdrawn: ReadonlyMap<Hex, PackageWithdrawal>; loaded: boolean } {
  const { data, refresh, loading } = usePoll(() => api.withdrawals(), 15_000, [])
  useEffect(() => {
    const reload = () => void refresh()
    window.addEventListener(WITHDRAWN_EVENT, reload)
    return () => window.removeEventListener(WITHDRAWN_EVENT, reload)
  }, [refresh])
  const withdrawn = useMemo(() => new Map((data ?? []).map((row) => [row.packageId, row] as const)), [data])
  return { withdrawn, loaded: !loading }
}
