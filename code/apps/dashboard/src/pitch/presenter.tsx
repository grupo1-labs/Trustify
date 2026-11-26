import { ChevronLeft, ChevronRight, MonitorPlay, Presentation, RotateCcw } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { Logo } from '@/components/app/logo'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { useNow } from '@/hooks/use-poll'
import { cn } from '@/lib/utils'
import { BEFORE_THE_PITCH, CLOSING_START, DEMO_BEATS, DEMO_SLIDE, INTRO_SECONDS, SLIDES, TOTAL_SECONDS } from './script'
import { clockText, usePitchRemote } from './sync'

// Opened with S from the deck. Keep it on the laptop screen: share only the deck window.

function Clock({ startedAt }: { startedAt: number | null }) {
  const now = useNow(250)
  const elapsed = startedAt ? now - startedAt : 0
  const seconds = elapsed / 1000
  const tone = seconds > TOTAL_SECONDS ? 'text-destructive' : seconds > TOTAL_SECONDS - 30 ? 'text-warning' : 'text-foreground'
  return (
    <div className="rounded-2xl border bg-card p-6">
      <div className="flex items-center justify-between text-sm text-muted-foreground">
        <span>Pitch clock</span>
        <span>{startedAt ? 'Started on the first →' : 'Starts on the first →'}</span>
      </div>
      <div data-testid="presenter-clock" className={cn('mt-2 font-mono text-7xl font-semibold tracking-tight tabular', tone)}>
        {clockText(elapsed)}
      </div>
      <div className="relative mt-5 h-2 rounded-full bg-muted">
        <div className="absolute inset-y-0 left-0 rounded-full bg-primary transition-[width] duration-300" style={{ width: `${Math.min(100, (seconds / TOTAL_SECONDS) * 100)}%` }} />
        <div className="absolute -top-1 h-4 w-px bg-foreground/60" style={{ left: `${(INTRO_SECONDS / TOTAL_SECONDS) * 100}%` }} />
      </div>
      <div className="mt-2 flex justify-between text-xs text-muted-foreground">
        <span>0:00</span>
        <span style={{ marginLeft: `${(INTRO_SECONDS / TOTAL_SECONDS) * 100 - 8}%` }}>1:00 demo</span>
        <span className="ml-auto">5:00</span>
      </div>
    </div>
  )
}

function DemoBeats({ startedAt }: { startedAt: number | null }) {
  const now = useNow(1000)
  const seconds = startedAt ? (now - startedAt) / 1000 : 0
  const current = DEMO_BEATS.reduce((found, beat, index) => (beat.at <= seconds ? index : found), 0)
  return (
    <ol className="space-y-3">
      {DEMO_BEATS.map((beat, index) => (
        <li key={beat.title} className={cn('rounded-2xl border p-4 transition-colors', index === current ? 'border-primary/60 bg-primary/8' : index < current ? 'opacity-50' : '')}>
          <div className="flex items-center gap-3">
            <span className="font-mono text-sm text-muted-foreground tabular">{clockText(beat.at * 1000)}</span>
            <span className="text-lg font-semibold">{beat.title}</span>
            <span className="ml-auto rounded-full bg-muted px-2.5 py-0.5 text-xs text-muted-foreground">{beat.where}</span>
          </div>
          <ul className="mt-2 space-y-1 pl-[3.25rem] text-base text-muted-foreground">
            {beat.points.map((point) => (
              <li key={point}>{point}</li>
            ))}
          </ul>
        </li>
      ))}
    </ol>
  )
}

