import { packageName } from '@poa/protocol'
import { router } from 'expo-router'
import { Pressable, View } from 'react-native'
import { auctionOutcome } from '../../core/auction-outcome.ts'
import { BID_BLOCKER_TEXT, bidBlocker } from '../../core/ngo.ts'
import { formatEth, timeLeft } from '../../core/format.ts'
import { api } from '../../state/services.ts'
import { useAppState } from '../../state/store.ts'
import { outcomeBadge } from '../../ui/bid-status.ts'
import { usePoll, useNow } from '../../ui/hooks.ts'
import { Badge, Card, ErrorNotice, Loading, Notice, Row, Screen, T, space } from '../../ui/kit.tsx'
import { MockNotice } from '../../ui/mode.tsx'

export default function AuctionsScreen() {
  const auth = useAppState((s) => s.auth)
  const me = auth?.address
  const jobNgos = useAppState((s) => s.auctions?.jobNgos)
  const isBeneficiary = useAppState((s) => (s.auctions?.beneficiaryPackages.length ?? 0) > 0)
  const blocker = auth === null ? null : bidBlocker(auth, null, isBeneficiary)
  const bids = useAppState((s) => s.bids)
  const history = useAppState((s) => s.auctions?.history ?? null)
  const now = useNow(1_000)
  const { data, error, loading, refresh } = usePoll(() => api.listJobs({ state: 'OPEN' }), 15_000)
  const jobs = [...(data?.jobs ?? [])].sort((a, b) => (a.biddingEndsSec ?? 0) - (b.biddingEndsSec ?? 0))

  return (
    <Screen refreshing={loading} onRefresh={() => void refresh()}>
      <MockNotice />
      <T muted small>
        Reverse auctions: the lowest bid wins the leg. Each bid deposits the required stake. A lower bid returns your stake in the same transaction.
        Closed auctions you did not win are on the Payouts tab.
      </T>
      {blocker !== null ? (
        <Notice tone="info" title={BID_BLOCKER_TEXT[blocker].title}>
          {BID_BLOCKER_TEXT[blocker].body}
        </Notice>
      ) : null}
      <ErrorNotice error={error} stale={data !== null} />
      {data === null && error === null ? <Loading label="Loading auctions" /> : null}
      {data !== null && jobs.length === 0 ? <T muted>No open auctions.</T> : null}
      {jobs.map((job) => {
        const left = (job.biddingEndsSec ?? 0) - Math.floor(now / 1000)
        const status = outcomeBadge(auctionOutcome(job, me, history, bids))
        return (
          <Pressable key={job.jobId} onPress={() => router.push(`/auction/${job.jobId}`)} accessibilityRole="button">
            <Card
              title={`${job.terms.origin} → ${job.terms.destination}`}
              right={<Badge label={left > 0 ? timeLeft(left) : 'closing'} tone={left > 300 ? 'info' : 'warn'} />}
            >
              <View style={{ flexDirection: 'row', gap: space.s, flexWrap: 'wrap' }}>
                <Badge label={job.terms.kind.replace('_', ' ')} />
                <Badge label={`Leg ${job.leg}`} />
                {me !== undefined && jobNgos?.[job.jobId] === me.toLowerCase() ? <Badge label="Your auction" tone="mock" /> : null}
                {status !== null ? <Badge label={status.label} tone={status.tone} /> : null}
              </View>
              <Row label="Budget" value={formatEth(job.budgetWei)} />
              <Row label="Best bid" value={job.rewardWei === null ? 'No bids yet' : formatEth(job.rewardWei)} />
              <Row label="Stake" value={formatEth(job.requiredStakeWei)} />
              <Row label="Package" value={packageName(job.packageId)} />
            </Card>
          </Pressable>
        )
      })}
    </Screen>
  )
}
