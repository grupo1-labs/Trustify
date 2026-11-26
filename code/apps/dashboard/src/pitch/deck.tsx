import { ChevronLeft, ChevronRight } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Logo } from '@/components/app/logo'
import { useNow } from '@/hooks/use-poll'
import { href, navigate } from '@/hooks/use-route'
import { cn } from '@/lib/utils'
import { CLOSING_START, DEMO_SLIDE, INTRO_SECONDS, SLIDES, TOTAL_SECONDS } from './script'
import { SLIDE_VIEWS } from './slides'
import { clockText, readClock, resetClock, startClock } from './sync'

const STAGE_WIDTH = 1600
const STAGE_HEIGHT = 900

function useStageScale() {
  const [scale, setScale] = useState(1)
  useLayoutEffect(() => {
    const update = () => setScale(Math.min(window.innerWidth / STAGE_WIDTH, window.innerHeight / STAGE_HEIGHT))
    update()
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
  }, [])
  return scale
}

export function openPresenterWindow() {
  window.open(href.presenter(), 'poa-presenter', 'popup,width=1180,height=780')
}

export function toggleFullscreen() {
  if (document.fullscreenElement) void document.exitFullscreen()
  else void document.documentElement.requestFullscreen?.().catch(() => undefined)
}

function isTyping(target: EventTarget | null) {
  return target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))
}

const slideVariants = {
  enter: (direction: number) => ({ opacity: 0, x: 70 * direction, filter: 'blur(12px)' }),
  center: { opacity: 1, x: 0, filter: 'blur(0px)' },
  exit: (direction: number) => ({ opacity: 0, x: -70 * direction, filter: 'blur(12px)' }),
}

function NotesPanel({ slide }: { slide: number }) {
  const now = useNow(500)
  const startedAt = readClock()
  const elapsed = startedAt ? now - startedAt : 0
  const script = SLIDES[slide]!
  const next = slide === DEMO_SLIDE ? 'Live demo on the dashboard' : SLIDES[slide + 1]?.label
  const budget = slide < CLOSING_START ? INTRO_SECONDS : TOTAL_SECONDS
  const late = elapsed / 1000 > budget
  return (
    <motion.div
      data-testid="pitch-notes"
      className="absolute inset-x-4 bottom-4 mx-auto max-w-4xl rounded-2xl border bg-card/92 p-5 shadow-2xl backdrop-blur-xl"
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: 20 }}
    >
      <div className="flex items-center justify-between gap-4 text-sm text-muted-foreground">
        <span>
          <span className="font-medium text-foreground">{script.label}</span> · about {script.seconds} s
        </span>
        <span className={cn('font-mono text-base tabular', late ? 'text-warning' : 'text-foreground')}>
          {clockText(elapsed)} / {clockText(budget * 1000)}
        </span>
      </div>
      <ul className="mt-3 space-y-1.5 text-lg leading-snug">
        {script.notes.map((note) => (
          <li key={note}>{note}</li>
        ))}
      </ul>
      <div className="mt-3 text-sm text-muted-foreground">
        Next: {next ?? 'end'} · <kbd>N</kbd> hide notes · <kbd>S</kbd> presenter window · <kbd>R</kbd> reset timer
      </div>
    </motion.div>
  )
}

