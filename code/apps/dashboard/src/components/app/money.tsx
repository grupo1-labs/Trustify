import type { Overview } from '@poa/protocol'
import { Coins, Landmark, Snowflake, Undo2 } from 'lucide-react'
import { useState } from 'react'
import { Ring } from '@/components/charts/ring'
import { RingCenter } from '@/components/charts/ring-center'
import { RingChart } from '@/components/charts/ring-chart'
import { Frame, FrameDescription, FrameHeader, FramePanel, FrameTitle } from '@/components/reui/frame'
import { Skeleton } from '@/components/ui/skeleton'
import { eth, ethNumber } from '@/lib/format'
import { cn } from '@/lib/utils'

/** Where the escrowed budget went: paid to carriers, frozen for the arbiter, returned, still in escrow. */
export function Money({ totals }: { totals: Overview['totals'] | null }) {
  const [hovered, setHovered] = useState<number | null>(null)
  if (!totals) {
    return (
      <Frame className="h-full">
        <FramePanel className="flex h-full items-center justify-center">
          <Skeleton className="size-44 rounded-full" />
        </FramePanel>
      </Frame>
    )
  }
  const budget = BigInt(totals.budgetWei)
  const paid = BigInt(totals.paidWei)
  const frozen = BigInt(totals.frozenWei)
  const returned = BigInt(totals.returnedWei)
  // Frozen includes the carrier's stake: it is not NGO money, so escrow never goes below zero.
  const escrow = budget > paid + returned + frozen ? budget - paid - returned - frozen : 0n
  const max = Math.max(ethNumber(budget), 1e-9)
  const rows = [
    { key: 'paid', label: 'Paid to carriers', wei: paid, color: 'var(--money-paid)', icon: Coins, hint: 'Rewards of settled legs' },
    { key: 'frozen', label: 'Frozen', wei: frozen, color: 'var(--money-frozen)', icon: Snowflake, hint: 'Reward + stake, for the arbiter' },
    { key: 'returned', label: 'Returned to the NGO', wei: returned, color: 'var(--money-returned)', icon: Undo2, hint: 'Budget minus winning bids' },
    { key: 'escrow', label: 'Still in escrow', wei: escrow, color: 'var(--money-escrow)', icon: Landmark, hint: 'Open and running legs' },
  ]
  return (
    <Frame className="h-full" data-testid="money">
      <FrameHeader>
        <FrameTitle className="text-base">Money</FrameTitle>
        <FrameDescription>
          {eth(totals.budgetWei)} of budget in escrow across {totals.packages} packages
        </FrameDescription>
      </FrameHeader>
      <FramePanel className="flex flex-col items-center gap-6 sm:flex-row">
        <div className="size-44 shrink-0">
          <RingChart
            data={rows.map((row) => ({ label: row.label, value: ethNumber(row.wei), maxValue: max, color: row.color }))}
            size={176}
            strokeWidth={8}
            ringGap={4}
            baseInnerRadius={40}
            hoveredIndex={hovered}
            onHoverChange={setHovered}
          >
            {rows.map((row, index) => (
              <Ring key={row.key} index={index} color={row.color} />
            ))}
            <RingCenter defaultLabel="ETH budget" formatOptions={{ maximumFractionDigits: 3 }} labelClassName="text-[9px] uppercase tracking-wide" valueClassName="text-base font-semibold" />
          </RingChart>
        </div>
        <ul className="w-full space-y-1">
          {rows.map((row, index) => (
            <li
              key={row.key}
              data-testid={`money-${row.key}`}
              onMouseEnter={() => setHovered(index)}
              onMouseLeave={() => setHovered(null)}
              className={cn('flex items-center gap-2.5 rounded-lg px-2 py-1.5 transition-colors', hovered === index && 'bg-muted/70')}
            >
              <span className="flex size-6 items-center justify-center rounded-md" style={{ background: `color-mix(in oklch, ${row.color} 16%, transparent)`, color: row.color }}>
                <row.icon className="size-3.5" />
              </span>
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm leading-tight">{row.label}</div>
                <div className="truncate text-[11px] leading-tight text-muted-foreground">{row.hint}</div>
              </div>
              <span className="shrink-0 font-mono text-sm font-medium tabular">{eth(row.wei)}</span>
            </li>
          ))}
        </ul>
      </FramePanel>
    </Frame>
  )
}
