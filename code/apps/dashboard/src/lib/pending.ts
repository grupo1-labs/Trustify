// Events of the dashboard's own transactions, before the index has them. The receipt is on-chain (1 block); the
// indexer waits for 5. The page applies them with the indexer's own derivation, so nothing here is guessed.
// Pure, so that the merge has tests; the store that the receipts fill is pending-store.ts.
import type { Overview, PackageDetail, PackageSummary, StoredEvent } from '@poa/protocol'
import { buildIndex, detail as deriveDetail, overviewOf } from '@poa/protocol/derive'
import type { Hex } from 'viem'

const key = (event: StoredEvent) => `${event.txHash}:${event.logIndex}`

export type Merged = {
  detail: PackageDetail | null
  /** The events of this package that only the receipts hold. Empty once the index has them. */
  confirming: StoredEvent[]
}

/**
 * The package with the pending events that the index does not have yet. An event is confirmed when the index
 * holds it, or when the index synced past its block: from then on the index is the truth, also after a reorg.
 * `indexed` is null while the index does not know the package: a package just registered derives from the
 * receipts alone.
 */
export function withPending(indexed: PackageDetail | null, packageId: Hex, pending: readonly StoredEvent[], syncedBlock: number | null, nowSec: number): Merged {
  const known = new Set((indexed?.activity ?? []).map(key))
  const fresh = pending.filter((event) => !known.has(key(event)) && (syncedBlock === null || event.blockNumber > syncedBlock))
  if (fresh.length === 0) return { detail: indexed, confirming: [] }

  const index = buildIndex([...(indexed?.activity ?? []), ...fresh])
  const pkg = index.packages.get(packageId)
  if (!pkg) return { detail: indexed, confirming: [] }
  const confirming = pkg.events.filter((event) => !known.has(key(event)))
  if (confirming.length === 0) return { detail: indexed, confirming: [] }

  const merged = deriveDetail(pkg, index, nowSec)
  if (!indexed) return { detail: merged, confirming }
  // A withdrawal of a payout is an account event outside the package: keep the index's view of those alerts.
  const alerts = [...merged.summary.alerts.filter((alert) => alert.kind !== 'PAYOUT_DEFERRED'), ...indexed.summary.alerts.filter((alert) => alert.kind === 'PAYOUT_DEFERRED')]
  return { detail: { ...merged, summary: { ...merged.summary, alerts } }, confirming }
}

/**
 * The overview after this browser's receipts. The re-derived rows replace the index rows of their packages; a
 * package that the index does not know yet is added if `listed` accepts it. Totals and alerts count the rows
 * that `counted` accepts (the overview never counts withdrawn packages).
 */
export function patchOverview(
  rows: readonly PackageSummary[],
  fresh: readonly PackageSummary[],
  listed: (row: PackageSummary) => boolean,
  counted: (row: PackageSummary) => boolean,
): { rows: PackageSummary[]; overview: Overview } {
  const byId = new Map(fresh.map((row) => [row.packageId, row]))
  const known = new Set(rows.map((row) => row.packageId))
  const patched = [...rows.map((row) => byId.get(row.packageId) ?? row), ...fresh.filter((row) => !known.has(row.packageId) && listed(row))].sort(
    (a, b) => b.registeredAtSec - a.registeredAtSec,
  )
  return { rows: patched, overview: overviewOf(patched.filter(counted)) }
}
