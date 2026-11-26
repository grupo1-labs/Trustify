import { packageName } from '@poa/protocol'
import { router, useLocalSearchParams } from 'expo-router'
import { useEffect, useState } from 'react'
import type { Hex } from 'viem'
import { describeError } from '../../core/api-client.ts'
import { auctionOutcome } from '../../core/auction-outcome.ts'
import { BID_PROBLEM_TEXT, CONTRACT_ERROR_TEXT, bidProblem, parseEthAmount } from '../../core/bids.ts'
import { BID_BLOCKER_TEXT, bidBlocker } from '../../core/ngo.ts'
import { txUrl } from '../../core/config.ts'
import { formatEth, formatTime, shortHex, timeLeft } from '../../core/format.ts'
import { ChainError } from '../../platform/chain.ts'
import { refreshAuctions } from '../../state/auctions.ts'
import { api, config, getChain } from '../../state/services.ts'
import { setState, useAppState, type LocalBid } from '../../state/store.ts'
import { usePoll, useNow } from '../../ui/hooks.ts'
import { Badge, Button, Card, ErrorNotice, ExternalLink, Field, Loading, Notice, Row, Screen, T } from '../../ui/kit.tsx'
import { OutcomeNotice } from '../../ui/outcome.tsx'

function updateBid(txHash: Hex, patch: Partial<LocalBid>) {
  setState((s) => ({ bids: s.bids.map((b) => (b.txHash === txHash ? { ...b, ...patch } : b)) }))
}

function describeChainError(error: unknown): string {
  if (error instanceof ChainError) {
    const text = error.errorName !== null ? CONTRACT_ERROR_TEXT[error.errorName] : undefined
    return text ?? (error.errorName === 'UserRejected' ? error.message : `${error.errorName ?? 'Transaction failed'}: ${error.message}`)
  }
  return describeError(error)
}

