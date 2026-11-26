import { packageName, type JobSummary } from '@poa/protocol'
import { router, useFocusEffect } from 'expo-router'
import { useCallback, useMemo, useState } from 'react'
import { Pressable } from 'react-native'
import { describeError } from '../../core/api-client.ts'
import { txUrl } from '../../core/config.ts'
import { formatEth, shortHex } from '../../core/format.ts'
import { jobMoney, totalMoney } from '../../core/ngo.ts'
import { markNoticesSeen, refreshAuctions, useMyAuctions } from '../../state/auctions.ts'
import { api, config, getChain } from '../../state/services.ts'
import { useAppState } from '../../state/store.ts'
import { outcomeBadge } from '../../ui/bid-status.ts'
import { usePoll } from '../../ui/hooks.ts'
import { Badge, Button, Card, ErrorNotice, ExternalLink, Loading, Row, Screen, T, type Tone } from '../../ui/kit.tsx'
import { MockNotice } from '../../ui/mode.tsx'
import { RefundLines } from '../../ui/outcome.tsx'

const GROUPS: { title: string; states: JobSummary['state'][]; tone: Tone; explain: (job: JobSummary) => string }[] = [
  {
    title: 'Paid',
    states: ['COMPLETED'],
    tone: 'ok',
    explain: (j) => `Bid ${formatEth(j.rewardWei)} + stake ${formatEth(j.requiredStakeWei)} paid in the handover transaction.`,
  },
  {
    title: 'Frozen: the arbiter decides',
    states: ['DISPUTED', 'ABANDONED', 'OVERDUE'],
    tone: 'bad',
    explain: (j) => `${formatEth(j.frozenWei)} frozen. The arbiter splits it between you and the NGO.`,
  },
  { title: 'Resolved', states: ['RESOLVED'], tone: 'neutral', explain: () => 'The arbiter decided. The split was paid by the contract.' },
  {
    title: 'In progress',
    states: ['IN_PROGRESS', 'AWAITING_VERIFICATION'],
    tone: 'info',
    explain: (j) => `A clean handover to the next custodian pays ${formatEth(BigInt(j.rewardWei ?? '0') + BigInt(j.requiredStakeWei))}.`,
  },
  {
    title: 'Won, waiting for pickup',
    states: ['AWARDED'],
    tone: 'info',
    explain: (j) => `Stake ${formatEth(j.requiredStakeWei)} held. Receive the package to start the leg.`,
  },
  {
    title: 'Leading bids',
    states: ['OPEN'],
    tone: 'info',
    explain: (j) => `Stake ${formatEth(j.requiredStakeWei)} held while your bid ${formatEth(j.rewardWei)} leads.`,
  },
]

