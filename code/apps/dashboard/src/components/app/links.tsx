import { Check, Copy, ExternalLink } from 'lucide-react'
import { useState } from 'react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { addressUrl, txUrl } from '@/lib/config'
import { short } from '@/lib/format'
import { accountLabel } from '@/lib/labels'
import { cn } from '@/lib/utils'

export function CopyButton({ value, label = 'Copy' }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={label}
            className="inline-flex size-5 items-center justify-center rounded text-muted-foreground transition hover:bg-muted hover:text-foreground"
            onClick={(event) => {
              event.stopPropagation()
              void navigator.clipboard?.writeText(value).catch(() => {})
              setCopied(true)
              setTimeout(() => setCopied(false), 1200)
            }}
          />
        }
      >
        {copied ? <Check className="size-3.5 text-success" /> : <Copy className="size-3.5" />}
      </TooltipTrigger>
      <TooltipContent>{copied ? 'Copied' : label}</TooltipContent>
    </Tooltip>
  )
}

/** A wallet as label + short address, with copy and Etherscan links. */
export function Account({ address, fallback = 'Not assigned yet', className, stacked = false }: { address: string | null; fallback?: string; className?: string; stacked?: boolean }) {
  if (!address || /^0x0+$/.test(address)) return <span className={cn('text-muted-foreground', className)}>{fallback}</span>
  const label = accountLabel(address)
  return (
    <span className={cn('inline-flex min-w-0 items-center gap-1.5', stacked && 'flex-col items-start gap-0', className)}>
      <span className="truncate font-medium text-foreground" title={label?.role}>
        {label?.name ?? short(address)}
      </span>
      <span className="inline-flex items-center gap-0.5 font-mono text-xs text-muted-foreground">
        {short(address)}
        <CopyButton value={address} label="Copy address" />
        <a
          href={addressUrl(address)}
          target="_blank"
          rel="noreferrer"
          aria-label="Open on Etherscan"
          className="inline-flex size-5 items-center justify-center rounded transition hover:bg-muted hover:text-foreground"
          onClick={(event) => event.stopPropagation()}
        >
          <ExternalLink className="size-3" />
        </a>
      </span>
    </span>
  )
}

export function TxLink({ hash, children, className }: { hash: string; children?: React.ReactNode; className?: string }) {
  return (
    <a
      href={txUrl(hash)}
      target="_blank"
      rel="noreferrer"
      onClick={(event) => event.stopPropagation()}
      className={cn('inline-flex items-center gap-1 rounded-md font-mono text-xs text-muted-foreground transition hover:text-primary', className)}
    >
      {children ?? `tx ${short(hash, 4, 3)}`}
      <ExternalLink className="size-3" />
    </a>
  )
}
