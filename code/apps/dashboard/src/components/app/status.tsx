import type { PackageStatus } from '@poa/protocol'
import { Badge } from '@/components/reui/badge'
import { STATUS, type IconName, type Tone } from '@/lib/describe'
import { BADGE, ICONS } from './icons'
import { cn } from '@/lib/utils'

const STATUS_ICON: Record<PackageStatus, IconName> = {
  AT_ORIGIN: 'registered',
  AUCTION: 'auction',
  AWAITING_PICKUP: 'awarded',
  IN_TRANSIT: 'pickup',
  DELIVERED: 'delivered',
  PENDING_VERIFICATION: 'verify',
  VERIFIED: 'verify',
  DISPUTED: 'ruling',
  NOT_DELIVERED: 'rejected',
}

export function ToneBadge({ tone, icon, children, className, size = 'lg' }: { tone: Tone; icon?: IconName; children: React.ReactNode; className?: string; size?: 'default' | 'lg' | 'xl' }) {
  const Icon = icon ? ICONS[icon] : null
  return (
    <Badge variant={BADGE[tone]} size={size} radius="full" className={cn('gap-1 whitespace-nowrap', className)}>
      {Icon && <Icon className="size-3" aria-hidden="true" />}
      {children}
    </Badge>
  )
}

/** Package state: colour, icon and word together. A warning icon joins when the package has an alert. */
export function StatusBadge({ status, alert = false, size }: { status: PackageStatus; alert?: boolean; size?: 'default' | 'lg' | 'xl' }) {
  const meta = STATUS[status]
  return (
    <ToneBadge tone={alert && meta.tone !== 'success' ? 'warning' : meta.tone} icon={alert && meta.tone !== 'success' ? 'exception' : STATUS_ICON[status]} size={size}>
      {meta.label}
    </ToneBadge>
  )
}
