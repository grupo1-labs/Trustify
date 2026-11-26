import type { PackageDetail } from '@poa/protocol'
import { LoaderCircle, UserRoundPen } from 'lucide-react'
import { useState } from 'react'
import { isAddress, type Address } from 'viem'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverDescription, PopoverHeader, PopoverTitle, PopoverTrigger } from '@/components/ui/popover'
import { useSession } from '@/hooks/use-session'
import { api } from '@/lib/api'
import { reason, write } from '@/lib/chain'
import { short } from '@/lib/format'
import { TxLink } from './links'
import { DEFAULT_BENEFICIARY } from './new-package'

const ERRORS: Record<string, string> = {
  NotAuthorized: 'Only the NGO that registered the package changes its beneficiary.',
  PackageNotInCustody: 'The package was delivered or closed: its beneficiary is final.',
  InvalidAddress: 'Enter another wallet: not zero, not the current beneficiary, and not the carrier that holds the package.',
}

/**
 * The NGO names another beneficiary wallet before the delivery: one transaction (changeBeneficiary). The API then
 * reads the chain again for its copy. A final handover signed by the previous wallet no longer passes.
 */
export function BeneficiaryAction({ detail }: { detail: PackageDetail }) {
  const { session, signIn } = useSession()
  const { summary } = detail
  const current = summary.beneficiary
  const [open, setOpen] = useState(false)
  const [wallet, setWallet] = useState(current === DEFAULT_BENEFICIARY ? '' : DEFAULT_BENEFICIARY)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<{ wallet: Address; tx: string } | null>(null)
  if (summary.state !== 'IN_CUSTODY' || current === null) return null

  async function change() {
    const next = wallet.trim().toLowerCase()
    if (!isAddress(next)) return setError('Enter a wallet address (0x…).')
    const signedIn = session ?? (await signIn())
    if (!signedIn) return
    setBusy(true)
    setError(null)
    try {
      const tx = await write(signedIn.address, 'changeBeneficiary', [summary.packageId, next])
      await api.syncBeneficiary(summary.packageId, signedIn.token).catch(() => null)
      setDone({ wallet: next, tx })
    } catch (caught) {
      const name = reason(caught)
      setError(ERRORS[name] ?? (/reject|denied/i.test(name) ? 'You rejected the transaction in the wallet.' : name))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Popover open={open} onOpenChange={(next) => !busy && setOpen(next)}>
      <PopoverTrigger render={<Button variant="outline" size="sm" className="gap-1.5" data-testid="change-beneficiary" />}>
        <UserRoundPen className="size-3.5" /> Beneficiary
      </PopoverTrigger>
      <PopoverContent align="end" className="w-96 gap-3 p-4" data-testid="beneficiary-popover">
        <PopoverHeader>
          <PopoverTitle>Change the beneficiary</PopoverTitle>
          <PopoverDescription>
            Now {short(current)}. Only the new wallet can sign the last handover. One transaction from your wallet; the change is on-chain and in the
            activity.
          </PopoverDescription>
        </PopoverHeader>
        {done ? (
          <p className="text-sm" data-testid="beneficiary-done">
            Beneficiary changed to <span className="font-mono">{short(done.wallet)}</span>. The index shows it after 5 confirmations. <TxLink hash={done.tx} />
          </p>
        ) : (
          <>
            <Input
              data-testid="new-beneficiary"
              value={wallet}
              onChange={(e) => setWallet(e.target.value)}
              placeholder="0x…"
              spellCheck={false}
              className="font-mono"
            />
            {error && (
              <p className="text-xs text-destructive-foreground" data-testid="beneficiary-error">
                {error}
              </p>
            )}
            <Button className="w-full gap-1.5" data-testid="beneficiary-confirm" disabled={busy || wallet.trim() === ''} onClick={() => void change()}>
              {busy ? <LoaderCircle className="size-4 animate-spin" /> : <UserRoundPen className="size-4" />}
              {busy ? 'Follow your wallet…' : 'Change the beneficiary'}
            </Button>
          </>
        )}
      </PopoverContent>
    </Popover>
  )
}
