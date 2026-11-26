import type { IndexerStatus } from '@poa/protocol'
import { Copy, ExternalLink, LogOut, Moon, ShieldCheck, Sun, Wallet } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useNow } from '@/hooks/use-poll'
import { href } from '@/hooks/use-route'
import { useSession } from '@/hooks/use-session'
import type { Theme } from '@/hooks/use-theme'
import { addressUrl, config, profile } from '@/lib/config'
import { ago, short } from '@/lib/format'
import { nameOf } from '@/lib/labels'
import { cn } from '@/lib/utils'
import { Logo } from './logo'

function SyncPill({ status, error }: { status: IndexerStatus | null; error: Error | null }) {
  const now = useNow(1000)
  const age = status?.syncedAt ? now - status.syncedAt : null
  const tone = error || age === null ? 'bg-destructive' : age < 60_000 ? 'bg-success' : age < 300_000 ? 'bg-warning' : 'bg-destructive'
  const text = error ? 'indexer offline' : age === null ? 'not synced yet' : `synced ${ago(status!.syncedAt!, now)}`
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <div
            data-testid="sync-pill"
            className="hidden items-center gap-2 rounded-full border bg-card/70 px-3 py-1.5 text-xs text-muted-foreground shadow-xs sm:inline-flex"
          />
        }
      >
        <span className="relative flex size-2">
          {!error && age !== null && age < 60_000 && <span className={cn('absolute inline-flex size-full animate-ping rounded-full opacity-60', tone)} />}
          <span className={cn('relative inline-flex size-2 rounded-full', tone)} />
        </span>
        <span className="font-medium text-foreground">{config.networkName}</span>
        <span aria-hidden="true">·</span>
        <span className="tabular">{text}</span>
      </TooltipTrigger>
      <TooltipContent className="max-w-64">
        {status?.syncedBlock ? `Indexed up to block ${status.syncedBlock.toLocaleString('en-GB')}, ${status.confirmations} blocks behind the chain head. ${status.events} events.` : 'The indexer has not synced yet.'}
      </TooltipContent>
    </Tooltip>
  )
}

function WalletButton() {
  const { session, signingIn, signIn, signOut, error } = useSession()
  if (!session) {
    return (
      <Tooltip>
        <TooltipTrigger
          render={
            <Button data-testid="sign-in" size="sm" onClick={() => void signIn()} disabled={signingIn} className="gap-1.5 rounded-full px-3.5" />
          }
        >
          <Wallet className="size-4" />
          {signingIn ? 'Check your wallet…' : 'Sign in'}
        </TooltipTrigger>
        <TooltipContent className="max-w-64">{error ?? 'Sign in with MetaMask to open manifests and photos. Everything else is public.'}</TooltipContent>
      </Tooltip>
    )
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={<Button data-testid="account-menu" variant="outline" size="sm" className="gap-2 rounded-full pl-1.5 pr-3" />}
      >
        <span className="flex size-5 items-center justify-center rounded-full bg-primary/15 text-primary">
          <ShieldCheck className="size-3.5" />
        </span>
        <span className="font-medium">{nameOf(session.address)}</span>
        <span className="hidden font-mono text-xs text-muted-foreground md:inline">{short(session.address)}</span>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        <DropdownMenuGroup>
          <DropdownMenuLabel>
            <div className="text-xs text-muted-foreground">Signed in as</div>
            <div className="font-mono text-xs">{short(session.address, 8, 6)}</div>
            <div className="mt-1 text-xs text-muted-foreground">Roles: {session.roles.join(', ') || 'none'}</div>
          </DropdownMenuLabel>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => void navigator.clipboard?.writeText(session.address)}>
          <Copy /> Copy address
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => window.open(addressUrl(session.address), '_blank', 'noreferrer')}>
          <ExternalLink /> View on Etherscan
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={signOut} variant="destructive">
          <LogOut /> Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function Header({ status, statusError, theme, onToggleTheme }: { status: IndexerStatus | null; statusError: Error | null; theme: Theme; onToggleTheme: () => void }) {
  return (
    <header data-testid="app-header" className="sticky top-0 z-40 border-b bg-background/75 backdrop-blur-xl supports-[backdrop-filter]:bg-background/60">
      <div className="mx-auto flex h-16 max-w-7xl items-center gap-3 px-4 sm:px-6 lg:px-8">
        <a href={href.overview()} className="flex items-center gap-2.5 rounded-lg outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
          <Logo />
          <span className="hidden text-[15px] font-semibold tracking-tight sm:inline">Trustify</span>
        </a>
        <span className="hidden h-5 w-px bg-border sm:block" aria-hidden="true" />
        <Tooltip>
          <TooltipTrigger render={<div className="flex min-w-0 items-center gap-2" />}>
            <span className="flex size-7 items-center justify-center rounded-full bg-gradient-to-br from-amber-400 to-rose-500 text-[11px] font-bold text-white shadow-sm">NG</span>
            <div className="min-w-0 leading-tight">
              <div className="truncate text-sm font-medium">{profile.name}</div>
              <div className="hidden truncate text-xs text-muted-foreground md:block">{profile.tagline}</div>
            </div>
          </TooltipTrigger>
          <TooltipContent className="max-w-64">Simulated NGO profile. The account {short(profile.address)} is the real NGO account on Sepolia.</TooltipContent>
        </Tooltip>
        <div className="ml-auto flex items-center gap-2">
          <SyncPill status={status} error={statusError} />
          <Tooltip>
            <TooltipTrigger
              render={<Button data-testid="theme-toggle" variant="ghost" size="icon" className="rounded-full" onClick={onToggleTheme} aria-label="Switch colour theme" />}
            >
              {theme === 'dark' ? <Sun className="size-4" /> : <Moon className="size-4" />}
            </TooltipTrigger>
            <TooltipContent>{theme === 'dark' ? 'Light theme' : 'Dark theme'}</TooltipContent>
          </Tooltip>
          <WalletButton />
        </div>
      </div>
    </header>
  )
}