export default function PayoutsScreen() {
  const me = useAppState((s) => s.auth?.address)
  const isNgo = useAppState((s) => s.auth?.roles.includes('NGO') ?? false)
  const view = useAppState((s) => s.auctions)
  const [withdrawal, setWithdrawal] = useState<{ hash: string; done: boolean } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const jobs = usePoll(() => api.listJobs({ mine: 'true' }), 15_000)
  const claimable = usePoll(async () => (me === undefined ? 0n : getChain().claimable(me)), 30_000, [me])
  const auctions = useMyAuctions()
  // NGO accounts: the auctions they created, from getJob().ngo.
  const ngoJobs = useMemo(
    () => (me === undefined || view === null ? [] : view.jobs.filter((j) => view.jobNgos[j.jobId] === me.toLowerCase())),
    [me, view],
  )
  const ngoTotal = totalMoney(ngoJobs)
  const returned = useMemo(() => auctions.list.filter((a) => a.outcome.kind === 'OUTBID' || a.outcome.kind === 'LOST'), [auctions.list])

  // Opening this tab shows every outbid and not-won auction: the count on the tab icon drops to zero.
  useFocusEffect(
    useCallback(() => {
      markNoticesSeen(returned)
    }, [returned]),
  )

  async function withdraw() {
    setBusy(true)
    setError(null)
    try {
      const hash = await getChain().withdraw()
      setWithdrawal({ hash, done: false })
      await getChain().waitForReceipt(hash)
      setWithdrawal({ hash, done: true })
      await Promise.all([claimable.refresh(), refreshAuctions()])
    } catch (e) {
      setError(describeError(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Screen refreshing={jobs.loading} onRefresh={() => void Promise.all([jobs.refresh(), claimable.refresh(), refreshAuctions()])}>
      <MockNotice />
      <Card title="Claimable balance">
        <T small muted>
          Payouts go in the handover transaction. A returned stake goes in the transaction of the lower bid. When a transfer fails, the amount waits
          here until you withdraw it.
        </T>
        <Row label="Claimable" value={claimable.data === null ? (claimable.error ?? '…') : formatEth(claimable.data)} />
        {claimable.data !== null && claimable.data > 0n ? <Button label="Withdraw" onPress={() => void withdraw()} busy={busy} /> : null}
        {withdrawal !== null ? (
          <ExternalLink
            url={config.mockApi ? null : txUrl(config, withdrawal.hash)}
            label={`${withdrawal.done ? 'Withdrawn in' : 'Withdrawal pending:'} ${shortHex(withdrawal.hash)}`}
          />
        ) : null}
        <ErrorNotice error={error} />
      </Card>
      {isNgo ? (
        <Card title="Your auctions: where the budget is" right={<Badge label={String(ngoJobs.length)} />}>
          <T small muted>
            In escrow: waits for the auction or the handover. Paid: winning bids of settled legs. Frozen: waits for the arbiter. Returned: back to your
            account.
          </T>
          <Row label="In escrow" value={formatEth(ngoTotal.escrowWei)} />
          <Row label="Paid to carriers" value={formatEth(ngoTotal.paidWei)} />
          <Row label="Frozen" value={formatEth(ngoTotal.frozenWei)} tone={ngoTotal.frozenWei > 0n ? 'bad' : undefined} />
          <Row label="Returned to you" value={formatEth(ngoTotal.returnedWei)} />
          {ngoTotal.arbiterSplit ? (
            <T small muted>
              The arbiter split some frozen amounts. The dashboard shows each split.
            </T>
          ) : null}
          {ngoJobs.map((job) => {
            const money = jobMoney(job)
            const where = [
              money.escrowWei > 0n ? `${formatEth(money.escrowWei)} in escrow` : null,
              money.paidWei > 0n ? `${formatEth(money.paidWei)} paid` : null,
              money.frozenWei > 0n ? `${formatEth(money.frozenWei)} frozen` : null,
              money.returnedWei > 0n ? `${formatEth(money.returnedWei)} returned` : null,
            ].filter((part) => part !== null)
            return (
              <Pressable key={job.jobId} onPress={() => router.push(`/auction/${job.jobId}`)} accessibilityRole="button">
                <T bold>
                  {packageName(job.packageId)} · Leg {job.leg}: {job.terms.origin} → {job.terms.destination}
                </T>
                <T small muted>
                  {job.state} · budget {formatEth(job.budgetWei)} · {where.length > 0 ? where.join(', ') : 'nothing moved yet'}
                </T>
              </Pressable>
            )
          })}
        </Card>
      ) : null}
      <ErrorNotice error={jobs.error} stale={jobs.data !== null} />
      {jobs.data === null && jobs.error === null ? <Loading label="Loading your jobs" /> : null}
      {GROUPS.map((group) => {
        const list = (jobs.data?.jobs ?? []).filter((j) => group.states.includes(j.state))
        if (list.length === 0) return null
        return (
          <Card key={group.title} title={group.title} right={<Badge label={String(list.length)} tone={group.tone} />}>
            {list.map((job) => (
              <Pressable key={job.jobId} onPress={() => router.push(`/auction/${job.jobId}`)}>
                <T bold>
                  {packageName(job.packageId)} · Leg {job.leg}: {job.terms.origin} → {job.terms.destination}
                </T>
                <T small muted>
                  {group.explain(job)}
                </T>
              </Pressable>
            ))}
          </Card>
        )
      })}
      {jobs.data !== null && jobs.data.jobs.length === 0 && !isNgo ? <T muted>No jobs yet. Win an auction to take a leg.</T> : null}
      {returned.length > 0 ? (
        <Card title="Returned stakes: outbid or not won" right={<Badge label={String(returned.length)} tone="neutral" />}>
          <T small muted>
            You did not win these auctions, or a lower bid leads. The contract returned the stake of each bid to your wallet.{' '}
            {returned.some((a) => a.outcome.deferredWei !== '0') ? 'A failed transfer waits in the claimable balance above.' : 'You have nothing to claim.'}
          </T>
          {returned.map(({ job, outcome }) => {
            const badge = outcomeBadge(outcome)
            return (
              <Pressable key={job.jobId} onPress={() => router.push(`/auction/${job.jobId}`)} accessibilityRole="button">
                <T bold>
                  {packageName(job.packageId)} · Leg {job.leg}: {job.terms.origin} → {job.terms.destination}
                </T>
                {badge !== null ? <Badge label={badge.label} tone={badge.tone} /> : null}
                <T small muted>
                  Your best bid {formatEth(outcome.myBestBidWei)}. {outcome.kind === 'LOST' ? 'Winning bid' : 'Best bid now'} {formatEth(job.rewardWei)}. Returned{' '}
                  {formatEth(outcome.returnedWei)}.
                </T>
                <RefundLines outcome={outcome} />
              </Pressable>
            )
          })}
        </Card>
      ) : null}
      <ErrorNotice error={auctions.error} stale />
    </Screen>
  )
}
