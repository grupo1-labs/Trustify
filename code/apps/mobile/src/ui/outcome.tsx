import type { JobSummary } from '@poa/protocol'
import type { AuctionOutcome } from '../core/auction-outcome.ts'
import { txUrl } from '../core/config.ts'
import { formatEth, shortHex } from '../core/format.ts'
import { config } from '../state/services.ts'
import { ExternalLink, Notice, T, type Tone } from './kit.tsx'

// Where the stake of each bid is, in words: one notice per outcome and one line per returned stake.

/** One line per returned stake, with the transaction of the lower bid that returned it. */
export function RefundLines({ outcome }: { outcome: AuctionOutcome }) {
  return (
    <>
      {outcome.refunds.map((refund, i) => {
        const what = refund.deferred ? `Stake ${formatEth(refund.stakeWei)} moved to your claimable balance` : `Stake ${formatEth(refund.stakeWei)} returned`
        if (refund.txHash === null)
          return (
            <T key={`refund-${i}`} small muted>
              {what} by a later bid.
            </T>
          )
        return <ExternalLink key={refund.txHash} url={config.mockApi ? null : txUrl(config, refund.txHash)} label={`${what} in ${shortHex(refund.txHash)}`} />
      })}
    </>
  )
}

function DeferredNote({ outcome }: { outcome: AuctionOutcome }) {
  if (outcome.deferredWei === '0') return null
  return (
    <T small bold>
      {formatEth(outcome.deferredWei)} waits in your claimable balance because the transfer failed. Withdraw it on the Payouts tab.
    </T>
  )
}

/** The notice of an auction outcome. Null while the bid waits for a block: the screen shows that itself. */
export function OutcomeNotice({ job, outcome, biddingEnded }: { job: JobSummary; outcome: AuctionOutcome; biddingEnded: boolean }) {
  const stake = formatEth(job.requiredStakeWei)
  const mine = formatEth(outcome.myBestBidWei)
  const best = formatEth(job.rewardWei)
  const tone: Tone = outcome.deferredWei !== '0' ? 'warn' : outcome.kind === 'OUTBID' ? 'warn' : outcome.kind === 'LOST' ? 'neutral' : 'ok'
  switch (outcome.kind) {
    case 'PENDING':
      return null
    case 'LEADING':
      if (biddingEnded)
        return (
          <Notice tone="ok" title="Your bid is the lowest: the award follows">
            <T small>
              The bidding time has ended with your bid of {mine}. The API closes the auction within a minute. Then the leg is yours, and the package appears
              in "My custody" under "Packages to receive".
            </T>
          </Notice>
        )
      return (
        <Notice tone={tone} title="You lead">
          <T small>
            Your bid of {mine} leads. The contract holds your stake of {stake}. If a lower bid comes, the contract returns your stake to your wallet in that
            transaction.
          </T>
          <RefundLines outcome={outcome} />
        </Notice>
      )
    case 'OUTBID':
      return (
        <Notice tone={tone} title={outcome.deferredWei !== '0' ? 'Outbid · stake claimable' : 'Outbid · stake returned'}>
          <T small>
            A lower bid of {best} replaced your bid of {mine}. The contract returned your stake of {stake}.{' '}
            {biddingEnded ? 'The bidding time has ended.' : 'You can bid again below.'}
          </T>
          <RefundLines outcome={outcome} />
          <DeferredNote outcome={outcome} />
        </Notice>
      )
    case 'LOST':
      return (
        <Notice tone={tone} title="You did not win this leg">
          <T small>
            The auction closed. The winning bid was {best}. Your best bid was {mine}. The contract returned{' '}
            {outcome.refunds.length > 1 ? `all ${outcome.refunds.length} of your stakes: ${formatEth(outcome.returnedWei)}` : `your stake of ${stake}`}. You have
            nothing more to do for this leg.
          </T>
          <RefundLines outcome={outcome} />
          <DeferredNote outcome={outcome} />
        </Notice>
      )
    case 'WON':
      return (
        <Notice tone={tone} title="You won this leg">
          <T small>
            Your bid of {best} won. The contract holds your stake of {stake}. A clean handover to the next custodian pays you{' '}
            {formatEth(BigInt(job.rewardWei ?? '0') + BigInt(job.requiredStakeWei))}. Receive the package in "My custody".
          </T>
          <RefundLines outcome={outcome} />
        </Notice>
      )
  }
}
