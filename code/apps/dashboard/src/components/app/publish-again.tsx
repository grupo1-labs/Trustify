import type { Leg } from '@poa/protocol'
import { LoaderCircle, RotateCcw } from 'lucide-react'
import { useState } from 'react'
import { formatEther, parseEther, type Hex } from 'viem'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverDescription, PopoverHeader, PopoverTitle, PopoverTrigger } from '@/components/ui/popover'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { useSession } from '@/hooks/use-session'
import { api } from '@/lib/api'
import { latestBlockTime, read, reason, write } from '@/lib/chain'
import { eth } from '@/lib/format'
import { WINDOWS } from '@/lib/register'
import { DELIVERY_WINDOW_SEC } from '@/lib/registration'
import { TxLink } from './links'

function wei(text: string, what: string): bigint {
  let value: bigint
  try {
    value = parseEther(text.trim())
  } catch {
    throw new Error(`Enter the ${what} in ETH, for example 0.003.`)
  }
  if (value <= 0n) throw new Error(`The ${what} must be more than zero.`)
  return value
}

/**
 * A new auction for a leg whose auction expired, was cancelled or was renounced. The contract freed the leg.
 * The terms stay the same (same termsHash); the NGO sets a new budget, stake and window.
 */
export function PublishAgain({ packageId, leg, variant = 'default' }: { packageId: Hex; leg: Leg; variant?: 'default' | 'outline' }) {
  const { session, signIn } = useSession()
  const [open, setOpen] = useState(false)
  const [budget, setBudget] = useState(formatEther(BigInt(leg.budgetWei)))
  const [stake, setStake] = useState(formatEther(BigInt(leg.requiredStakeWei)))
  const [windowSec, setWindowSec] = useState(WINDOWS[0]!.sec)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<{ tx: Hex; termsSaved: boolean } | null>(null)

  async function publish() {
    setError(null)
    let budgetWei: bigint, stakeWei: bigint
    try {
      budgetWei = wei(budget, 'budget')
      stakeWei = wei(stake, 'stake')
    } catch (caught) {
      setError((caught as Error).message)
      return
    }
    const current = session ?? (await signIn())
    if (!current) return
    setBusy(true)
    try {
      // The terms of the old auction, if the API has them: the new auction reuses its termsHash.
      const terms = (await api.jobs(packageId, current.token).catch(() => [])).find((job) => job.jobId === leg.jobId)?.terms ?? null
      const biddingEnds = BigInt((await latestBlockTime()) + windowSec)
      const tx = await write(current.address, 'createJob', [packageId, leg.leg, leg.termsHash, stakeWei, biddingEnds, biddingEnds + BigInt(DELIVERY_WINDOW_SEC)], budgetWei)
      let termsSaved = false
      if (terms) {
        const jobId = await read<Hex>('jobOfLeg', [packageId, leg.leg])
        termsSaved = await api
          .registerJob({ jobId, terms }, current.token)
          .then(() => true)
          .catch(() => false)
      }
      setDone({ tx, termsSaved })
    } catch (caught) {
      const name = reason(caught)
      setError(/reject|denied/i.test(name) ? 'You rejected the transaction in the wallet.' : name === 'PackageNotInCustody' ? 'The package is no longer in custody.' : name)
    } finally {
      setBusy(false)
    }
  }

  if (done) {
    return (
      <div className="rounded-lg border border-success/30 bg-success/5 px-3 py-2 text-sm" data-testid="publish-again-done">
        <span className="font-medium text-success-foreground">Leg {leg.leg} published again.</span> The index shows the new auction after 5 confirmations, about a minute.{' '}
        {!done.termsSaved && 'The API has no terms for it: carriers see it on-chain only. '}
        <TxLink hash={done.tx} />
      </div>
    )
  }

  return (
    <Popover open={open} onOpenChange={(next) => !busy && setOpen(next)}>
      <PopoverTrigger render={<Button size="sm" variant={variant} className="w-fit gap-1.5" data-testid={`publish-again-${leg.leg}`} />}>
        <RotateCcw className="size-3.5" /> Publish leg {leg.leg} again
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 gap-3 p-4" data-testid="publish-again">
        <PopoverHeader>
          <PopoverTitle>Publish leg {leg.leg} again</PopoverTitle>
          <PopoverDescription>
            A new auction with the same route and terms. The old budget of {eth(leg.budgetWei)} is already back in your wallet.
          </PopoverDescription>
        </PopoverHeader>
        <div className="grid grid-cols-2 gap-3">
          <label className="space-y-1 text-xs font-medium">
            Budget (ETH)
            <Input data-testid="again-budget" value={budget} onChange={(e) => setBudget(e.target.value)} className="font-mono" />
          </label>
          <label className="space-y-1 text-xs font-medium">
            Stake (ETH)
            <Input data-testid="again-stake" value={stake} onChange={(e) => setStake(e.target.value)} className="font-mono" />
          </label>
          <div className="col-span-2 space-y-1 text-xs font-medium">
            Bidding window
            <Select value={String(windowSec)} onValueChange={(next) => next && setWindowSec(Number(next))}>
              <SelectTrigger data-testid="again-window" className="w-full">
                <SelectValue>{(value: string) => WINDOWS.find((w) => String(w.sec) === value)?.label}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {WINDOWS.map((w) => (
                  <SelectItem key={w.sec} value={String(w.sec)}>
                    {w.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
        {error && (
          <p className="text-xs text-destructive-foreground" data-testid="publish-again-error">
            {error}
          </p>
        )}
        <Button className="w-full gap-1.5" data-testid="publish-again-confirm" disabled={busy} onClick={() => void publish()}>
          {busy ? <LoaderCircle className="size-4 animate-spin" /> : <RotateCcw className="size-4" />}
          {busy ? 'Follow your wallet…' : `Publish · ${budget.trim() || '0'} ETH to escrow`}
        </Button>
      </PopoverContent>
    </Popover>
  )
}
