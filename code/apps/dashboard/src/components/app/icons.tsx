import {
  ArrowRightLeft,
  Award,
  Ban,
  CircleDot,
  Coins,
  Gavel,
  HandCoins,
  House,
  Package,
  Scale,
  ShieldCheck,
  Siren,
  Snowflake,
  TimerOff,
  TriangleAlert,
  Truck,
  Undo2,
  Wallet,
  type LucideIcon,
} from 'lucide-react'
import type { IconName, Tone } from '@/lib/describe'

export const ICONS: Record<IconName, LucideIcon> = {
  registered: Package,
  auction: Gavel,
  bid: HandCoins,
  awarded: Award,
  expired: TimerOff,
  pickup: Truck,
  handover: ArrowRightLeft,
  delivered: House,
  rejected: Ban,
  incident: Siren,
  exception: TriangleAlert,
  paid: Coins,
  frozen: Snowflake,
  ruling: Scale,
  returned: Undo2,
  state: CircleDot,
  verify: ShieldCheck,
  withdraw: Wallet,
}

/** Text and soft background of each tone. A tone always travels with an icon and a word. */
export const TONE: Record<Tone, { text: string; soft: string; ring: string; dot: string }> = {
  neutral: { text: 'text-muted-foreground', soft: 'bg-muted', ring: 'ring-border', dot: 'bg-muted-foreground/60' },
  primary: { text: 'text-primary', soft: 'bg-primary/10', ring: 'ring-primary/25', dot: 'bg-primary' },
  success: { text: 'text-success-foreground', soft: 'bg-success/12', ring: 'ring-success/30', dot: 'bg-success' },
  info: { text: 'text-info-foreground', soft: 'bg-info/12', ring: 'ring-info/30', dot: 'bg-info' },
  warning: { text: 'text-warning-foreground', soft: 'bg-warning/15', ring: 'ring-warning/35', dot: 'bg-warning' },
  destructive: { text: 'text-destructive-foreground', soft: 'bg-destructive/10', ring: 'ring-destructive/30', dot: 'bg-destructive' },
  returned: { text: 'text-money-returned', soft: 'bg-money-returned/12', ring: 'ring-money-returned/30', dot: 'bg-money-returned' },
}

export const BADGE: Record<Tone, 'secondary' | 'primary-light' | 'success-light' | 'info-light' | 'warning-light' | 'destructive-light' | 'invert-light'> = {
  neutral: 'secondary',
  primary: 'primary-light',
  success: 'success-light',
  info: 'info-light',
  warning: 'warning-light',
  destructive: 'destructive-light',
  returned: 'invert-light',
}
