import type { IndexerStatus, Overview, PackageSummary } from '@poa/protocol'
import { useState } from 'react'
import type { Hex } from 'viem'
import { Attention } from '@/components/app/attention'
import { Kpis } from '@/components/app/kpis'
import { Money } from '@/components/app/money'
import { NewPackage } from '@/components/app/new-package'
import { PackagesTable, type DateRange } from '@/components/app/packages-table'
import { usePoll } from '@/hooks/use-poll'
import { useWithdrawals } from '@/hooks/use-withdrawals'
import { patchOverview, withPending } from '@/lib/pending'
import { usePending } from '@/lib/pending-store'
import { profile } from '@/lib/config'
import { ago } from '@/lib/format'
import { indexer } from '@/lib/indexer'

export function OverviewPage({ status }: { status: IndexerStatus | null }) {
  const [range, setRange] = useState<DateRange>({})
  const [showWithdrawn, setShowWithdrawn] = useState(false)
  const { withdrawn, loaded } = useWithdrawals()
  // Withdrawn packages never count in the totals or the attention list. The table shows them on request.
  const hidden = [...withdrawn.keys()].sort()
  const filter = { ngo: profile.address, from: range.from, to: range.to, exclude: hidden }
  const key = [status?.syncedBlock, status?.events, range.from, range.to, loaded, hidden.join(), showWithdrawn]
  // Wait for the withdrawals, so that a withdrawn package does not show for a moment.
  const pending = <T,>() => new Promise<T>(() => {})
  const overview = usePoll(() => (loaded ? indexer.overview(filter) : pending<Overview>()), 15_000, key)
  const packages = usePoll(() => (loaded ? indexer.packages(showWithdrawn ? { ...filter, exclude: [] } : filter) : pending<PackageSummary[]>()), 15_000, key)

  // This browser's own transactions show at once: their packages are derived again from the receipts.
  const receipts = usePending()
  const syncedBlock = status?.syncedBlock ?? null
  const touched = [...new Set(receipts.packageIds.filter((id, i): id is Hex => id !== null && (syncedBlock === null || receipts.events[i]!.blockNumber > syncedBlock)))]
  const fresh = usePoll(
    async () => {
      const now = Math.floor(Date.now() / 1000)
      const merged = await Promise.all(touched.map(async (id) => withPending(await indexer.package(id).catch(() => null), id, receipts.events, syncedBlock, now).detail?.summary))
      return merged.filter((row) => row !== undefined)
    },
    15_000,
    [touched.join(), syncedBlock, receipts.events.length],
  )
  const inRange = (row: PackageSummary) => (range.from === undefined || row.registeredAtSec >= range.from) && (range.to === undefined || row.registeredAtSec <= range.to)
  const patched =
    touched.length > 0 && fresh.data && packages.data
      ? patchOverview(
          packages.data,
          fresh.data,
          (row) => row.ngo === profile.address && inRange(row) && (showWithdrawn || !withdrawn.has(row.packageId)),
          (row) => !withdrawn.has(row.packageId),
        )
      : null
  const rows = patched?.rows ?? packages.data
  const totals = patched?.overview ?? overview.data
  const last = rows?.reduce((max, row) => Math.max(max, row.lastActivitySec), 0)

  return (
    <div className="space-y-6">
      <section className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="flex flex-col gap-1">
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Aid packages</h1>
          <p className="text-sm text-muted-foreground">
            From the warehouse to the beneficiary. Every number comes from the {profile.name} events on Sepolia
            {last ? ` · last activity ${ago(last * 1000)}` : ''}.
          </p>
        </div>
        <NewPackage />
      </section>
      {(overview.error || packages.error) && (
        <div role="alert" className="rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive-foreground">
          The indexer does not answer. Start it with <code className="font-mono">pnpm --filter @poa/indexer start</code>. {(overview.error ?? packages.error)?.message}
        </div>
      )}
      <Attention alerts={totals?.attention ?? null} loading={overview.loading} />
      <div className="grid gap-6 xl:grid-cols-2">
        <div>
          <Kpis totals={totals?.totals ?? null} />
        </div>
        <div>
          <Money totals={totals?.totals ?? null} />
        </div>
      </div>
      <PackagesTable
        rows={rows}
        loading={packages.loading}
        range={range}
        onRange={setRange}
        withdrawn={withdrawn}
        showWithdrawn={showWithdrawn}
        onShowWithdrawn={setShowWithdrawn}
      />
    </div>
  )
}
