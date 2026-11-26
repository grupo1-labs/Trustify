import { AnimatePresence } from 'motion/react'
import { useEffect } from 'react'
import { TooltipProvider } from '@/components/ui/tooltip'
import { Header } from '@/components/app/header'
import { usePoll } from '@/hooks/use-poll'
import { href, navigate, useRoute } from '@/hooks/use-route'
import { SessionProvider } from '@/hooks/use-session'
import { useTheme } from '@/hooks/use-theme'
import { indexer } from '@/lib/indexer'
import { OverviewPage } from '@/pages/overview'
import { PackagePage } from '@/pages/package'
import { PitchDeck } from '@/pitch/deck'
import { PresenterPage } from '@/pitch/presenter'
import { resolveSlide } from '@/pitch/script'
import { usePitchHost } from '@/pitch/sync'

export function App() {
  const route = useRoute()
  return route.page === 'presenter' ? <PresenterPage /> : <Dashboard />
}

/** P on the dashboard opens the closing slides, after the live demo. */
function usePitchShortcut(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey || (event.key !== 'p' && event.key !== 'P')) return
      const target = event.target
      if (target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))) return
      navigate(href.pitchEnd())
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [enabled])
}

function Dashboard() {
  const route = useRoute()
  const { theme, toggle } = useTheme()
  const status = usePoll(() => indexer.status(), 10_000, [])
  usePitchHost(route)
  usePitchShortcut(route.page !== 'pitch')
  return (
    <SessionProvider>
      <TooltipProvider delay={250}>
        <div className="relative min-h-dvh">
          <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 -z-10 h-80 bg-[radial-gradient(60%_100%_at_50%_0%,var(--hero-glow),transparent)]" />
          <Header status={status.data} statusError={status.error} theme={theme} onToggleTheme={toggle} />
          <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6 sm:py-8 lg:px-8">
            {route.page === 'package' ? <PackagePage packageId={route.packageId} seq={route.seq} status={status.data} /> : <OverviewPage status={status.data} />}
          </main>
          <footer className="mx-auto max-w-7xl px-4 pb-8 text-xs text-muted-foreground sm:px-6 lg:px-8">
            Trustify · Cátedra FinTech UMA hackathon · Sepolia testnet. NGO profile, organisation names, photos and their metadata are simulated.
          </footer>
        </div>
        {/* The pitch covers the overview, so the last slide dissolves into the live dashboard. */}
        <AnimatePresence>{route.page === 'pitch' && <PitchDeck key="pitch" slide={resolveSlide(route.slide)} />}</AnimatePresence>
      </TooltipProvider>
    </SessionProvider>
  )
}
