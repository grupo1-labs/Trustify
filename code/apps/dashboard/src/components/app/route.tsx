import type { JobTerms, Leg, PackageDetail, RouteEdge, RouteNode } from '@poa/protocol'
import { ArrowRight, Check, CircleCheck, CircleX, Clock3, ExternalLink, Gavel, House, MapPin, Snowflake, Tag, TriangleAlert, Truck, Warehouse } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import type { Hex } from 'viem'
import { Stepper, StepperContent, StepperDescription, StepperIndicator, StepperItem, StepperNav, StepperPanel, StepperTitle, StepperTrigger } from '@/components/reui/stepper'
import { Frame, FrameDescription, FrameHeader, FramePanel, FrameTitle } from '@/components/reui/frame'
import { Button } from '@/components/ui/button'
import { useIsMobile } from '@/hooks/use-mobile'
import { useSession } from '@/hooks/use-session'
import { TERMS_EVENT, api } from '@/lib/api'
import { KIND_WORD, legTerms, type LegRoute } from '@/lib/terms'
import { mapUrl, parsePlace } from '@/lib/places'
import { AuctionActions } from './auction-actions'
import { PublishAgain } from './publish-again'
import { canPublishAgain } from '@/lib/changes'
import { href } from '@/hooks/use-route'
import { jobState, outcome } from '@/lib/describe'
import { eth, until, when } from '@/lib/format'
import { nameOf, packageLabel } from '@/lib/labels'
import { cn } from '@/lib/utils'
import { TONE } from './icons'
import { Account, TxLink } from './links'
import { ToneBadge } from './status'