export function PitchDeck({ slide }: { slide: number }) {
  const scale = useStageScale()
  const [notes, setNotes] = useState(false)
  const [hint, setHint] = useState(true)
  const previous = useRef(slide)
  const direction = slide >= previous.current ? 1 : -1
  useEffect(() => {
    previous.current = slide
  }, [slide])

  const script = SLIDES[slide]!
  const View = SLIDE_VIEWS[script.id]

  // The target of the last key press: a clicker can press twice before the route changes.
  const target = useRef(slide)
  useEffect(() => {
    target.current = slide
  }, [slide])
  const next = useCallback(() => {
    startClock()
    const from = target.current
    if (from === DEMO_SLIDE) navigate(href.overview())
    else if (from < SLIDES.length - 1) navigate(href.pitch((target.current = from + 1)))
  }, [])
  const back = useCallback(() => {
    if (target.current > 0) navigate(href.pitch(--target.current))
  }, [])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey || isTyping(event.target)) return
      const key = event.key
      if (['ArrowRight', 'ArrowDown', 'PageDown', ' ', 'Enter'].includes(key)) next()
      else if (['ArrowLeft', 'ArrowUp', 'PageUp', 'Backspace'].includes(key)) back()
      else if (key === 'Home') navigate(href.pitch(0))
      else if (key === 'End') navigate(href.pitch(SLIDES.length - 1))
      else if (key === 'Escape') navigate(href.overview())
      else if (key === 'n' || key === 'N') setNotes((open) => !open)
      else if (key === 's' || key === 'S') openPresenterWindow()
      else if (key === 'f' || key === 'F') toggleFullscreen()
      else if (key === 'r' || key === 'R') resetClock()
      else return
      event.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [next, back])

  useEffect(() => {
    const root = document.documentElement
    const overflow = root.style.overflow
    root.style.overflow = 'hidden'
    const timer = window.setTimeout(() => setHint(false), 6000)
    return () => {
      root.style.overflow = overflow
      window.clearTimeout(timer)
    }
  }, [])

  return (
    <motion.div
      data-testid="pitch-deck"
      role="region"
      aria-roledescription="slide deck"
      aria-label={`Slide ${slide + 1} of ${SLIDES.length}: ${script.label}`}
      className="dark fixed inset-0 z-[100] overflow-hidden bg-background text-foreground"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1, scale: 1, filter: 'blur(0px)' }}
      exit={{ opacity: 0, scale: 1.04, filter: 'blur(14px)' }}
      transition={{ duration: 0.8, ease: [0.22, 1, 0.36, 1] }}
    >
      {/* Light and texture */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-0">
        <div className="absolute inset-0 bg-[radial-gradient(55%_60%_at_18%_0%,color-mix(in_oklch,var(--primary),transparent_84%),transparent)]" />
        <div className="absolute inset-0 bg-[radial-gradient(45%_55%_at_100%_100%,color-mix(in_oklch,var(--money-frozen),transparent_88%),transparent)]" />
        <div className="absolute inset-0 bg-[linear-gradient(to_right,var(--border)_1px,transparent_1px),linear-gradient(to_bottom,var(--border)_1px,transparent_1px)] bg-[size:64px_64px] opacity-40 [mask-image:radial-gradient(70%_70%_at_50%_40%,black,transparent)]" />
      </div>

      <div className="absolute top-1/2 left-1/2" style={{ width: STAGE_WIDTH, height: STAGE_HEIGHT, transform: `translate(-50%, -50%) scale(${scale})` }}>
        <AnimatePresence mode="wait" custom={direction} initial={false}>
          <motion.div
            key={script.id}
            className="absolute inset-0"
            custom={direction}
            variants={slideVariants}
            initial="enter"
            animate="center"
            exit="exit"
            transition={{ duration: 0.45, ease: [0.22, 1, 0.36, 1] }}
          >
            <View />
          </motion.div>
        </AnimatePresence>

        {/* Chrome */}
        <div className="pointer-events-none absolute inset-x-[120px] top-[56px] flex items-center justify-between text-[18px] text-muted-foreground">
          <div className={cn('flex items-center gap-3 transition-opacity duration-500', slide === 0 && 'opacity-0')}>
            <Logo className="size-8" />
            <span className="font-medium text-foreground">Trustify</span>
          </div>
          <div className="flex items-center gap-3">
            <span className="font-mono tabular">{String(slide + 1).padStart(2, '0')}</span>
            <span className="h-4 w-px bg-border" />
            <span>{script.label}</span>
          </div>
        </div>

        <div className="absolute inset-x-[120px] bottom-[48px] flex items-center justify-between">
          <div className="flex items-center gap-2" aria-hidden="true">
            {SLIDES.map((item, index) => (
              <div key={item.id} className="flex items-center gap-2">
                {index === CLOSING_START && <span className="mx-2 text-[13px] font-medium tracking-wide text-success uppercase">demo</span>}
                <div
                  className={cn(
                    'h-[5px] rounded-full transition-all duration-500',
                    index === slide ? 'w-12 bg-primary' : index < slide ? 'w-6 bg-primary/45' : 'w-6 bg-border',
                  )}
                />
              </div>
            ))}
          </div>
          <div className="flex items-center gap-4 text-[16px] text-muted-foreground">
            <AnimatePresence>
              {hint && (
                <motion.span initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
                  → next · N notes · S presenter window · F full screen · Esc dashboard
                </motion.span>
              )}
            </AnimatePresence>
            <div className="flex gap-1">
              <button type="button" onClick={back} disabled={slide === 0} aria-label="Previous slide" className="rounded-full p-2 transition hover:bg-muted hover:text-foreground disabled:opacity-30">
                <ChevronLeft className="size-5" />
              </button>
              <button type="button" onClick={next} disabled={slide === SLIDES.length - 1} aria-label="Next slide" className="rounded-full p-2 transition hover:bg-muted hover:text-foreground disabled:opacity-30">
                <ChevronRight className="size-5" />
              </button>
            </div>
          </div>
        </div>
      </div>

      <AnimatePresence>{notes && <NotesPanel slide={slide} />}</AnimatePresence>
    </motion.div>
  )
}
