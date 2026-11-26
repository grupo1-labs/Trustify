import { ArrowDown, Ban, CircleCheck, CircleDashed, CircleX, ExternalLink, LoaderCircle, MapPin, Minus, PackagePlus, Pencil, Plus, Wallet } from 'lucide-react'
import { useMemo, useState } from 'react'
import type { Hex } from 'viem'
import { Alert, AlertDescription, AlertTitle } from '@/components/reui/alert'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { href, navigate } from '@/hooks/use-route'
import { useSession } from '@/hooks/use-session'
import labels from '@/data/labels.json'
import { txUrl } from '@/lib/config'
import { eth, short } from '@/lib/format'
import { PLACES, mapUrl, parsePlace, placeText } from '@/lib/places'
import type { CancelLeg, PackageForm } from '@/lib/changes'
import { WINDOWS, clearPending, loadPending, planPackage, savePending, type PackagePlan } from '@/lib/register'
import { runRegistration, stepsOf, type Step } from '@/lib/registration'
import { cn } from '@/lib/utils'

const ITEM_SUGGESTIONS = ['Food box, 12 kg', 'Hygiene kit', 'Medical kit', 'Water, 6 × 1.5 L', 'Blanket', 'Baby formula, 800 g']
const BENEFICIARIES = Object.entries(labels.accounts as Record<string, { name: string; role: string }>)
  .filter(([, label]) => label.role === 'Beneficiary')
  .map(([address, label]) => ({ address, name: label.name }))

/** The beneficiary of the demo: the wallet on the demo phone. The NGO can type any other wallet. */
export const DEFAULT_BENEFICIARY = '0xd5667d8dfd5c84297e8c61b649cdcf3124dea659'

/** The values of a new package. A correction starts from the old package instead. */
export const FORM_DEFAULTS: PackageForm = {
  reference: 'PKG-D',
  items: [
    { description: 'Food box, 12 kg', quantity: 6 },
    { description: 'Hygiene kit', quantity: 2 },
  ],
  origin: 'warehouse',
  stops: ['antequera-hub', 'antequera-hospital'],
  beneficiary: DEFAULT_BENEFICIARY,
  budget: '0.003',
  stake: '0.001',
  instructions: 'Keep the boxes dry. Photograph the label at each handover.',
}

/** A correction: the package that the new one replaces, its open auctions, and its values. */
export type Correction = { packageId: Hex; name: string; cancel: CancelLeg[]; load: () => Promise<PackageForm> }

function Label({ children, hint }: { children: React.ReactNode; hint?: string }) {
  return (
    <div className="mb-1.5">
      <div className="text-sm font-medium">{children}</div>
      {hint && <div className="text-xs text-muted-foreground">{hint}</div>}
    </div>
  )
}

