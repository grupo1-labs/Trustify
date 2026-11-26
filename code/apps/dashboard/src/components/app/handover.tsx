import { deviceIdOf, type Link, type PackageDetail } from '@poa/protocol'
import { ChevronDown, CircleCheck, CircleDashed, CircleX, Eraser, Eye, LoaderCircle, MapPin, ScanLine, ShieldCheck, Smartphone, Wallet } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import type { Hex } from 'viem'
import { Alert, AlertDescription, AlertTitle } from '@/components/reui/alert'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { useSession } from '@/hooks/use-session'
import { CHECKS, downloadPhotos, loadBundle, runChecks, type PhotoFile } from '@/lib/checks'
import { blockUrl } from '@/lib/config'
import { outcome } from '@/lib/describe'
import { bytes, clock, coordinates, short, when } from '@/lib/format'
import { nameOf } from '@/lib/labels'
import { cn } from '@/lib/utils'
import { overall, type BundleLink, type CheckId, type CheckResult, type CheckState } from '@/lib/verify'
import { Account, CopyButton, TxLink } from './links'
import { PhotoViewer, type ViewerPhoto } from './photo-viewer'
import { ToneBadge } from './status'

// Photos are cached per tab: each photo download enters the access log once per visit.
const photoCache = new Map<string, Promise<Map<Hex, PhotoFile>>>()

export const CHECK_STATE: Record<CheckState, { label: string; icon: typeof CircleCheck; className: string }> = {
  checking: { label: 'Checking', icon: LoaderCircle, className: 'text-muted-foreground [&_svg]:animate-spin' },
  verified: { label: 'Verified', icon: CircleCheck, className: 'text-success-foreground' },
  mismatch: { label: 'Mismatch', icon: CircleX, className: 'text-destructive-foreground' },
  erased: { label: 'Photo erased', icon: Eraser, className: 'text-warning-foreground' },
  unavailable: { label: 'Not available', icon: CircleDashed, className: 'text-muted-foreground' },
}

function CheckRow({ title, result }: { title: string; result: CheckResult | undefined }) {
  const state = CHECK_STATE[result?.state ?? 'checking']
  return (
    <li className="flex items-start gap-3 py-2.5" data-testid={`check-${title}`} data-state={result?.state ?? 'checking'}>
      <span className={cn('mt-0.5', state.className)}>
        <state.icon className="size-[18px]" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-sm font-medium">{title}</span>
          <span className={cn('text-xs font-semibold', state.className)}>{state.label}</span>
        </div>
        {result && <p className="mt-0.5 text-xs text-muted-foreground">{result.detail}</p>}
      </div>
    </li>
  )
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-0.5 text-sm">{children}</div>
    </div>
  )
}

function Hash({ label, value }: { label: string; value: string }) {
  return (
    <div className="grid grid-cols-[9rem_1fr_auto] items-center gap-2 py-1">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="truncate font-mono text-xs" title={value}>
        {value}
      </span>
      <CopyButton value={value} />
    </div>
  )
}

function useHandoverData(detail: PackageDetail, link: Link | undefined) {
  const { session } = useSession()
  const [bundle, setBundle] = useState<BundleLink | null>(null)
  const [photos, setPhotos] = useState<Map<Hex, PhotoFile> | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [results, setResults] = useState<Map<CheckId, CheckResult>>(new Map())
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    if (!link) return
    let cancelled = false
    setResults(new Map())
    setBundle(null)
    setPhotos(null)
    setLoadError(null)
    setLoading(true)
    void (async () => {
      let found: BundleLink | null = null
      let files: Map<Hex, PhotoFile> | null = null
      if (session) {
        try {
          const full = await loadBundle(detail.summary.packageId, session.token)
          found = full.links.find((item) => item.record.seq === link.seq) ?? null
          if (found) {
            const photoKey = `${session.token}/${link.txHash}`
            if (!photoCache.has(photoKey)) photoCache.set(photoKey, downloadPhotos(found, session.token))
            files = await photoCache.get(photoKey)!
          }
        } catch (error) {
          setLoadError((error as Error).message)
        }
      }
      if (cancelled) return
      setBundle(found)
      setPhotos(files)
      setLoading(false)
      await runChecks(detail, link, found, files, (result) => {
        if (!cancelled) setResults((current) => new Map(current).set(result.id, result))
      })
    })()
    return () => {
      cancelled = true
    }
  }, [detail, link, session])

  return { session, bundle, photos, results, loading, loadError }
}

