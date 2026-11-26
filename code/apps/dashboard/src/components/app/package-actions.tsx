import type { PackageDetail } from '@poa/protocol'
import { Ban, LoaderCircle, Pencil } from 'lucide-react'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverDescription, PopoverHeader, PopoverTitle, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useSession } from '@/hooks/use-session'
import { api } from '@/lib/api'
import { correctionForm, packageChange, type CancelLeg } from '@/lib/changes'
import { packageLabel } from '@/lib/labels'
import { runWithdrawal, withdrawalSteps, type Step } from '@/lib/registration'
import { FORM_DEFAULTS, NewPackage, Progress } from './new-package'

function Withdraw({ detail, name, cancel }: { detail: PackageDetail; name: string; cancel: CancelLeg[] }) {
  const { session, signIn } = useSession()
  const [open, setOpen] = useState(false)
  const [steps, setSteps] = useState<Step[]>([])
  const [running, setRunning] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function withdraw() {
    const current = session ?? (await signIn())
    if (!current) return
    setError(null)
    setSteps(withdrawalSteps(cancel))
    setRunning(true)
    try {
      await runWithdrawal(detail.summary.packageId, current.address, current.token, {
        update: (id, patch) => setSteps((all) => all.map((s) => (s.id === id ? { ...s, ...patch } : s))),
        reset: setSteps,
      })
    } catch (caught) {
      const message = (caught as Error).message ?? 'The withdrawal stopped.'
      setError(/reject|denied/i.test(message) ? 'You rejected a transaction in the wallet. Retry: finished steps are skipped.' : `${message.split('\n')[0]} Retry: finished steps are skipped.`)
    } finally {
      setRunning(false)
    }
  }

  return (
    <Popover open={open} onOpenChange={(next) => !running && setOpen(next)}>
      <PopoverTrigger render={<Button variant="destructive" size="sm" className="gap-1.5" data-testid="withdraw-package" />}>
        <Ban className="size-3.5" /> Withdraw
      </PopoverTrigger>
      <PopoverContent align="end" className="w-96 gap-3 p-4" data-testid="withdraw-popover">
        <PopoverHeader>
          <PopoverTitle>Withdraw {name}</PopoverTitle>
          <PopoverDescription>
            For a package entered by mistake. The chain cannot delete it: the package and its events stay on-chain. The dashboard hides it from the overview.
            {cancel.length > 0 && ` First, your wallet cancels ${cancel.length === 1 ? `the leg ${cancel[0]!.leg} auction` : `${cancel.length} open auctions`}; the budget comes back.`}
          </PopoverDescription>
        </PopoverHeader>
        {steps.length > 0 && <Progress steps={steps} />}
        {error && (
          <p className="text-xs text-destructive-foreground" data-testid="withdraw-error">
            {error}
          </p>
        )}
        <Button variant="destructive" className="w-full gap-1.5" data-testid="withdraw-confirm" disabled={running} onClick={() => void withdraw()}>
          {running ? <LoaderCircle className="size-4 animate-spin" /> : <Ban className="size-4" />}
          {running ? 'Follow your wallet…' : steps.length > 0 ? 'Retry the remaining steps' : `Withdraw ${name}`}
        </Button>
      </PopoverContent>
    </Popover>
  )
}

/**
 * Correct or withdraw a package that nobody carries yet. Hidden once the package moved: its history is final.
 * Disabled while an auction has bids or a winner, with the reason. Hidden once withdrawn, except while the
 * correction sheet is open: it shows the link to the corrected package.
 */
export function PackageActions({ detail, withdrawn }: { detail: PackageDetail; withdrawn: boolean }) {
  const { session, signIn } = useSession()
  const [correcting, setCorrecting] = useState(false)
  const { summary } = detail
  if (summary.state !== 'IN_CUSTODY' || summary.seq > 0) return null
  if (withdrawn && !correcting) return null
  const change = packageChange(detail)
  const label = packageLabel(summary.packageId)

  if (!change.allowed) {
    return (
      <Tooltip>
        <TooltipTrigger render={<span className="flex gap-2" data-testid="package-actions-locked" />}>
          <Button variant="outline" size="sm" className="gap-1.5" disabled>
            <Pencil className="size-3.5" /> Correct
          </Button>
          <Button variant="destructive" size="sm" className="gap-1.5" disabled>
            <Ban className="size-3.5" /> Withdraw
          </Button>
        </TooltipTrigger>
        <TooltipContent className="max-w-64">{change.reason}</TooltipContent>
      </Tooltip>
    )
  }

  // The old values: the API terms (latest auction of each leg first), else the labels of this browser.
  // A correction needs the NGO's wallet anyway, so it signs in first.
  const load = async () => {
    const current = session ?? (await signIn())
    const jobs = current ? await api.jobs(summary.packageId, current.token).catch(() => []) : []
    const latest = new Set(detail.legs.map((leg) => leg.jobId))
    const terms = [...jobs].sort((a, b) => Number(latest.has(b.jobId)) - Number(latest.has(a.jobId)))
    return correctionForm(detail, label, terms, FORM_DEFAULTS)
  }

  return (
    <div className="flex gap-2" data-testid="package-actions">
      <NewPackage correction={{ packageId: summary.packageId, name: label.name, cancel: change.cancel, load }} onOpenChange={setCorrecting} />
      {!withdrawn && <Withdraw detail={detail} name={label.name} cancel={change.cancel} />}
    </div>
  )
}