function PlaceSelect({ value, onChange, testId, exclude }: { value: string; onChange: (value: string) => void; testId: string; exclude?: string }) {
  const place = PLACES.find((p) => p.id === value)
  const link = place ? mapUrl(placeText(place)) : null
  return (
    <div className="space-y-1">
      <Select value={value} onValueChange={(next) => next && onChange(next as string)}>
        <SelectTrigger data-testid={testId} className="w-full">
          <SelectValue>{(id: string) => PLACES.find((p) => p.id === id)?.name ?? 'Choose a place'}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          {PLACES.filter((p) => p.id !== exclude).map((p) => (
            <SelectItem key={p.id} value={p.id}>
              {p.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {place && (
        <div className="flex items-center gap-1.5 pl-1 text-xs text-muted-foreground">
          <MapPin className="size-3 shrink-0" />
          <span className="truncate">{place.address}</span>
          {link && (
            <a href={link} target="_blank" rel="noreferrer" className="inline-flex shrink-0 items-center gap-0.5 hover:text-primary">
              map <ExternalLink className="size-3" />
            </a>
          )}
        </div>
      )}
    </div>
  )
}

const STEP_ICON = {
  waiting: { icon: CircleDashed, className: 'text-muted-foreground' },
  active: { icon: LoaderCircle, className: 'text-primary [&_svg]:animate-spin' },
  done: { icon: CircleCheck, className: 'text-success-foreground' },
  failed: { icon: CircleX, className: 'text-destructive-foreground' },
} as const

export function Progress({ steps }: { steps: Step[] }) {
  return (
    <ol className="space-y-2" data-testid="registration-steps">
      {steps.map((step) => {
        const meta = STEP_ICON[step.state]
        return (
          <li key={step.id} className="flex items-start gap-3 rounded-lg border px-3 py-2.5" data-testid={`step-${step.id}`} data-state={step.state}>
            <span className={cn('mt-0.5', meta.className)}>
              <meta.icon className="size-4" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium">{step.title}</div>
              <div className="truncate text-xs text-muted-foreground">{step.error ?? step.detail}</div>
            </div>
            {step.txHash && (
              <a href={txUrl(step.txHash)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-mono text-xs text-muted-foreground hover:text-primary">
                tx <ExternalLink className="size-3" />
              </a>
            )}
          </li>
        )
      })}
    </ol>
  )
}

/** Registers a package. With `correction`, it registers a corrected copy and withdraws the old package. */
export function NewPackage({ correction, onOpenChange }: { correction?: Correction; onOpenChange?: (open: boolean) => void }) {
  const { session, signIn, signingIn } = useSession()
  const replaces = correction?.packageId
  const [open, setOpen] = useState(false)
  const [reference, setReference] = useState(FORM_DEFAULTS.reference)
  const [items, setItems] = useState(FORM_DEFAULTS.items)
  const [origin, setOrigin] = useState(FORM_DEFAULTS.origin)
  const [stops, setStops] = useState(FORM_DEFAULTS.stops)
  const [beneficiary, setBeneficiary] = useState(FORM_DEFAULTS.beneficiary)
  const [budget, setBudget] = useState(FORM_DEFAULTS.budget)
  const [stake, setStake] = useState(FORM_DEFAULTS.stake)
  const [windowSec, setWindowSec] = useState(WINDOWS[0]!.sec)
  const [instructions, setInstructions] = useState(FORM_DEFAULTS.instructions)
  const [plan, setPlan] = useState<PackagePlan | null>(() => loadPending(replaces))
  const [steps, setSteps] = useState<Step[]>(() => {
    const pending = loadPending(replaces)
    return pending ? stepsOf(pending) : []
  })
  const [error, setError] = useState<string | null>(() => (loadPending(replaces) ? 'A registration was interrupted. Retry to finish it: steps already on-chain are skipped.' : null))
  const [running, setRunning] = useState(false)
  const [loading, setLoading] = useState(false)

  function apply(form: PackageForm) {
    setReference(form.reference)
    setItems(form.items)
    setOrigin(form.origin)
    setStops(form.stops)
    setBeneficiary(form.beneficiary)
    setBudget(form.budget)
    setStake(form.stake)
    setInstructions(form.instructions)
  }

  /** A correction opens with the values of the old package. */
  function load() {
    if (!correction || plan) return
    setLoading(true)
    setError(null)
    correction
      .load()
      .then(apply)
      .catch((caught) => setError(`The old values did not load: ${(caught as Error).message}`))
      .finally(() => setLoading(false))
  }

  const placeOf = (id: string) => placeText(PLACES.find((p) => p.id === id)!)
  const preview = useMemo(() => {
    try {
      return { plan: null, error: null, total: planPackage(input()).legs.reduce((sum, leg) => sum + leg.budgetWei, 0n) }
    } catch (caught) {
      return { plan: null, error: (caught as Error).message, total: 0n }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reference, items, origin, stops, beneficiary, budget, stake, windowSec, instructions])

  function input() {
    return { reference, items, origin: placeOf(origin), stops: stops.map(placeOf), beneficiary, budgetEth: budget, stakeEth: stake, windowSec, instructions }
  }

  async function submit() {
    if (!session) return
    setError(null)
    let current = plan
    if (!current) {
      try {
        current = planPackage(input())
      } catch (caught) {
        setError((caught as Error).message)
        return
      }
      if (correction) current = { ...current, replaces: { packageId: correction.packageId } }
      setPlan(current)
      setSteps(stepsOf(current, correction?.cancel))
      savePending(current)
    }
    setRunning(true)
    try {
      await runRegistration(current, session.address, session.token, {
        update: (id, patch) => setSteps((all) => all.map((s) => (s.id === id ? { ...s, ...patch } : s))),
        reset: setSteps,
      })
      clearPending(replaces)
    } catch (caught) {
      const message = (caught as { message?: string }).message ?? 'The registration stopped.'
      setError(/reject|denied/i.test(message) ? 'You rejected a transaction in the wallet. Retry: finished steps are skipped.' : message.split('\n')[0]!)
    } finally {
      setRunning(false)
    }
  }

  const finished = steps.length > 0 && steps.every((s) => s.state === 'done')
  const reset = () => {
    setPlan(null)
    setSteps([])
    setError(null)
  }

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (running) return
        setOpen(next)
        onOpenChange?.(next)
        if (next) load()
        if (!next && finished) reset()
      }}
    >
      {correction ? (
        <SheetTrigger render={<Button variant="outline" size="sm" data-testid="correct-package" className="gap-1.5" />}>
          <Pencil className="size-3.5" /> Correct
        </SheetTrigger>
      ) : (
        <SheetTrigger render={<Button data-testid="new-package" className="gap-1.5 rounded-full" />}>
          <PackagePlus className="size-4" /> New package
        </SheetTrigger>
      )}
      <SheetContent side="right" className="w-full gap-0 overflow-y-auto p-0 data-[side=right]:sm:max-w-xl" data-testid="new-package-sheet">
        <SheetHeader className="border-b px-6 py-5">
          <SheetTitle className="text-lg">{correction ? `Correct ${correction.name}` : 'Register a package'}</SheetTitle>
          <SheetDescription>
            {correction
              ? `The chain cannot change a package. This registers a corrected package and withdraws ${correction.name}. Its history stays on-chain.`
              : 'The package, one auction per leg with its budget in escrow, and the terms carriers bid on.'}
          </SheetDescription>
        </SheetHeader>

        <div className="space-y-6 px-6 py-6">
          {!session && (
            <Alert variant="info">
              <Wallet />
              <AlertTitle>Sign in as the NGO first</AlertTitle>
              <AlertDescription>
                Your wallet signs the registration and pays the budgets. The API then stores the items and the terms.
                <Button size="sm" className="mt-2 w-fit" onClick={() => void signIn()} disabled={signingIn}>
                  {signingIn ? 'Check your wallet…' : 'Sign in with MetaMask'}
                </Button>
              </AlertDescription>
            </Alert>
          )}

          {correction && correction.cancel.length > 0 && !plan && (
            <Alert variant="warning">
              <Ban />
              <AlertTitle>
                {correction.cancel.length === 1 ? `The leg ${correction.cancel[0]!.leg} auction` : `${correction.cancel.length} open auctions`} of {correction.name} will be cancelled
              </AlertTitle>
              <AlertDescription>They have no bids. Their budget comes back to your wallet before the new package is registered.</AlertDescription>
            </Alert>
          )}

          <fieldset disabled={plan !== null || loading} className="space-y-6 disabled:opacity-70">
            <section>
              <Label hint="A short name for your team. It stays in this browser; the chain keeps only the package id.">Reference</Label>
              <Input data-testid="reference" value={reference} onChange={(e) => setReference(e.target.value)} className="w-40" />
            </section>

            <section>
              <Label hint="The chain keeps only a salted Merkle root of these items.">Contents</Label>
              <datalist id="item-suggestions">
                {ITEM_SUGGESTIONS.map((item) => (
                  <option key={item} value={item} />
                ))}
              </datalist>
              <div className="space-y-2">
                {items.map((item, i) => (
                  <div key={i} className="flex items-center gap-2">
                    <Input
                      list="item-suggestions"
                      data-testid={`item-${i}`}
                      value={item.description}
                      onChange={(e) => setItems(items.map((it, j) => (j === i ? { ...it, description: e.target.value } : it)))}
                      className="flex-1"
                    />
                    <Input
                      type="number"
                      min={1}
                      data-testid={`quantity-${i}`}
                      value={item.quantity}
                      onChange={(e) => setItems(items.map((it, j) => (j === i ? { ...it, quantity: Number(e.target.value) } : it)))}
                      className="w-20 text-right tabular"
                    />
                    <Button variant="ghost" size="icon-sm" aria-label="Remove item" onClick={() => setItems(items.filter((_, j) => j !== i))} disabled={items.length === 1}>
                      <Minus />
                    </Button>
                  </div>
                ))}
                <Button variant="outline" size="sm" className="gap-1" onClick={() => setItems([...items, { description: '', quantity: 1 }])}>
                  <Plus className="size-3.5" /> Add item
                </Button>
              </div>
            </section>

            <section>
              <Label hint="Carriers read these places and bid for each leg. A household stays a neighbourhood: the winner gets the door after the award.">Route</Label>
              <div className="space-y-1.5">
                <PlaceSelect value={origin} onChange={setOrigin} testId="origin" />
                {stops.map((stop, i) => (
                  <div key={i}>
                    <div className="flex items-center gap-2 py-1 pl-2 text-xs text-muted-foreground">
                      <ArrowDown className="size-3.5" /> Leg {i + 1} · {i === stops.length - 1 ? 'last mile, to the beneficiary' : 'transport'}
                    </div>
                    <div className="flex items-start gap-2">
                      <div className="flex-1">
                        <PlaceSelect value={stop} onChange={(next) => setStops(stops.map((s, j) => (j === i ? next : s)))} testId={`stop-${i}`} exclude={i === 0 ? origin : stops[i - 1]} />
                      </div>
                      <Button variant="ghost" size="icon-sm" aria-label="Remove stop" onClick={() => setStops(stops.filter((_, j) => j !== i))} disabled={stops.length === 1}>
                        <Minus />
                      </Button>
                    </div>
                  </div>
                ))}
                {stops.length < 3 && (
                  <Button variant="outline" size="sm" className="mt-1 gap-1" onClick={() => setStops([...stops, 'household-velez'])}>
                    <Plus className="size-3.5" /> Add a stop
                  </Button>
                )}
              </div>
            </section>

            <section>
              <Label hint="The beneficiary's own wallet signs the last handover.">Beneficiary wallet</Label>
              <Input
                data-testid="beneficiary"
                value={beneficiary}
                onChange={(e) => setBeneficiary(e.target.value)}
                placeholder="0x…"
                spellCheck={false}
                className="font-mono"
              />
              <p className="mt-1 text-xs text-muted-foreground">
                {BENEFICIARIES.find((b) => b.address === beneficiary.trim().toLowerCase())?.name ?? 'A wallet without a label'}. Any wallet address works.
              </p>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {BENEFICIARIES.map((b) => (
                  <Button key={b.address} variant="outline" size="sm" onClick={() => setBeneficiary(b.address)} data-testid={`beneficiary-${b.address.slice(2, 8)}`}>
                    {b.name} · {short(b.address)}
                  </Button>
                ))}
              </div>
            </section>

            <section className="grid grid-cols-2 gap-4">
              <div>
                <Label hint="Maximum reward, in escrow">Budget per leg (ETH)</Label>
                <Input data-testid="budget" value={budget} onChange={(e) => setBudget(e.target.value)} className="font-mono" />
              </div>
              <div>
                <Label hint="Each bidder deposits it">Stake (ETH)</Label>
                <Input data-testid="stake" value={stake} onChange={(e) => setStake(e.target.value)} className="font-mono" />
              </div>
              <div className="col-span-2">
                <Label hint="The contract closes an auction only after this window. Short windows suit a live demo.">Bidding window</Label>
                <Select value={String(windowSec)} onValueChange={(next) => next && setWindowSec(Number(next))}>
                  <SelectTrigger data-testid="window" className="w-full">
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
              <div className="col-span-2">
                <Label>Instructions for the carriers</Label>
                <Input value={instructions} onChange={(e) => setInstructions(e.target.value)} />
              </div>
            </section>
          </fieldset>

          <section className="space-y-3 rounded-xl border bg-muted/30 p-4">
            <div className="flex items-center justify-between text-sm">
              <span className="text-muted-foreground">Escrow from your wallet</span>
              <span className="font-mono font-medium" data-testid="escrow-total">
                {eth(preview.total)}
              </span>
            </div>
            <div className="flex items-center justify-between text-sm">
              <span className="text-muted-foreground">Wallet confirmations</span>
              <span className="font-medium">{(correction?.cancel.length ?? 0) + 1 + stops.length}</span>
            </div>
            {preview.error && !plan && <p className="text-xs text-destructive-foreground">{preview.error}</p>}
            {steps.length > 0 && <Progress steps={steps} />}
            {error && (
              <p className="text-sm text-destructive-foreground" data-testid="registration-error">
                {error}
              </p>
            )}
            {finished ? (
              <div className="space-y-2">
                <p className="text-sm text-success-foreground">
                  Registered. The package page shows it now; the index confirms it after 5 blocks, about one minute. The API closes each auction within a minute after its window.
                </p>
                <Button
                  data-testid="open-new-package"
                  className="w-full"
                  onClick={() => {
                    const id = plan!.packageId
                    setOpen(false)
                    onOpenChange?.(false)
                    reset()
                    navigate(href.package(id))
                  }}
                >
                  Open {correction ? 'the corrected package' : plan?.reference || 'the package'}
                </Button>
              </div>
            ) : (
              <Button data-testid="register" className="w-full gap-1.5" disabled={!session || running || (!plan && preview.error !== null)} onClick={() => void submit()}>
                {running ? <LoaderCircle className="size-4 animate-spin" /> : <PackagePlus className="size-4" />}
                {running ? 'Follow your wallet…' : plan ? 'Retry the remaining steps' : correction ? 'Register the correction' : 'Register and publish the auctions'}
              </Button>
            )}
            <p className="text-xs text-muted-foreground">
              Route: {[origin, ...stops].map((id) => parsePlace(placeOf(id)).name).join(' → ')}
            </p>
          </section>
        </div>
      </SheetContent>
    </Sheet>
  )
}
