import type { Overview } from '@poa/protocol'
import { House, Package, Truck, Warehouse } from 'lucide-react'
import { Frame, FramePanel } from '@/components/reui/frame'
import { IconTile } from '@/components/reui/icon-tile'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'

function Kpi({ label, value, hint, icon, tint, testId }: { label: string; value: number | null; hint: string; icon: React.ReactNode; tint: string; testId: string }) {
  return (
    <Frame spacing="sm" className="h-full" data-testid={testId}>
      <FramePanel className="flex h-full flex-col justify-between gap-4">
        <div className="flex items-center justify-between">
          <span className="text-sm text-muted-foreground">{label}</span>
          <IconTile variant="soft" size="sm" className={tint}>
            {icon}
          </IconTile>
        </div>
        <div>
          {value === null ? <Skeleton className="h-9 w-12" /> : <div className="text-3xl font-semibold tracking-tight tabular">{value}</div>}
          <div className="mt-1 text-xs text-muted-foreground">{hint}</div>
        </div>
      </FramePanel>
    </Frame>
  )
}

export function Kpis({ totals }: { totals: Overview['totals'] | null }) {
  return (
    <div className={cn('grid grid-cols-2 gap-3')}>
      <Kpi testId="kpi-packages" label="Packages" value={totals?.packages ?? null} hint="Registered by the NGO" icon={<Package />} tint="text-primary" />
      <Kpi testId="kpi-transit" label="In transit" value={totals?.inTransit ?? null} hint="A carrier holds them" icon={<Truck />} tint="text-info" />
      <Kpi testId="kpi-origin" label="At the warehouse" value={totals?.atOrigin ?? null} hint="Auction or awaiting pickup" icon={<Warehouse />} tint="text-warning" />
      <Kpi testId="kpi-delivered" label="Delivered" value={totals?.delivered ?? null} hint="Signed by the beneficiary" icon={<House />} tint="text-success" />
    </div>
  )
}