/** Where each leg goes: the NGO's terms from the API after sign-in, checked against termsHash; else the seed labels. */
function useLegRoutes(detail: PackageDetail): Map<Hex, LegRoute> {
  const { session } = useSession()
  const [jobs, setJobs] = useState<Array<{ jobId: Hex; terms: JobTerms }>>([])
  // A leg published again has a new job: its terms are loaded again.
  const jobIds = detail.legs.map((leg) => leg.jobId).join()
  const [saved, setSaved] = useState(0)
  useEffect(() => {
    const reload = () => setSaved((n) => n + 1)
    window.addEventListener(TERMS_EVENT, reload)
    return () => window.removeEventListener(TERMS_EVENT, reload)
  }, [])
  useEffect(() => {
    if (!session) {
      setJobs([])
      return
    }
    let cancelled = false
    api
      .jobs(detail.summary.packageId, session.token)
      .then((list) => !cancelled && setJobs(list))
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [detail.summary.packageId, session, jobIds, saved])
  return useMemo(() => legTerms(detail.legs, jobs, packageLabel(detail.summary.packageId).legs), [detail, jobs])
}

function PlaceLine({ text, label }: { text: string; label: string }) {
  const { name, address } = parsePlace(text)
  const link = mapUrl(text)
  return (
    <div className="flex items-start gap-2">
      <MapPin className="mt-0.5 size-4 shrink-0 text-primary" />
      <div className="min-w-0">
        <div className="text-[11px] tracking-wide text-muted-foreground uppercase">{label}</div>
        <div className="text-sm font-medium">{name}</div>
        {address && (
          <div className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
            <span>{address}</span>
            {link && (
              <a href={link} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 hover:text-primary">
                map <ExternalLink className="size-3" />
              </a>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

function RouteLine({ route }: { route: LegRoute | undefined }) {
  if (!route) return <p className="text-sm text-muted-foreground">The terms of this leg are not available.</p>
  return (
    <div className="space-y-2 rounded-lg border bg-muted/20 p-3" data-testid="leg-route">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-muted-foreground">Where this leg goes</span>
        {route.kind && <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">{KIND_WORD[route.kind]}</span>}
      </div>
      <PlaceLine text={route.origin} label="From" />
      <PlaceLine text={route.destination} label="To" />
      {route.instructions && <p className="text-xs text-muted-foreground">{route.instructions}</p>}
      {route.source === 'verified' && (
        <p className="inline-flex items-center gap-1 text-xs text-success-foreground">
          <CircleCheck className="size-3.5" /> The terms match the hash on-chain
        </p>
      )}
      {route.source === 'mismatch' && (
        <p className="inline-flex items-center gap-1 text-xs font-medium text-destructive-foreground">
          <CircleX className="size-3.5" /> These terms differ from the hash on-chain. The chain wins.
        </p>
      )}
      {route.source === 'label' && (
        <p className="inline-flex items-center gap-1 text-xs text-muted-foreground">
          <Tag className="size-3.5" /> Demo label. Sign in to check the terms against the hash on-chain.
        </p>
      )}
    </div>
  )
}

const EDGE_WORD: Record<RouteEdge['kind'], string> = { PICKUP: 'Pickup', HANDOVER: 'Handover', DELIVERY: 'Delivery' }

function nodeIcon(node: RouteNode, leg: Leg | undefined) {
  if (node.role === 'ORIGIN') return Warehouse
  if (node.role === 'BENEFICIARY') return House
  if (leg?.state === 'DISPUTED') return Snowflake
  if (leg?.state === 'OPEN') return Gavel
  return Truck
}

function nodeTitle(node: RouteNode, leg: Leg | undefined) {
  if (node.address) return nameOf(node.address)
  if (node.role === 'BENEFICIARY') return 'Beneficiary without a phone'
  if (leg?.state === 'OPEN') return `Leg ${node.leg} · auction`
  if (leg?.state === 'EXPIRED') return `Leg ${node.leg} · no carrier`
  return `Leg ${node.leg} carrier`
}

function nodeSubtitle(node: RouteNode, leg: Leg | undefined) {
  if (node.role === 'ORIGIN') return 'Warehouse · first custodian'
  if (node.role === 'BENEFICIARY') return node.reached ? 'Received the package' : 'Waiting for delivery'
  if (!leg) return `Leg ${node.leg}`
  if (leg.state === 'OPEN') return leg.bids.length === 0 ? 'No bids yet' : `${leg.bids.length} ${leg.bids.length === 1 ? 'bid' : 'bids'}`
  return `Leg ${leg.leg} · ${jobState(leg.state).label.toLowerCase()}`
}

function EdgeLine({ edge }: { edge: RouteEdge }) {
  const done = edge.seq !== null
  const result = edge.outcome ? outcome(edge.outcome) : null
  const warn = result?.tone === 'warning'
  return (
    <div className="relative mx-1 flex min-w-10 flex-1 items-center self-start pt-5 group-data-[orientation=vertical]/stepper-nav:hidden">
      <div
        className={cn(
          'h-0.5 w-full rounded-full',
          done ? (warn ? 'bg-[repeating-linear-gradient(90deg,var(--warning)_0_6px,transparent_6px_10px)]' : 'bg-primary/70') : 'bg-[repeating-linear-gradient(90deg,var(--border)_0_4px,transparent_4px_8px)]',
        )}
      />
      <span
        className={cn(
          'absolute top-0 left-1/2 inline-flex -translate-x-1/2 items-center gap-1 whitespace-nowrap rounded-full px-1.5 text-[10px] font-medium',
          done ? (warn ? TONE.warning.text : 'text-muted-foreground') : 'text-muted-foreground/70',
        )}
      >
        {done ? warn ? <TriangleAlert className="size-3" /> : <Check className="size-3" /> : <Clock3 className="size-3" />}
        {EDGE_WORD[edge.kind]}
        {edge.seq !== null && edge.kind !== 'PICKUP' ? ` #${edge.seq}` : ''}
      </span>
    </div>
  )
}

function LegDetails({ leg, detail, node, route, locked }: { leg: Leg; detail: PackageDetail; node: RouteNode; route: LegRoute | undefined; locked: boolean }) {
  const state = jobState(leg.state)
  const lowest = leg.bids.reduce<string | null>((min, bid) => (min === null || BigInt(bid.amountWei) < BigInt(min) ? bid.amountWei : min), null)
  const incoming = detail.links.find((link) => link.jobId === leg.jobId && (link.kind === 'PICKUP' || link.kind === 'HANDOVER'))
  const outgoing = incoming ? detail.links.find((link) => link.seq > incoming.seq && (link.kind === 'HANDOVER' || link.kind === 'DELIVERY')) : undefined
  return (
    <div className="grid gap-5 md:grid-cols-5" data-testid={`leg-${leg.leg}`}>
      <div className="space-y-3 md:col-span-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-sm font-semibold">Leg {leg.leg}</h3>
          <ToneBadge tone={state.tone} icon={leg.state === 'DISPUTED' ? 'frozen' : leg.state === 'COMPLETED' ? 'paid' : leg.state === 'OPEN' ? 'auction' : 'pickup'}>
            {state.label}
          </ToneBadge>
        </div>
        <RouteLine route={route} />
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 text-sm">
          <dt className="text-muted-foreground">Carrier</dt>
          <dd className="min-w-0">
            <Account address={leg.state === 'OPEN' ? null : leg.taker} fallback={leg.state === 'OPEN' ? 'Auction open' : 'No carrier'} stacked />
          </dd>
          <dt className="text-muted-foreground">Budget</dt>
          <dd className="font-mono tabular">{eth(leg.budgetWei)}</dd>
          <dt className="text-muted-foreground">{leg.state === 'OPEN' ? 'Best bid' : 'Winning bid'}</dt>
          <dd className="font-mono tabular">{eth(leg.rewardWei)}</dd>
          <dt className="text-muted-foreground">Stake</dt>
          <dd className="font-mono tabular">{eth(leg.requiredStakeWei)}</dd>
          <dt className="text-muted-foreground">Bidding</dt>
          <dd className="tabular">{leg.state === 'OPEN' ? `ends ${until(leg.biddingEndsSec)}` : `ended ${when(leg.biddingEndsSec)}`}</dd>
          {BigInt(leg.paidWei) > 0n && (
            <>
              <dt className="text-muted-foreground">Paid</dt>
              <dd className="font-mono text-money-paid tabular">{eth(leg.paidWei)}</dd>
            </>
          )}
          {BigInt(leg.frozenWei) > 0n && (
            <>
              <dt className="text-muted-foreground">Frozen</dt>
              <dd className="font-mono text-money-frozen tabular">{eth(leg.frozenWei)}</dd>
            </>
          )}
          {BigInt(leg.returnedWei) > 0n && (
            <>
              <dt className="text-muted-foreground">Returned</dt>
              <dd className="font-mono text-money-returned tabular">{eth(leg.returnedWei)}</dd>
            </>
          )}
        </dl>
        {leg.state === 'OPEN' && !locked && <AuctionActions leg={leg} />}
        {!locked && canPublishAgain(detail, leg) && <PublishAgain packageId={detail.summary.packageId} leg={leg} variant="outline" />}
        <div className="flex flex-wrap gap-2 pt-1">
          {incoming && (
            <Button variant="outline" size="sm" nativeButton={false} render={<a href={href.handover(detail.summary.packageId, incoming.seq)} />}>
              Open {incoming.kind === 'PICKUP' ? 'pickup' : `handover #${incoming.seq}`}
            </Button>
          )}
          {outgoing && (
            <Button variant="outline" size="sm" nativeButton={false} render={<a href={href.handover(detail.summary.packageId, outgoing.seq)} />}>
              Open {outgoing.kind === 'DELIVERY' ? 'delivery' : `handover #${outgoing.seq}`}
            </Button>
          )}
          <TxLink hash={leg.createdTx} className="self-center">
            auction tx
          </TxLink>
        </div>
      </div>
      <div className="md:col-span-3">
        <div className="mb-2 flex items-center justify-between">
          <h4 className="text-sm font-medium">Bids</h4>
          <span className="text-xs text-muted-foreground">Lowest bid wins · outbid stakes go back at once</span>
        </div>
        {leg.bids.length === 0 ? (
          <div className="rounded-lg border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">No bids yet.</div>
        ) : (
          <ul className="divide-y rounded-lg border">
            {[...leg.bids].reverse().map((bid) => {
              const best = bid.amountWei === lowest && bid.bidder === leg.taker
              return (
                <li key={bid.txHash} className={cn('flex items-center gap-3 px-3 py-2.5 text-sm', best && 'bg-primary/5')}>
                  <div className="min-w-0 flex-1">
                    <Account address={bid.bidder} />
                  </div>
                  {best && (
                    <ToneBadge tone="primary" icon={leg.state === 'OPEN' ? 'bid' : 'awarded'} size="default">
                      {leg.state === 'OPEN' ? 'Lowest' : 'Winner'}
                    </ToneBadge>
                  )}
                  <span className="font-mono tabular">{eth(bid.amountWei)}</span>
                  <TxLink hash={bid.txHash}>{when(bid.blockTimeSec)}</TxLink>
                </li>
              )
            })}
          </ul>
        )}
        {node.role === 'CARRIER' && leg.state === 'DISPUTED' && (
          <p className="mt-3 flex items-start gap-2 rounded-lg border border-money-frozen/30 bg-money-frozen/5 px-3 py-2.5 text-sm">
            <Snowflake className="mt-0.5 size-4 shrink-0 text-money-frozen" />
            The reward and the stake of this leg are frozen. The package keeps moving; the arbiter decides who gets the money.
          </p>
        )}
      </div>
    </div>
  )
}

/** locked: the NGO withdrew the package, so it offers no auction buttons. */
export function RoutePanel({ detail, locked = false }: { detail: PackageDetail; locked?: boolean }) {
  const { nodes, edges } = detail.route
  const mobile = useIsMobile()
  const current = Math.max(1, nodes.findIndex((node) => node.current) + 1)
  const [selected, setSelected] = useState(current)
  const legOf = (node: RouteNode) => detail.legs.find((leg) => leg.leg === node.leg && leg.kind === 'CUSTODY')
  const routes = useLegRoutes(detail)
  const routeOf = (node: RouteNode) => {
    const leg = legOf(node)
    return leg ? routes.get(leg.jobId) : undefined
  }

  return (
    <Frame data-testid="route">
      <FrameHeader>
        <FrameTitle className="text-base">Route</FrameTitle>
        <FrameDescription>One stop per custodian. Select a stop to see its leg, its bids and its money.</FrameDescription>
      </FrameHeader>
      <FramePanel>
        <Stepper value={selected} onValueChange={setSelected} orientation={mobile ? 'vertical' : 'horizontal'}>
          <StepperNav className="group/stepper-nav gap-0 overflow-x-auto pb-2">
            {nodes.map((node, index) => {
              const leg = legOf(node)
              const Icon = nodeIcon(node, leg)
              const frozen = leg?.state === 'DISPUTED'
              return (
                <StepperItem key={index} step={index + 1} completed={node.reached} className="items-start">
                  <StepperTrigger data-testid="route-node" className="flex min-w-32 flex-col items-center gap-2 rounded-xl px-2 py-1.5 text-center outline-none transition hover:bg-muted/60 focus-visible:ring-3 focus-visible:ring-ring/50 data-[state=active]:bg-muted/70">
                    <StepperIndicator
                      className={cn(
                        'size-10 border-2 bg-card text-muted-foreground shadow-xs',
                        node.reached && 'border-primary/40 bg-primary/10 text-primary data-[state=completed]:bg-primary/10 data-[state=completed]:text-primary data-[state=active]:bg-primary data-[state=active]:text-primary-foreground',
                        !node.reached && 'border-dashed data-[state=active]:bg-muted data-[state=active]:text-foreground',
                        frozen && 'border-money-frozen/60 bg-money-frozen/10 text-money-frozen data-[state=completed]:bg-money-frozen/10 data-[state=completed]:text-money-frozen',
                        node.current && 'ring-4 ring-primary/15',
                      )}
                    >
                      <Icon className="size-[18px]" />
                    </StepperIndicator>
                    <div className="space-y-0.5">
                      <StepperTitle className="max-w-40 truncate text-[13px]">{nodeTitle(node, leg)}</StepperTitle>
                      <StepperDescription className="text-[11px]">{nodeSubtitle(node, leg)}</StepperDescription>
                      {routeOf(node) && (
                        <div className="mx-auto flex max-w-40 items-center justify-center gap-1 text-[11px] text-muted-foreground" title={`${routeOf(node)!.origin} → ${routeOf(node)!.destination}`}>
                          <ArrowRight className="size-3 shrink-0" />
                          <span className="truncate">{parsePlace(routeOf(node)!.destination).name}</span>
                        </div>
                      )}
                      {node.current && <div className="text-[10px] font-semibold tracking-wide text-primary uppercase">Has the package</div>}
                    </div>
                  </StepperTrigger>
                  {index < edges.length && <EdgeLine edge={edges[index]!} />}
                </StepperItem>
              )
            })}
          </StepperNav>
          <StepperPanel className="mt-4 border-t pt-5">
            {nodes.map((node, index) => {
              const leg = legOf(node)
              return (
                <StepperContent key={index} value={index + 1}>
                  {node.role === 'CARRIER' && leg ? (
                    <LegDetails leg={leg} detail={detail} node={node} route={routes.get(leg.jobId)} locked={locked} />
                  ) : node.role === 'ORIGIN' ? (
                    <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
                      <div>
                        <div className="text-muted-foreground">First custodian</div>
                        <Account address={node.address} />
                      </div>
                      <div>
                        <div className="text-muted-foreground">Registered</div>
                        <div className="flex items-center gap-2">
                          {when(detail.summary.registeredAtSec)} <TxLink hash={detail.summary.registeredTx} />
                        </div>
                      </div>
                      <p className="basis-full text-muted-foreground">The NGO holds no leg: the pickup pays nobody.</p>
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
                      <div>
                        <div className="text-muted-foreground">Beneficiary</div>
                        <Account address={node.address} fallback="Without a phone" />
                      </div>
                      <p className="basis-full text-muted-foreground">
                        {node.reached ? 'The beneficiary signed the last handover. That signature paid the last leg.' : 'The last carrier delivers here. The beneficiary signs with its own wallet.'}
                      </p>
                    </div>
                  )}
                </StepperContent>
              )
            })}
          </StepperPanel>
        </Stepper>
      </FramePanel>
    </Frame>
  )
}
