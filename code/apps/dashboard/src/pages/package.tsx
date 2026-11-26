import type { IndexerStatus } from '@poa/protocol'
import { ArrowLeft, Ban, Boxes, Coins, Landmark, LoaderCircle, Snowflake, Undo2 } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import type { Hex } from 'viem'
import { Activity } from '@/components/app/activity'
import { HandoverDrawer } from '@/components/app/handover'
import { ICONS, TONE } from '@/components/app/icons'
import { CopyButton, TxLink } from '@/components/app/links'
import { RoutePanel } from '@/components/app/route'
import { BeneficiaryAction } from '@/components/app/beneficiary-action'
import { PackageActions } from '@/components/app/package-actions'
import { PublishAgain } from '@/components/app/publish-again'
import { StatusBadge, ToneBadge } from '@/components/app/status'
import { Alert, AlertDescription, AlertTitle } from '@/components/reui/alert'
import { Skeleton } from '@/components/ui/skeleton'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useSession } from '@/hooks/use-session'
import { useWithdrawals } from '@/hooks/use-withdrawals'
import { withPending } from '@/lib/pending'
import { usePendingEvents } from '@/lib/pending-store'
import { canPublishAgain } from '@/lib/changes'
import { loadBundle } from '@/lib/checks'
import { usePoll } from '@/hooks/use-poll'
import { href, navigate } from '@/hooks/use-route'
import { STATUS, describeAlert } from '@/lib/describe'
import { eth, when } from '@/lib/format'
import { packageLabel } from '@/lib/labels'
import { indexer } from '@/lib/indexer'
import { cn } from '@/lib/utils'

function Stat({ label, value, icon: Icon, className, testId, wide }: { label: string; value: string; icon: typeof Coins; className?: string; testId?: string; wide?: boolean }) {
  return (
    <div className={cn('flex min-w-0 items-center gap-3 rounded-xl border bg-card px-3.5 py-2.5 shadow-xs', wide && 'col-span-2 sm:col-span-3 lg:col-span-1')} data-testid={testId}>
      <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted/70">
        <Icon className={cn('size-4', className)} />
      </span>
      <div className="min-w-0 leading-tight">
        <div className="text-xs text-muted-foreground">{label}</div>
        <div className="truncate text-sm font-medium tabular" title={value}>{value}</div>
      </div>
    </div>
  )
}

