import { useEffect, useMemo } from 'react'
import { describeError } from '../core/api-client.ts'
import { myAuctions, unseenNotices, type MyAuction } from '../core/auction-outcome.ts'
import { api, getChain } from './services.ts'
import { getState, setState, useAppState } from './store.ts'

// One reader for the outcomes of the bids of this account: the tabs show a count, the screens the details.

let running: Promise<void> | null = null

/** Reads every job from the API and the bid events of this account from the contract. */
export function refreshAuctions(): Promise<void> {
  running ??= (async () => {
    const me = getState().auth?.address
    if (me === undefined) return
    const isNgo = getState().auth?.roles.includes('NGO') ?? false
    const [jobs, history, warehouse, addressed] = await Promise.allSettled([
      api.listJobs({}),
      (async () => getChain().bidHistory(me))(),
      (async () => getChain().warehousePackages(me))(),
      (async () => getChain().beneficiaryPackages(me))(),
    ])
    const previous = getState().auctions
    const jobNgos =
      isNgo && jobs.status === 'fulfilled'
        ? await getChain()
            .jobNgos(jobs.value.jobs.map((j) => j.jobId))
            .then((value) => ({ value, error: null }))
            .catch((e: unknown) => ({ value: previous?.jobNgos ?? {}, error: `Job owners: ${describeError(e)}` }))
        : { value: previous?.jobNgos ?? {}, error: null }
    const errors = [
      jobs.status === 'rejected' ? `Jobs: ${describeError(jobs.reason)}` : null,
      history.status === 'rejected' ? `Bid events: ${describeError(history.reason)}` : null,
      warehouse.status === 'rejected' ? `Warehouse packages: ${describeError(warehouse.reason)}` : null,
      addressed.status === 'rejected' ? `Packages for you: ${describeError(addressed.reason)}` : null,
      jobNgos.error,
    ].filter((e) => e !== null)
    // The account may have signed out while the reads ran.
    if (getState().auth?.address !== me) return
    setState({
      auctions: {
        jobs: jobs.status === 'fulfilled' ? jobs.value.jobs : (previous?.jobs ?? []),
        history: history.status === 'fulfilled' ? history.value : (previous?.history ?? null),
        jobNgos: jobNgos.value,
        warehousePackages: warehouse.status === 'fulfilled' ? warehouse.value : (previous?.warehousePackages ?? []),
        beneficiaryPackages: addressed.status === 'fulfilled' ? addressed.value : (previous?.beneficiaryPackages ?? []),
        error: errors.length === 0 ? null : errors.join(' '),
        at: Date.now(),
      },
    })
  })().finally(() => {
    running = null
  })
  return running
}

/** Reads now, then every `intervalMs` while the component stays mounted and the account is signed in. */
export function useAuctionPoller(signedIn: boolean, intervalMs = 30_000) {
  useEffect(() => {
    if (!signedIn) return undefined
    void refreshAuctions()
    const timer = setInterval(() => void refreshAuctions(), intervalMs)
    return () => clearInterval(timer)
  }, [signedIn, intervalMs])
}

/** Marks the outbid and not-won outcomes of `list` as seen: the tab count drops to zero. */
export function markNoticesSeen(list: MyAuction[]) {
  const fresh = unseenNotices(list, getState().seenNotices)
  if (fresh.length > 0) setState((s) => ({ seenNotices: [...s.seenNotices, ...fresh].slice(-200) }))
}

/** Every auction this account bid on, with its outcome, from the last read and the bids of this phone. */
export function useMyAuctions(): { list: MyAuction[]; unseen: string[]; error: string | null; loaded: boolean } {
  const me = useAppState((s) => s.auth?.address)
  const view = useAppState((s) => s.auctions)
  const bids = useAppState((s) => s.bids)
  const seen = useAppState((s) => s.seenNotices)
  return useMemo(() => {
    const list = myAuctions(view?.jobs ?? [], me, view?.history ?? null, bids)
    return { list, unseen: unseenNotices(list, seen), error: view?.error ?? null, loaded: view !== null }
  }, [me, view, bids, seen])
}