export function HandoverDrawer({ detail, seq, onClose }: { detail: PackageDetail; seq: number | null; onClose: () => void }) {
  const link = detail.links.find((item) => item.seq === seq)
  return (
    <Sheet open={seq !== null && !!link} onOpenChange={(open) => !open && onClose()}>
      <SheetContent side="right" className="w-full gap-0 overflow-y-auto p-0 data-[side=right]:sm:max-w-2xl" data-testid="handover-drawer">
        {link && <HandoverBody detail={detail} link={link} />}
      </SheetContent>
    </Sheet>
  )
}

function HandoverBody({ detail, link }: { detail: PackageDetail; link: Link }) {
  const { session, bundle, photos, results, loading, loadError } = useHandoverData(detail, link)
  const { signIn, signingIn } = useSession()
  const manifest = bundle?.manifest
  const result = outcome(link.outcome)
  const title = link.kind === 'PICKUP' ? 'Pickup' : link.kind === 'DELIVERY' ? 'Delivery' : link.kind === 'REJECTION' ? `Rejected handover #${link.seq}` : link.kind === 'INCIDENT' ? `Incident report #${link.seq}` : `Handover #${link.seq}`
  const state = overall(CHECKS.map((check) => results.get(check.id) ?? { id: check.id, state: 'checking' as const, detail: '' }))
  const summary = CHECK_STATE[state]
  const [viewing, setViewing] = useState<number | null>(null)
  const devices = useMemo(() => {
    const map = new Map<string, { role: string; model: string; address: string }>()
    for (const participant of manifest?.participants ?? []) {
      map.set(deviceIdOf(participant.certificate.devicePublicKey), { role: participant.role, model: participant.context.model, address: participant.address })
    }
    return map
  }, [manifest])
  const changed = manifest?.contents.filter((item) => item.receivedQuantity !== item.declaredQuantity) ?? []
  // The photos that can open in the viewer: downloaded, in the order of the manifest.
  const photoCheckState = results.get('photos')?.state
  const viewerPhotos: Array<ViewerPhoto & { id: string }> = (manifest?.evidence.items ?? []).flatMap((item) => {
    const file = photos?.get(item.metadata.sha256)
    if (!file?.url) return []
    const device = devices.get(item.deviceId)
    const role = device ? `${device.role.charAt(0)}${device.role.slice(1).toLowerCase()}` : 'Participant'
    return [
      {
        id: item.metadata.evidenceId,
        url: file.url,
        alt: `Photo by the ${device?.role.toLowerCase() ?? 'participant'}`,
        title: `${role} · ${clock(item.metadata.capturedAt)}`,
        detail: `${device?.model ?? 'Unknown device'} · ${bytes(item.metadata.sizeBytes)}`,
        verified: file.state === 'loaded' && photoCheckState !== undefined && photoCheckState !== 'mismatch',
      },
    ]
  })

  return (
    <>
      <SheetHeader className="sticky top-0 z-10 gap-3 border-b bg-background/85 px-6 py-5 backdrop-blur-xl">
        <div className="flex flex-wrap items-center gap-2 pr-8">
          <SheetTitle className="text-lg">
            {title} · {when(link.blockTimeSec)}
          </SheetTitle>
        </div>
        <SheetDescription className="sr-only">Details and browser checks of one handover of the package.</SheetDescription>
        <div className="flex flex-wrap items-center gap-2">
          <ToneBadge tone={result.tone} icon={result.tone === 'success' ? 'delivered' : result.tone === 'warning' ? 'exception' : 'rejected'} size="xl">
            {result.label}
            {changed.length > 0 && ` · ${changed.map((item) => `${item.receivedQuantity} of ${item.declaredQuantity}`).join(', ')}`}
          </ToneBadge>
          <span className={cn('inline-flex items-center gap-1.5 text-xs font-semibold', summary.className)} data-testid="overall-state" data-state={state}>
            <summary.icon className="size-4" /> {state === 'verified' ? 'All checks passed' : summary.label}
          </span>
        </div>
      </SheetHeader>

      <div className="space-y-7 px-6 py-6">
        <section className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="From">
            <Account address={link.from} stacked />
          </Field>
          <Field label="To">
            <Account address={link.to} stacked fallback="Beneficiary without a phone" />
          </Field>
          <Field label="Recorded">
            <span className="flex flex-wrap items-center gap-2">
              <a href={blockUrl(link.blockNumber)} target="_blank" rel="noreferrer" className="tabular hover:text-primary">
                Block {link.blockNumber.toLocaleString('en-GB')}
              </a>
              <TxLink hash={link.txHash} />
            </span>
          </Field>
          <Field label="Proximity">
            {manifest ? (
              <span className="inline-flex items-center gap-1.5">
                <ScanLine className="size-4 text-primary" />
                {manifest.proximity.level} · mutual QR{manifest.proximity.distanceM !== null ? ` · ${manifest.proximity.distanceM} m apart` : ''} · location {manifest.proximity.locationStatus.toLowerCase()}
              </span>
            ) : (
              <span className="text-muted-foreground">In the manifest</span>
            )}
          </Field>
        </section>

        {!session && (
          <Alert variant="info" data-testid="sign-in-hint">
            <Wallet />
            <AlertTitle>Sign in to see the manifest and the photos</AlertTitle>
            <AlertDescription>
              The chain checks run without signing in. The manifest and the photos are restricted data: only the NGO, the arbiter and the participants read them.
              <Button size="sm" className="mt-2 w-fit" onClick={() => void signIn()} disabled={signingIn}>
                {signingIn ? 'Check your wallet…' : 'Sign in with MetaMask'}
              </Button>
            </AlertDescription>
          </Alert>
        )}
        {loadError && (
          <Alert variant="warning">
            <CircleDashed />
            <AlertTitle>Evidence not available</AlertTitle>
            <AlertDescription>{loadError}</AlertDescription>
          </Alert>
        )}
        {session && !loading && !bundle && !loadError && (
          <Alert variant="warning" data-testid="evidence-unavailable">
            <CircleDashed />
            <AlertTitle>Evidence not available</AlertTitle>
            <AlertDescription>This API has no manifest for this handover. It may come from a test run on another server. The on-chain checks still ran.</AlertDescription>
          </Alert>
        )}

        {manifest && (
          <section className="space-y-3">
            <h3 className="text-sm font-semibold">Contents</h3>
            <div className="overflow-hidden rounded-xl border">
              <table className="w-full text-sm">
                <thead className="bg-muted/50 text-xs text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2 text-left font-medium">Item</th>
                    <th className="px-3 py-2 text-right font-medium">Declared</th>
                    <th className="px-3 py-2 text-right font-medium">Received</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {manifest.contents.map((item) => {
                    const short = item.receivedQuantity !== item.declaredQuantity
                    return (
                      <tr key={item.itemId} className={cn(short && 'bg-warning/8')} data-testid="content-row">
                        <td className="px-3 py-2">{item.description}</td>
                        <td className="px-3 py-2 text-right tabular">{item.declaredQuantity}</td>
                        <td className={cn('px-3 py-2 text-right font-medium tabular', short && 'text-warning-foreground')}>{item.receivedQuantity}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
            {manifest.exception && (
              <div className="rounded-xl border border-warning/35 bg-warning/8 px-4 py-3 text-sm">
                <div className="font-medium text-warning-foreground">
                  {manifest.exception.reasonClass.charAt(0) + manifest.exception.reasonClass.slice(1).toLowerCase()}: “{manifest.exception.description}”
                </div>
                {manifest.senderPosition && (
                  <div className="mt-1.5 text-muted-foreground">
                    Sender’s position: <span className="font-medium text-foreground">{manifest.senderPosition.position === 'CONTESTED' ? 'contests' : 'acknowledges'}</span> · “{manifest.senderPosition.statement}”
                  </div>
                )}
              </div>
            )}
          </section>
        )}

        {manifest && (
          <section className="space-y-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="text-sm font-semibold">Photos ({manifest.evidence.items.length})</h3>
              <span className="inline-flex items-center gap-1 text-xs text-muted-foreground" data-testid="access-log-note">
                <Eye className="size-3.5" /> Opening a handover downloads its photos. Each download is written to the access log.
              </span>
            </div>
            <div className="grid grid-cols-2 gap-3">
              {manifest.evidence.items.map((item) => {
                const position = viewerPhotos.findIndex((p) => p.id === item.metadata.evidenceId)
                const file = photos?.get(item.metadata.sha256)
                const device = devices.get(item.deviceId)
                const photoCheck = results.get('photos')
                const verified = file?.state === 'loaded' && photoCheck?.state !== undefined && photoCheck.state !== 'mismatch'
                return (
                  <figure key={item.metadata.evidenceId} className="overflow-hidden rounded-xl border bg-card" data-testid="photo">
                    <div className="aspect-[4/3] bg-muted">
                      {file?.url ? (
                        <button
                          type="button"
                          className="block size-full cursor-zoom-in overflow-hidden"
                          onClick={() => setViewing(position)}
                          aria-label="View the photo"
                          data-testid="photo-open"
                        >
                          <img src={file.url} alt={`Photo by the ${device?.role.toLowerCase() ?? 'participant'}`} className="size-full object-cover transition hover:scale-[1.02]" />
                        </button>
                      ) : file ? (
                        <div className="flex size-full flex-col items-center justify-center gap-1 text-xs text-muted-foreground">
                          <Eraser className="size-5" /> {file.state === 'erased' ? 'Photo erased' : 'Not available'}
                        </div>
                      ) : (
                        <Skeleton className="size-full rounded-none" />
                      )}
                    </div>
                    <figcaption className="space-y-1 px-3 py-2.5 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium">
                          {device ? `${device.role.charAt(0)}${device.role.slice(1).toLowerCase()}` : 'Participant'} · {clock(item.metadata.capturedAt)}
                        </span>
                        {verified ? (
                          <span className="inline-flex items-center gap-1 text-success-foreground">
                            <CircleCheck className="size-3.5" /> hash matches
                          </span>
                        ) : photoCheck?.state === 'mismatch' ? (
                          <span className="inline-flex items-center gap-1 text-destructive-foreground">
                            <CircleX className="size-3.5" /> check failed
                          </span>
                        ) : null}
                      </div>
                      <div className="flex items-center gap-1 text-muted-foreground">
                        <Smartphone className="size-3" /> {device?.model ?? 'Unknown device'} · {bytes(item.metadata.sizeBytes)}
                      </div>
                      {item.metadata.location && (
                        <div className="flex items-center gap-1 text-muted-foreground">
                          <MapPin className="size-3" /> {coordinates(item.metadata.location.latE7, item.metadata.location.lonE7)} · ±{item.metadata.location.accuracyM} m
                        </div>
                      )}
                    </figcaption>
                  </figure>
                )
              })}
            </div>
            <p className="text-xs text-muted-foreground">Simulated photos and metadata for the demo. The hashes, signatures and chain records are real.</p>
            <PhotoViewer photos={viewerPhotos} index={viewing} onIndex={setViewing} />
          </section>
        )}

        <section className="space-y-1" data-testid="checks">
          <div className="flex items-center gap-2">
            <ShieldCheck className="size-4 text-primary" />
            <h3 className="text-sm font-semibold">Verification</h3>
            <span className="text-xs text-muted-foreground">run in your browser against Sepolia</span>
          </div>
          <ul className="divide-y">
            {CHECKS.map((check) => (
              <CheckRow key={check.id} title={check.title} result={results.get(check.id)} />
            ))}
          </ul>
          {state === 'mismatch' && (
            <Alert variant="destructive" className="mt-2" data-testid="mismatch-banner">
              <CircleX />
              <AlertTitle>The chain wins</AlertTitle>
              <AlertDescription>The off-chain data differs from what was signed and recorded on Sepolia. Treat the on-chain record as the truth and report the difference.</AlertDescription>
            </Alert>
          )}
        </section>

        <Collapsible>
          <CollapsibleTrigger render={<button type="button" className="group flex w-full items-center justify-between rounded-lg border px-4 py-3 text-sm font-medium transition hover:bg-muted/50" />}>
            Technical details
            <span className="flex items-center gap-1 text-xs font-normal text-muted-foreground">
              hashes, signatures, raw manifest <ChevronDown className="size-4 transition group-data-[panel-open]:rotate-180" />
            </span>
          </CollapsibleTrigger>
          <CollapsibleContent className="space-y-4 pt-4">
            <div className="rounded-lg border px-3 py-2">
              <Hash label="Head (EIP-712 digest)" value={link.head} />
              <Hash label="Previous head" value={link.prevHead} />
              <Hash label="Manifest hash" value={link.manifestHash} />
              <Hash label="Evidence root" value={link.evidenceRoot} />
              <Hash label="Contents root" value={link.contentsRoot} />
              <Hash label="Challenge" value={link.challenge} />
              <Hash label="Transaction" value={link.txHash} />
            </div>
            {bundle && (
              <div className="rounded-lg border px-3 py-2">
                {bundle.finalization.approvals.map((approval) => (
                  <Hash key={approval.role} label={`${approval.role.toLowerCase()} · ${nameOf(approval.address)}`} value={approval.participantSignature} />
                ))}
                <Hash label="notary" value={bundle.finalization.notarySignature} />
              </div>
            )}
            {manifest && (
              <pre className="max-h-96 overflow-auto rounded-lg border bg-muted/40 p-3 font-mono text-[11px] leading-relaxed" data-testid="raw-manifest">
                {JSON.stringify(manifest, null, 2)}
              </pre>
            )}
            {!manifest && <p className="text-xs text-muted-foreground">Sign in to see the signatures and the raw manifest. Session id and challenge: {short(link.challenge)}.</p>}
          </CollapsibleContent>
        </Collapsible>
      </div>
    </>
  )
}
