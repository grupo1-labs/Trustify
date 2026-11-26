import type { PackageDetail, StoredEvent } from '@poa/protocol'
import { ChevronRight, LoaderCircle } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Frame, FrameDescription, FrameHeader, FramePanel, FrameTitle } from '@/components/reui/frame'
import { Timeline, TimelineContent, TimelineDate, TimelineHeader, TimelineIndicator, TimelineItem, TimelineSeparator, TimelineTitle } from '@/components/reui/timeline'
import { Button } from '@/components/ui/button'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { href } from '@/hooks/use-route'
import { describe, legsOf, type Category } from '@/lib/describe'
import { when } from '@/lib/format'
import { cn } from '@/lib/utils'
import { ICONS, TONE } from './icons'
import { TxLink } from './links'

type Filter = 'all' | Category

const FILTERS: Array<{ value: Filter; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'handover', label: 'Handovers' },
  { value: 'money', label: 'Money' },
  { value: 'auction', label: 'Auctions' },
]

/** confirming: events from this browser's receipts that the index does not hold yet. */
export function Activity({ detail, confirming = [] }: { detail: PackageDetail; confirming?: readonly StoredEvent[] }) {
  const unconfirmed = new Set(confirming.map((event) => `${event.txHash}:${event.logIndex}`))
  const [filter, setFilter] = useState<Filter>('all')
  const legs = useMemo(() => legsOf(detail), [detail])
  const items = useMemo(
    () =>
      detail.activity
        .map((event) => ({ event, text: describe(event, detail, legs) }))
        .filter(({ text }) => filter === 'all' || text.category === filter || (filter === 'money' && text.icon === 'awarded')),
    [detail, legs, filter],
  )

  return (
    <Frame data-testid="activity">
      <FrameHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <FrameTitle className="text-base">Activity</FrameTitle>
          <FrameDescription>Every event of the package on Sepolia, in order. Each one links to its transaction.</FrameDescription>
        </div>
        <ToggleGroup
          value={[filter]}
          onValueChange={(value: unknown[]) => value[0] && setFilter(value[0] as Filter)}
          variant="outline"
          size="sm"
          data-testid="activity-filter"
        >
          {FILTERS.map((item) => (
            <ToggleGroupItem key={item.value} value={item.value} className="px-3">
              {item.label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </FrameHeader>
      <FramePanel>
        <Timeline value={items.length} className="ps-1">
          {items.map(({ event, text }, index) => {
            const Icon = ICONS[text.icon]
            const tone = TONE[text.tone]
            return (
              <TimelineItem key={`${event.blockNumber}-${event.logIndex}`} step={index + 1} className="group-data-[orientation=vertical]/timeline:ms-10" data-testid="activity-item">
                <TimelineHeader>
                  <TimelineSeparator className="group-data-[orientation=vertical]/timeline:-left-7 group-data-[orientation=vertical]/timeline:h-[calc(100%-1.75rem-0.25rem)] group-data-[orientation=vertical]/timeline:translate-y-7.5 bg-border" />
                  <TimelineDate className="mb-0.5 tabular">{when(event.blockTimeSec)}</TimelineDate>
                  <TimelineTitle className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span>{text.title}</span>
                    {unconfirmed.has(`${event.txHash}:${event.logIndex}`) && (
                      <span className="inline-flex items-center gap-1 text-xs font-normal text-muted-foreground" data-testid="activity-confirming">
                        <LoaderCircle className="size-3 animate-spin" /> confirming
                      </span>
                    )}
                  </TimelineTitle>
                  <TimelineIndicator className={cn('flex size-7 items-center justify-center border-0 group-data-[orientation=vertical]/timeline:-left-7', tone.soft, tone.text, 'ring-1', tone.ring)}>
                    <Icon className="size-3.5" />
                  </TimelineIndicator>
                </TimelineHeader>
                <TimelineContent className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                  <span className={cn(text.category === 'handover' && text.tone !== 'success' && tone.text)}>{text.detail}</span>
                  <span className="flex items-center gap-2">
                    {text.seq !== null && (
                      <Button data-testid="open-handover" variant="outline" size="xs" className="gap-0.5" nativeButton={false} render={<a href={href.handover(detail.summary.packageId, text.seq)} />}>
                        Open <ChevronRight className="size-3" />
                      </Button>
                    )}
                    <TxLink hash={event.txHash} />
                  </span>
                </TimelineContent>
              </TimelineItem>
            )
          })}
        </Timeline>
        {items.length === 0 && <p className="py-6 text-center text-sm text-muted-foreground">No events of this kind yet.</p>}
      </FramePanel>
    </Frame>
  )
}
