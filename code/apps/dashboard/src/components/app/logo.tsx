import { cn } from '@/lib/utils'

/** Trustify mark: a package whose lid is a check mark. */
export function Logo({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={cn('size-8', className)} aria-hidden="true">
      <defs>
        <linearGradient id="poa-mark" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="var(--primary)" />
          <stop offset="1" stopColor="color-mix(in oklch, var(--primary), var(--money-frozen) 45%)" />
        </linearGradient>
      </defs>
      <rect x="1" y="1" width="30" height="30" rx="9" fill="url(#poa-mark)" />
      <path d="M9 13.5 16 10l7 3.5v8L16 25l-7-3.5z" fill="none" stroke="var(--primary-foreground)" strokeWidth="1.8" strokeLinejoin="round" opacity=".55" />
      <path d="m12 16.5 3 3 6-6.5" fill="none" stroke="var(--primary-foreground)" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}