export function PresenterPage() {
  const { state, startedAt, send } = usePitchRemote()
  const [done, setDone] = useState<boolean[]>(() => BEFORE_THE_PITCH.map(() => false))

  useEffect(() => {
    document.title = 'Presenter · Trustify'
  }, [])

  const next = useCallback(() => {
    if (!state) return
    if (state.phase === 'demo') send({ type: 'goto', slide: CLOSING_START })
    else if (state.slide === DEMO_SLIDE) send({ type: 'demo' })
    else if (state.slide < SLIDES.length - 1) send({ type: 'goto', slide: state.slide + 1 })
  }, [state, send])
  const back = useCallback(() => {
    if (!state) return
    if (state.phase === 'demo') send({ type: 'goto', slide: DEMO_SLIDE })
    else if (state.slide > 0) send({ type: 'goto', slide: state.slide - 1 })
  }, [state, send])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return
      if (['ArrowRight', 'PageDown', ' '].includes(event.key)) next()
      else if (['ArrowLeft', 'PageUp'].includes(event.key)) back()
      else return
      event.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [next, back])

  const slide = state?.phase === 'slides' ? SLIDES[state.slide]! : null
  const upNext = !state
    ? null
    : state.phase === 'demo'
      ? SLIDES[CLOSING_START]!.label
      : state.slide === DEMO_SLIDE
        ? 'Live demo on the dashboard'
        : (SLIDES[state.slide + 1]?.label ?? 'End')

  return (
    <div data-testid="presenter" className="dark min-h-dvh bg-background text-foreground">
      <header className="flex items-center gap-3 border-b px-6 py-4">
        <Logo className="size-7" />
        <span className="font-semibold">Presenter</span>
        <span className={cn('ml-2 inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs', state ? 'text-success' : 'text-warning')}>
          <span className={cn('size-2 rounded-full', state ? 'bg-success' : 'bg-warning')} />
          {state ? 'Connected to the deck window' : 'Waiting for the deck window: open #/pitch in this browser'}
        </span>
        <Button variant="ghost" size="sm" className="ml-auto" onClick={() => send({ type: 'reset' })}>
          <RotateCcw /> Reset clock
        </Button>
      </header>

      <main className="grid gap-6 p-6 lg:grid-cols-[1.5fr_1fr]">
        <section className="space-y-6">
          <div className="rounded-2xl border bg-card p-6">
            <div className="text-sm text-muted-foreground">
              {slide ? `Slide ${(state as { slide: number }).slide + 1} of ${SLIDES.length} · about ${slide.seconds} s` : state ? 'Live demo · about 3 min 15 s' : 'Not connected'}
            </div>
            <h1 className="mt-1 text-3xl font-semibold tracking-tight">{slide ? slide.label : state ? 'Live demo' : 'Demo script'}</h1>
            {slide ? (
              <ul className="mt-5 space-y-3 text-2xl leading-snug">
                {slide.notes.map((note) => (
                  <li key={note}>{note}</li>
                ))}
              </ul>
            ) : (
              <div className="mt-5">
                <DemoBeats startedAt={startedAt} />
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <Button size="lg" variant="outline" onClick={back} disabled={!state}>
              <ChevronLeft /> Back
            </Button>
            <Button size="lg" onClick={next} disabled={!state}>
              Next <ChevronRight />
            </Button>
            <span className="text-sm text-muted-foreground">Up next: {upNext ?? '—'}</span>
            <div className="ml-auto flex gap-2">
              <Button variant="ghost" onClick={() => send({ type: 'demo' })} disabled={!state}>
                <MonitorPlay /> Dashboard
              </Button>
              <Button variant="ghost" onClick={() => send({ type: 'goto', slide: CLOSING_START })} disabled={!state}>
                <Presentation /> Closing slides
              </Button>
            </div>
          </div>
        </section>

        <aside className="space-y-6">
          <Clock startedAt={startedAt} />
          <div className="rounded-2xl border bg-card p-6">
            <div className="text-sm font-medium">Before the pitch</div>
            <ul className="mt-4 space-y-3">
              {BEFORE_THE_PITCH.map((item, index) => (
                <li key={item}>
                  <label className="flex cursor-pointer gap-3 text-sm leading-snug">
                    <Checkbox checked={done[index]} onCheckedChange={(checked) => setDone((list) => list.map((value, at) => (at === index ? checked === true : value)))} className="mt-0.5" />
                    <span className={cn(done[index] && 'text-muted-foreground line-through')}>{item}</span>
                  </label>
                </li>
              ))}
            </ul>
          </div>
          <p className="text-xs text-muted-foreground">
            Keys here: → next, ← back. In the deck: N notes, F full screen, Esc dashboard. On the dashboard: P opens the closing slides.
          </p>
        </aside>
      </main>
    </div>
  )
}