/** After sign-in: the items that the current custodian answers for, from the last manifest. */
function useBaseline(packageId: Hex, seq: number | undefined): string | null {
  const { session } = useSession()
  const [baseline, setBaseline] = useState<string | null>(null)
  useEffect(() => {
    setBaseline(null)
    if (!session) return
    let cancelled = false
    loadBundle(packageId, session.token)
      .then((bundle) => {
        const last = [...bundle.links].reverse().find((link) => link.manifest.transfer.outcome !== 'REJECTED')
        if (!last || cancelled) return
        setBaseline(
          last.manifest.contents
            .map((item) => (item.receivedQuantity !== item.declaredQuantity ? `${item.receivedQuantity} of ${item.declaredQuantity} × ${item.description}` : `${item.receivedQuantity} × ${item.description}`))
            .join(' · '),
        )
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [packageId, session, seq])
  return baseline
}

export function PackagePage({ packageId, seq, status }: { packageId: Hex; seq: number | null; status: IndexerStatus | null }) {
  const { data, error, loading } = usePoll(() => indexer.package(packageId), 15_000, [packageId, status?.syncedBlock, status?.events])
  // After a navigation the poll still holds the previous package until the new one loads: never show it here.
  const indexed = data?.summary.packageId === packageId ? data : null
  // This browser's own transactions show at once, from their receipts, until the index confirms them.
  const pending = usePendingEvents()
  const syncedBlock = status?.syncedBlock ?? null
  const { detail, confirming } = useMemo(() => withPending(indexed, packageId, pending, syncedBlock, Math.floor(Date.now() / 1000)), [indexed, packageId, pending, syncedBlock])
  const label = packageLabel(packageId)
  const baseline = useBaseline(packageId, detail?.summary.seq)
  const { withdrawn } = useWithdrawals()
  const withdrawal = withdrawn.get(packageId) ?? null

  if (!detail) {
    return (
      <div className="space-y-6">
        <a href={href.overview()} className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft className="size-4" /> Packages
        </a>
        {error && !loading ? (
          <Alert variant="info" data-testid="waiting-for-index">
            <LoaderCircle className="animate-spin" />
            <AlertTitle>Waiting for the index</AlertTitle>
            <AlertDescription>
              The index has no package {packageId.slice(0, 10)}… yet. A new package appears after 5 confirmations, about a minute. This page keeps checking.
            </AlertDescription>
          </Alert>
        ) : (
          <>
            <Skeleton className="h-10 w-72" />
            <Skeleton className="h-56 w-full" />
            <Skeleton className="h-96 w-full" />
          </>
        )}
      </div>
    )
  }

  const { summary } = detail
  // A withdrawn package needs no action: only a critical alert (a frozen stake) stays.
  const alerts = summary.alerts.filter((alert) => (withdrawal ? alert.severity === 'critical' : alert.severity !== 'info'))
  const replacement = withdrawal?.replacedBy ? packageLabel(withdrawal.replacedBy) : null
  return (
    <div className="space-y-6">
      <a href={href.overview()} className="inline-flex items-center gap-1.5 text-sm text-muted-foreground transition hover:text-foreground" data-testid="back">
        <ArrowLeft className="size-4" /> Packages
      </a>
      <section className="space-y-5">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl" data-testid="package-title">
              {label.name}
              <span className="text-muted-foreground"> · {label.known ? label.destination : 'Test run'}</span>
            </h1>
            {withdrawal ? (
              <ToneBadge tone="neutral" icon="rejected" size="xl">
                Withdrawn
              </ToneBadge>
            ) : (
              <StatusBadge status={summary.status} alert={alerts.length > 0} size="xl" />
            )}
            {confirming.length > 0 && (
              <Tooltip>
                <TooltipTrigger render={<span className="inline-flex items-center gap-1.5 rounded-full border bg-card px-2.5 py-1 text-xs text-muted-foreground" data-testid="confirming" />}>
                  <LoaderCircle className="size-3.5 animate-spin" /> Confirming {confirming.length} {confirming.length === 1 ? 'event' : 'events'}
                </TooltipTrigger>
                <TooltipContent className="max-w-64">
                  Your transaction is on-chain. The page shows its events now; the index confirms them after 5 blocks, about a minute.
                </TooltipContent>
              </Tooltip>
            )}
            <div className="ml-auto flex flex-wrap gap-2">
              {withdrawal === null && <BeneficiaryAction detail={detail} />}
              <PackageActions detail={detail} withdrawn={withdrawal !== null} />
            </div>
          </div>
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
            <span>{STATUS[summary.status].hint}</span>
            <span className="inline-flex items-center gap-1 font-mono text-xs">
              {packageId.slice(0, 10)}…{packageId.slice(-6)} <CopyButton value={packageId} label="Copy package id" />
            </span>
            <span>
              Registered {when(summary.registeredAtSec)} <TxLink hash={summary.registeredTx} />
            </span>
          </p>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-[2fr_1fr_1fr_1fr_1fr]">
          <Stat wide label={baseline ? 'Contents now' : 'Contents at registration'} value={baseline ?? (label.contents.length ? label.contents.join(' · ') : 'Sign in to see the contents')} icon={Boxes} className="text-primary" testId="stat-contents" />
          <Stat label="Budget" value={eth(summary.budgetWei)} icon={Landmark} className="text-money-escrow" />
          <Stat label="Paid" value={eth(summary.paidWei)} icon={Coins} className="text-money-paid" testId="stat-paid" />
          <Stat label="Frozen" value={eth(summary.frozenWei)} icon={Snowflake} className="text-money-frozen" testId="stat-frozen" />
          <Stat label="Returned" value={eth(summary.returnedWei)} icon={Undo2} className="text-money-returned" testId="stat-returned" />
        </div>
      </section>

      {withdrawal && (
        <Alert variant="info" data-testid="package-withdrawn">
          <Ban />
          <AlertTitle>{withdrawal.replacedBy ? `Replaced by ${replacement!.name}` : 'Withdrawn by the NGO'}</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center gap-x-3">
            {withdrawal.replacedBy ? 'This package had wrong data. The NGO registered a corrected package on ' : 'The NGO withdrew this package on '}
            {when(Math.floor(withdrawal.withdrawnAt / 1000))}. The chain keeps it and its events; the overview hides it.
            {withdrawal.replacedBy && (
              <a className="font-medium text-foreground underline-offset-4 hover:underline" href={href.package(withdrawal.replacedBy)} data-testid="open-replacement">
                Open {replacement!.name}
              </a>
            )}
          </AlertDescription>
        </Alert>
      )}

      {alerts.map((alert, i) => {
        const text = describeAlert(alert)
        const Icon = ICONS[text.icon]
        const free = alert.kind === 'AUCTION_EXPIRED' ? detail.legs.find((leg) => leg.jobId === alert.jobId && canPublishAgain(detail, leg)) : undefined
        return (
          <Alert key={i} variant={text.tone === 'destructive' ? 'destructive' : 'warning'} data-testid="package-alert">
            <Icon className={TONE[text.tone].text} />
            <AlertTitle>{text.title}</AlertTitle>
            <AlertDescription className="flex flex-wrap items-center gap-x-3">
              {text.detail}
              {alert.seq && (
                <a className="font-medium text-foreground underline-offset-4 hover:underline" href={href.handover(packageId, alert.seq)}>
                  Open handover #{alert.seq}
                </a>
              )}
              {free && (
                <span className="basis-full pt-2">
                  <PublishAgain packageId={packageId} leg={free} />
                </span>
              )}
            </AlertDescription>
          </Alert>
        )
      })}

      <RoutePanel key={detail.summary.packageId} detail={detail} locked={withdrawal !== null} />
      <Activity detail={detail} confirming={confirming} />
      <HandoverDrawer detail={detail} seq={seq} onClose={() => navigate(href.package(packageId))} />
    </div>
  )
}
