import type { Alert } from '@poa/protocol'
import { ArrowRight, CircleCheck } from 'lucide-react'
import { Frame, FrameDescription, FrameHeader, FramePanel, FrameTitle } from '@/components/reui/frame'
import { IconTile } from '@/components/reui/icon-tile'
import { Skeleton } from '@/components/ui/skeleton'
import { useNow } from '@/hooks/use-poll'
import { href } from '@/hooks/use-route'
import { describeAlert } from '@/lib/describe'
import { packageLabel } from '@/lib/labels'
import { cn } from '@/lib/utils'
import { ICONS, TONE } from './icons'
import { ToneBadge } from './status'

const SEVERITY_WORD = { critical: 'Action needed', warning: 'Check', info: 'For your information' } as const

export function Attention({ alerts, loading }: { alerts: Alert[] | null; loading: boolean }) {
  const now = useNow(30_000)
  const count = alerts?.length ?? 0
  return (
    <Frame data-testid="attention" className="h-full">
      <FrameHeader className="flex flex-row items-center justify-between gap-3">
        <div>
          <FrameTitle className="flex items-center gap-2 text-base">
            Needs your attention
            {alerts && (
              <span className={cn('rounded-full px-2 py-0.5 text-xs font-semibold tabular', count > 0 ? 'bg-destructive/10 text-destructive-foreground' : 'bg-success/12 text-success-foreground')}>{count}</span>
            )}
          </FrameTitle>
          <FrameDescription>Frozen money, incidents and auctions that need a decision.</FrameDescription>
        </div>
      </FrameHeader>
      <FramePanel className="p-0">
        {loading && !alerts ? (
          <div className="space-y-3 p-4">
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-12 w-full" />
          </div>
        ) : count === 0 ? (
          <div className="flex items-center gap-3 p-5 text-sm text-muted-foreground">
            <IconTile variant="soft" className="text-success">
              <CircleCheck />
            </IconTile>
            Nothing needs your attention. Every leg is on track.
          </div>
        ) : (
          <ul className="divide-y">
            {alerts!.map((alert, i) => {
              const text = describeAlert(alert, now)
              const Icon = ICONS[text.icon]
              const label = packageLabel(alert.packageId)
              const to = alert.seq && alert.kind === 'LEG_FROZEN' ? href.handover(alert.packageId, alert.seq) : href.package(alert.packageId)
              return (
                <li key={`${alert.packageId}-${alert.kind}-${alert.jobId}-${i}`}>
                  <a
                    href={to}
                    data-testid="attention-item"
                    className="group flex items-center gap-3.5 px-4 py-3.5 transition-colors hover:bg-muted/50 focus-visible:bg-muted/60 focus-visible:outline-none"
                  >
                    <IconTile variant="soft" className={cn('shrink-0', TONE[text.tone].text)}>
                      <Icon />
                    </IconTile>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="font-mono text-xs font-semibold text-foreground">{label.name}</span>
                        <span className="truncate text-sm font-medium">{text.title}</span>
                      </div>
                      <div className="mt-0.5 truncate text-sm text-muted-foreground">{text.detail}</div>
                    </div>
                    <ToneBadge tone={text.tone} size="default" className="hidden md:inline-flex">
                      {SEVERITY_WORD[alert.severity]}
                    </ToneBadge>
                    <span className="flex items-center gap-1 text-sm font-medium text-muted-foreground transition group-hover:text-primary">
                      Open <ArrowRight className="size-4 transition group-hover:translate-x-0.5" />
                    </span>
                  </a>
                </li>
              )
            })}
          </ul>
        )}
      </FramePanel>
    </Frame>
  )
}
