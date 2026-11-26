import type { Leg } from '@poa/protocol'
import { Ban, Gavel, LoaderCircle } from 'lucide-react'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useNow } from '@/hooks/use-poll'
import { useSession } from '@/hooks/use-session'
import { reason, write } from '@/lib/chain'
import { eth, until } from '@/lib/format'
import { TxLink } from './links'

/**
 * The NGO's buttons on an open auction. Cancel: only without bids (the budget comes back). Close: anyone, and only
 * after the bidding window, because bidders rely on it. The API also closes ended auctions within a minute.
 */
export function AuctionActions({ leg }: { leg: Leg }) {
  const { session, signIn } = useSession()
  const now = useNow(5_000)
  const [busy, setBusy] = useState<'close' | 'cancel' | null>(null)
  const [done, setDone] = useState<{ what: string; tx: string } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const ended = leg.biddingEndsSec * 1000 <= now
  const noBids = leg.bids.length === 0

  async function run(what: 'close' | 'cancel') {
    const current = session ?? (await signIn())
    if (!current) return
    setBusy(what)
    setError(null)
    try {
      const tx = await write(current.address, what === 'close' ? 'closeAuction' : 'cancelJob', [leg.jobId])
      setDone({ what: what === 'close' ? 'Auction closed' : `Auction cancelled · ${eth(leg.budgetWei)} back to the NGO`, tx })
    } catch (caught) {
      const name = reason(caught)
      setError(
        name === 'BiddingOpen'
          ? 'The bidding window is still open.'
          : name === 'JobHasBids'
            ? 'The auction has bids: only an auction without bids can be cancelled.'
            : /reject|denied/i.test(name)
              ? 'You rejected the transaction in the wallet.'
              : name,
      )
    } finally {
      setBusy(null)
    }
  }

  if (done) {
    return (
      <div className="rounded-lg border border-success/30 bg-success/5 px-3 py-2 text-sm" data-testid="auction-done">
        <span className="font-medium text-success-foreground">{done.what}.</span> The index shows it after 5 confirmations, about a minute. <TxLink hash={done.tx} />
      </div>
    )
  }

  return (
    <div className="space-y-2" data-testid="auction-actions">
      <div className="flex flex-wrap gap-2">
        <Tooltip>
          <TooltipTrigger render={<span />}>
            <Button size="sm" className="gap-1.5" data-testid="close-auction" disabled={!ended || busy !== null} onClick={() => void run('close')}>
              {busy === 'close' ? <LoaderCircle className="size-3.5 animate-spin" /> : <Gavel className="size-3.5" />}
              {noBids ? 'Close: expire without bids' : 'Close auction and award'}
            </Button>
          </TooltipTrigger>
          <TooltipContent className="max-w-64">
            {ended
              ? 'The window has ended. Closing awards the lowest bid and returns the rest of the budget.'
              : `Bidding ends ${until(leg.biddingEndsSec, now)}. The contract closes an auction only after its window: bidders rely on it. For a live demo, register a package with a 2-minute window.`}
          </TooltipContent>
        </Tooltip>
        {noBids && (
          <Button size="sm" variant="outline" className="gap-1.5" data-testid="cancel-auction" disabled={busy !== null} onClick={() => void run('cancel')}>
            {busy === 'cancel' ? <LoaderCircle className="size-3.5 animate-spin" /> : <Ban className="size-3.5" />}
            Cancel auction
          </Button>
        )}
      </div>
      {!ended && <p className="text-xs text-muted-foreground">Close unlocks when the bidding window ends ({until(leg.biddingEndsSec, now)}).</p>}
      {error && (
        <p className="text-xs text-destructive-foreground" data-testid="auction-error">
          {error}
        </p>
      )}
    </div>
  )
}