export default function AuctionScreen() {
  const { jobId } = useLocalSearchParams<{ jobId: Hex }>()
  const auth = useAppState((s) => s.auth)
  const me = auth?.address
  const jobNgo = useAppState((s) => s.auctions?.jobNgos[jobId] ?? null)
  const isBeneficiary = useAppState((s) => (s.auctions?.beneficiaryPackages.length ?? 0) > 0)
  const bids = useAppState((s) => s.bids)
  const history = useAppState((s) => s.auctions?.history ?? null)
  const now = useNow(1_000)
  const { data, error, refresh } = usePoll(async () => (await api.listJobs({})).jobs.find((j) => j.jobId === jobId) ?? null, 10_000, [jobId])
  // The bid events of this account: they name the transaction that returned each stake.
  useEffect(() => {
    void refreshAuctions()
  }, [data?.taker, data?.state])
  const [amount, setAmount] = useState('')
  const [busy, setBusy] = useState(false)
  const [bidError, setBidError] = useState<string | null>(null)
  const pending = bids.find((b) => b.jobId === jobId && b.status === 'pending')

  if (data === null) return <Screen>{error !== null ? <ErrorNotice error={error} /> : <Loading label="Loading the auction" />}</Screen>
  const job = data
  const nowSec = Math.floor(now / 1000)
  const left = (job.biddingEndsSec ?? 0) - nowSec
  const amountWei = parseEthAmount(amount)
  const problem = amountWei === null ? null : bidProblem(job, amountWei, nowSec)
  const outcome = auctionOutcome(job, me, history, bids)
  const blocker = auth === null ? null : bidBlocker(auth, jobNgo, isBeneficiary)
  const events = (history?.bids ?? []).filter((b) => b.jobId === job.jobId)

  async function bid() {
    if (amountWei === null || problem !== null) return
    setBusy(true)
    setBidError(null)
    try {
      const stake = BigInt(job.requiredStakeWei)
      const txHash = await getChain().placeBid(job.jobId, amountWei, stake)
      setState((s) => ({
        bids: [
          ...s.bids,
          { jobId: job.jobId, amountWei: amountWei.toString(), stakeWei: stake.toString(), txHash, status: 'pending', errorName: null, at: Date.now() },
        ],
      }))
      setAmount('')
      setBusy(false)
      const receipt = await getChain().waitForReceipt(txHash)
      updateBid(txHash, { status: receipt.status === 'success' ? 'confirmed' : 'reverted', errorName: receipt.errorName })
      if (receipt.status !== 'success')
        setBidError(`The bid transaction reverted${receipt.errorName ? `: ${CONTRACT_ERROR_TEXT[receipt.errorName] ?? receipt.errorName}` : '.'}`)
      await Promise.all([refresh(), refreshAuctions()])
    } catch (e) {
      setBidError(describeChainError(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Screen>
      <Card title={`${job.terms.origin} → ${job.terms.destination}`} right={<Badge label={job.state} tone={job.state === 'OPEN' ? 'info' : 'neutral'} />}>
        <T small>{job.terms.instructions}</T>
        <Row label="Type" value={job.terms.kind.replace('_', ' ')} />
        <Row label="Leg" value={String(job.leg)} />
        <Row label="Budget (maximum)" value={formatEth(job.budgetWei)} />
        <Row label="Best bid" value={job.rewardWei === null ? 'No bids yet' : formatEth(job.rewardWei)} />
        <Row label="Best bidder" value={job.taker === null ? '—' : job.taker === me ? 'You' : shortHex(job.taker)} mono />
        <Row label="Required stake" value={formatEth(job.requiredStakeWei)} />
        <Row label="Bidding ends" value={job.biddingEndsSec === null ? '—' : `${formatTime(job.biddingEndsSec * 1000)} (${timeLeft(left)})`} />
        <Row label="Delivery deadline" value={formatTime(job.deadlineSec * 1000)} />
        <Row label="Terms hash" value={shortHex(job.termsHash)} mono />
        <Row label="Package" value={`${packageName(job.packageId)} · ${shortHex(job.packageId)}`} />
        <Button label="Package history" kind="secondary" onPress={() => router.push(`/package/${job.packageId}`)} />
      </Card>

      {outcome !== null ? <OutcomeNotice job={job} outcome={outcome} biddingEnded={left <= 0} /> : null}

      {pending !== undefined ? (
        <Notice tone="info" title="Bid sent: waiting for a block">
          <T small>
            {config.mockApi ? 'The simulated chain confirms after a few seconds.' : 'A Sepolia block takes about 12 seconds.'} Bid{' '}
            {formatEth(pending.amountWei)} with stake {formatEth(pending.stakeWei)}.
          </T>
          <ExternalLink url={config.mockApi ? null : txUrl(config, pending.txHash)} label={`Transaction ${shortHex(pending.txHash)}`} />
        </Notice>
      ) : null}

      {events.length > 0 ? (
        <Card title="Bids on this auction" right={<Badge label={String(events.length)} />}>
          <T small muted>
            Oldest first. Each bid returned the stake of the bid before it.
          </T>
          {events.map((event) => (
            <ExternalLink
              key={event.txHash}
              url={config.mockApi ? null : txUrl(config, event.txHash)}
              label={`${formatEth(event.amountWei)} · ${event.bidder === me?.toLowerCase() ? 'You' : shortHex(event.bidder)} · ${shortHex(event.txHash)}`}
            />
          ))}
        </Card>
      ) : null}

      {job.state === 'OPEN' && left > 0 && blocker !== null ? (
        <Notice tone="info" title={BID_BLOCKER_TEXT[blocker].title}>
          {BID_BLOCKER_TEXT[blocker].body}
        </Notice>
      ) : job.state === 'OPEN' && left > 0 ? (
        <Card title="Place a bid">
          <T small muted>
            Bid lower than {job.rewardWei === null ? 'the budget' : formatEth(job.rewardWei)}. {config.mockWallet ? 'The simulated contract' : 'MetaMask'} sends
            the bid with a stake of {formatEth(job.requiredStakeWei)}. If you win and hand over cleanly, you receive the bid and the stake back.
          </T>
          <Field label="Your price in ETH" value={amount} onChangeText={setAmount} placeholder="0.002" keyboardType="decimal-pad" />
          {amount !== '' && amountWei === null ? (
            <T small style={{ color: '#B42318' }}>
              Type an amount such as 0.002.
            </T>
          ) : null}
          {problem !== null ? (
            <T small style={{ color: '#B42318' }}>
              {BID_PROBLEM_TEXT[problem]}
            </T>
          ) : null}
          <Button
            label={amountWei !== null && problem === null ? `Bid ${formatEth(amountWei)} + stake ${formatEth(job.requiredStakeWei)}` : 'Bid'}
            onPress={() => void bid()}
            busy={busy}
            disabled={amountWei === null || problem !== null || pending !== undefined}
          />
          <ErrorNotice error={bidError} />
        </Card>
      ) : outcome === null || outcome.kind === 'PENDING' ? (
        <Notice tone="neutral" title="Bidding is closed">
          {job.state === 'OPEN' ? 'The bidding time has ended. The relayer closes the auction; the lowest bid wins.' : 'The auction is closed.'}
        </Notice>
      ) : null}
    </Screen>
  )
}
