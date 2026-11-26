import {
  ArrowRight,
  BadgeCheck,
  CircleCheck,
  Coins,
  Eye,
  EyeOff,
  House,
  Link2,
  type LucideIcon,
  Package,
  QrCode,
  Search,
  Signature,
  Snowflake,
  TriangleAlert,
  Truck,
  Warehouse,
} from 'lucide-react'
import { animate, motion } from 'motion/react'
import { useEffect, useState, type ReactNode } from 'react'
import { Logo } from '@/components/app/logo'
import { config } from '@/lib/config'
import { short } from '@/lib/format'
import { cn } from '@/lib/utils'
import type { SlideId } from './script'

// Every slide draws on a 1600 × 900 stage. The deck scales the stage to the screen.

const EASE = [0.22, 1, 0.36, 1] as const

function Reveal({ delay = 0, className, children }: { delay?: number; className?: string; children: ReactNode }) {
  return (
    <motion.div
      className={className}
      initial={{ opacity: 0, y: 18, filter: 'blur(8px)' }}
      animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
      transition={{ duration: 0.7, delay, ease: EASE }}
    >
      {children}
    </motion.div>
  )
}

function Headline({ children, sub, delay = 0 }: { children: ReactNode; sub?: ReactNode; delay?: number }) {
  return (
    <Reveal delay={delay}>
      <h2 className="text-[76px] leading-[1.02] font-semibold tracking-[-0.035em] text-balance">{children}</h2>
      {sub && <p className="mt-5 text-[30px] leading-snug tracking-[-0.01em] text-muted-foreground">{sub}</p>}
    </Reveal>
  )
}

/** Runs a list of timed phases once, when the slide mounts. */
function usePhase(times: number[]) {
  const [phase, setPhase] = useState(0)
  useEffect(() => {
    const timers = times.map((at, index) => window.setTimeout(() => setPhase(index + 1), at))
    return () => timers.forEach((timer) => window.clearTimeout(timer))
  }, [times])
  return phase
}

// ---------------------------------------------------------------------------------------------
// 1 · Title

function ChainBackdrop() {
  const links = Array.from({ length: 14 }, (_, index) => index)
  return (
    <motion.div
      aria-hidden="true"
      className="absolute bottom-[92px] left-0 flex gap-6 opacity-[0.16]"
      initial={{ x: 0 }}
      animate={{ x: -348 }}
      transition={{ duration: 18, ease: 'linear', repeat: Infinity }}
    >
      {links.map((index) => (
        <div key={index} className="flex items-center gap-6">
          <div className="flex h-[92px] w-[150px] flex-col justify-between rounded-2xl border border-primary/60 p-4">
            <div className="h-2 w-16 rounded-full bg-primary/70" />
            <div className="font-mono text-[13px] text-primary">0x{(0x3fa1 + index * 0x1b7).toString(16)}…</div>
          </div>
          <div className="h-px w-[18px] bg-primary" />
        </div>
      ))}
    </motion.div>
  )
}

function TitleSlide() {
  return (
    <div className="relative flex h-full flex-col items-center justify-center text-center">
      <ChainBackdrop />
      <motion.div initial={{ scale: 0.6, opacity: 0, rotate: -8 }} animate={{ scale: 1, opacity: 1, rotate: 0 }} transition={{ duration: 0.9, ease: EASE }}>
        <Logo className="size-[132px] drop-shadow-[0_20px_60px_color-mix(in_oklch,var(--primary),transparent_55%)]" />
      </motion.div>
      <Reveal delay={0.25}>
        <h1 className="mt-10 text-[148px] leading-none font-semibold tracking-[-0.05em]">
          Trust<span className="bg-gradient-to-br from-primary to-money-frozen bg-clip-text text-transparent">ify</span>
        </h1>
      </Reveal>
      <Reveal delay={0.5}>
        <p className="mx-auto mt-8 max-w-[1100px] text-[36px] leading-snug tracking-[-0.015em] text-muted-foreground">
          Every handover of aid, <span className="text-foreground">signed by both hands</span> and <span className="text-foreground">paid only on proof</span>.
        </p>
      </Reveal>
      <Reveal delay={0.8} className="mt-14 flex items-center gap-4 text-[20px] text-muted-foreground">
        <span className="rounded-full border px-4 py-1.5 font-medium text-foreground">Team 10</span>
        <span>plc50 · juandiego-bmu · r0zh</span>
        <span aria-hidden="true">·</span>
        <span>Cátedra FinTech UMA</span>
      </Reveal>
    </div>
  )
}

// ---------------------------------------------------------------------------------------------
// 2 · The story: one package, four pairs of hands, one box gone

const STATIONS: { icon: LucideIcon; name: string; role: string }[] = [
  { icon: Warehouse, name: 'NonGovOrg warehouse', role: 'NGO · Málaga' },
  { icon: Truck, name: 'Rápidos Costa del Sol', role: 'Carrier · leg 1' },
  { icon: Truck, name: 'Transportes Sur', role: 'Carrier · leg 2' },
  { icon: House, name: 'Ronda clinic', role: 'Beneficiary' },
]
const STATION_X = [220, 606, 993, 1380]
const TOKEN_WIDTH = 320
const STORY_TIMES = [900, 2100, 2800, 4000, 4800]

function StorySlide() {
  // 1: to carrier 1 · 2: to carrier 2 · 3: a box is gone · 4: to the clinic · 5: caption
  const phase = usePhase(STORY_TIMES)
  const station = phase >= 4 ? 3 : phase >= 2 ? 2 : phase >= 1 ? 1 : 0
  const lost = phase >= 3
  return (
    <div className="flex h-full flex-col justify-between px-[120px] pt-[150px] pb-[120px]">
      <Headline sub="Four pairs of hands, three handovers, from a warehouse in Málaga to a clinic in Ronda.">
        One package of aid.
      </Headline>

      <div className="relative -mx-[120px] h-[300px]">
        {/* The road and how far the package got */}
        <div className="absolute top-[150px] h-[3px] rounded-full bg-border" style={{ left: STATION_X[0], width: STATION_X[3]! - STATION_X[0]! }} />
        <motion.div
          className="absolute top-[150px] h-[3px] rounded-full bg-primary"
          style={{ left: STATION_X[0] }}
          animate={{ width: STATION_X[station]! - STATION_X[0]! }}
          transition={{ duration: 0.9, ease: EASE }}
        />

        {/* Handover marks */}
        {[0, 1, 2].map((index) => {
          const x = (STATION_X[index]! + STATION_X[index + 1]!) / 2
          const bad = index === 1 && lost
          return (
            <div key={index} className="absolute top-[134px] -translate-x-1/2" style={{ left: x }}>
              <motion.div
                animate={bad ? { scale: [1, 1.15, 1] } : {}}
                transition={{ duration: 0.5 }}
                className={cn(
                  'flex h-[35px] items-center gap-2 rounded-full border bg-background px-3.5 text-[15px] font-medium whitespace-nowrap',
                  bad ? 'border-warning/60 text-warning' : station > index ? 'border-primary/40 text-foreground' : 'text-muted-foreground',
                )}
              >
                {bad && <TriangleAlert className="size-4" />}
                {bad ? '1 box missing' : `Handover ${index + 1}`}
              </motion.div>
            </div>
          )
        })}

        {/* Stations */}
        {STATIONS.map(({ icon: Icon, name, role }, index) => (
          <div key={name} className="absolute top-[106px] flex w-[260px] -translate-x-1/2 flex-col items-center text-center" style={{ left: STATION_X[index] }}>
            <motion.div
              animate={{ scale: station === index ? 1.08 : 1 }}
              className={cn(
                'flex size-[88px] items-center justify-center rounded-full border-2 bg-card transition-colors duration-500',
                station >= index ? 'border-primary text-primary shadow-[0_0_40px_color-mix(in_oklch,var(--primary),transparent_70%)]' : 'border-border text-muted-foreground',
              )}
            >
              <Icon className="size-9" strokeWidth={1.6} />
            </motion.div>
            <div className="mt-4 text-[22px] font-medium tracking-[-0.01em]">{name}</div>
            <div className="text-[17px] text-muted-foreground">{role}</div>
          </div>
        ))}

        {/* The package */}
        <motion.div
          className="absolute top-0"
          style={{ width: TOKEN_WIDTH }}
          initial={{ x: STATION_X[0]! - TOKEN_WIDTH / 2 }}
          animate={{ x: STATION_X[station]! - TOKEN_WIDTH / 2 }}
          transition={{ duration: 0.9, ease: EASE }}
        >
          <div
            className={cn(
              'mx-auto flex w-fit items-center gap-2.5 rounded-2xl border bg-card px-4 py-2.5 text-[22px] font-semibold whitespace-nowrap shadow-lg transition-colors duration-500',
              lost ? 'border-warning/60 text-warning' : 'border-primary/50 text-foreground',
            )}
          >
            <Package className="size-6" strokeWidth={1.8} />
            <span className="tabular">{lost ? '4 of 5 food boxes' : '5 food boxes'}</span>
          </div>
          {phase === 3 && (
            <motion.div
              className="absolute top-[52px] left-1/2 flex items-center gap-1.5 text-[20px] font-semibold text-destructive"
              initial={{ opacity: 1, y: 0, x: 60 }}
              animate={{ opacity: 0, y: 70, x: 90, rotate: 25 }}
              transition={{ duration: 1.1, ease: 'easeIn' }}
            >
              <Package className="size-5" /> −1
            </motion.div>
          )}
        </motion.div>
      </div>

      <motion.p
        className="text-[40px] leading-tight font-medium tracking-[-0.02em]"
        initial={{ opacity: 0, y: 12 }}
        animate={phase >= 5 ? { opacity: 1, y: 0 } : { opacity: 0, y: 12 }}
        transition={{ duration: 0.7, ease: EASE }}
      >
        Somewhere between two pairs of hands, <span className="text-warning">one box is gone.</span>
      </motion.p>
    </div>
  )
}

// ---------------------------------------------------------------------------------------------
// 3 · The trust gap: a donor gets one message, and most donors do not trust it
// Source: Give.org (BBB Wise Giving Alliance), Donor Trust Report 2026, 1,500+ U.S. adults, December 2025:
// 67.7% say it is essential to trust a charity before donating; 18.3% report high trust in charities.
// At least 67.7 − 18.3 = 49.4 in 100 need trust and lack high trust: the red people, 68 − 18 = 50 with the rounded figures.

const NEED_TRUST = 68
const HIGH_TRUST = 18
const TRUST_TIMES = [3400, 5600, 7600, 9800]

function Person({ tone, delay }: { tone: 'idle' | 'need' | 'high' | 'gap'; delay: number }) {
  const color = { idle: 'var(--border)', need: 'var(--warning)', high: 'var(--success)', gap: 'var(--destructive)' }[tone]
  return (
    <motion.svg viewBox="0 0 24 30" className="h-[31px] w-[25px]" initial={false} animate={{ color, scale: tone === 'idle' ? 1 : [1, 1.25, 1] }} transition={{ duration: 0.45, delay }}>
      <circle cx="12" cy="7" r="5.5" fill="currentColor" />
      <path d="M2.5 29v-5.5A7.5 7.5 0 0 1 10 16h4a7.5 7.5 0 0 1 7.5 7.5V29z" fill="currentColor" />
    </motion.svg>
  )
}

function CountUp({ to, run, className }: { to: number; run: boolean; className?: string }) {
  const [value, setValue] = useState(0)
  useEffect(() => {
    if (!run) return
    const controls = animate(0, to, { duration: 1.4, ease: EASE, onUpdate: (latest) => setValue(Math.round(latest)) })
    return () => controls.stop()
  }, [run, to])
  return <span className={cn('tabular', className)}>{value}%</span>
}

function StatLine({ show, children }: { show: boolean; children: ReactNode }) {
  return (
    <motion.div initial={{ opacity: 0, x: 24 }} animate={show ? { opacity: 1, x: 0 } : { opacity: 0, x: 24 }} transition={{ duration: 0.6, ease: EASE }}>
      {children}
    </motion.div>
  )
}

function TrustSlide() {
  // 1: the data · 2: high trust in green · 3: the gap in red · 4: the line
  const phase = usePhase(TRUST_TIMES)
  const tone = (index: number) =>
    phase < 1 ? 'idle' : index >= NEED_TRUST ? 'idle' : phase < 2 ? 'need' : index < HIGH_TRUST ? 'high' : phase < 3 ? 'need' : 'gap'
  const delay = (index: number) => (phase === 1 ? index * 0.012 : phase === 2 ? index * 0.03 : (index - HIGH_TRUST) * 0.012)
  return (
    <div className="relative h-full px-[120px]">
      {/* The only thing a donor gets today */}
      <motion.div
        className="absolute left-1/2 w-[820px] origin-top"
        initial={{ x: '-50%', y: 250, opacity: 0, scale: 0.9 }}
        animate={phase >= 1 ? { x: '-50%', y: 118, opacity: 0.4, scale: 0.62, filter: 'blur(1.5px)' } : { x: '-50%', y: 250, opacity: 1, scale: 1 }}
        transition={{ duration: 0.8, ease: EASE }}
      >
        <motion.div
          className="flex items-center gap-5 rounded-[28px] border bg-card/90 px-7 py-6 shadow-2xl backdrop-blur"
          initial={{ y: -40 }}
          animate={{ y: 0 }}
          transition={{ type: 'spring', stiffness: 260, damping: 20, delay: 0.3 }}
        >
          <span className="flex size-16 shrink-0 items-center justify-center rounded-2xl bg-success/15 text-success">
            <CircleCheck className="size-9" strokeWidth={2} />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex justify-between text-[19px] text-muted-foreground">
              <span className="font-medium text-foreground">NonGovOrg</span>
              <span>now</span>
            </div>
            <div className="mt-1 text-[34px] leading-tight font-semibold tracking-[-0.02em]">Your donation was delivered.</div>
          </div>
        </motion.div>
        <motion.p
          className="mt-8 text-center text-[32px] text-muted-foreground"
          initial={{ opacity: 0 }}
          animate={{ opacity: phase >= 1 ? 0 : 1 }}
          transition={{ delay: phase >= 1 ? 0 : 1.1, duration: 0.6 }}
        >
          Today, this is <span className="text-foreground">everything</span> a donor sees.
        </motion.p>
      </motion.div>

      {/* 100 donors */}
      <motion.div
        className="absolute top-[250px] left-[120px] grid grid-cols-10 gap-x-[13px] gap-y-[7px]"
        initial={{ opacity: 0 }}
        animate={{ opacity: phase >= 1 ? 1 : 0 }}
        transition={{ duration: 0.6 }}
        aria-label="100 donors: 68 need trust before giving, 18 have high trust"
      >
        {Array.from({ length: 100 }, (_, index) => (
          <Person key={index} tone={tone(index)} delay={delay(index)} />
        ))}
      </motion.div>

      <div className="absolute top-[262px] left-[600px] right-[120px] space-y-6">
        <StatLine show={phase >= 1}>
          <div className="flex items-baseline gap-5">
            <CountUp to={NEED_TRUST} run={phase >= 1} className="w-[190px] text-[96px] leading-none font-semibold tracking-[-0.04em] text-warning" />
            <span className="text-[30px] leading-snug">need to <b className="font-semibold">trust</b> a charity before they give.</span>
          </div>
        </StatLine>
        <StatLine show={phase >= 2}>
          <div className="flex items-baseline gap-5">
            <CountUp to={HIGH_TRUST} run={phase >= 2} className="w-[190px] text-[96px] leading-none font-semibold tracking-[-0.04em] text-success" />
            <span className="text-[30px] leading-snug">
              <b className="font-semibold">only</b> have high trust in charities.
            </span>
          </div>
        </StatLine>
        <StatLine show={phase >= 3}>
          <div className="flex items-baseline gap-5">
            <CountUp to={NEED_TRUST - HIGH_TRUST} run={phase >= 3} className="w-[190px] text-[96px] leading-none font-semibold tracking-[-0.04em] text-destructive" />
            <span className="text-[30px] leading-snug">
              need trust, but <b className="font-semibold text-destructive">lack it</b>. The trust gap.
            </span>
          </div>
        </StatLine>
      </div>

      {/* The line */}
      <motion.div
        className="absolute inset-x-[120px] top-[700px] flex items-end justify-between gap-10"
        initial={{ opacity: 0, y: 20, filter: 'blur(10px)' }}
        animate={phase >= 4 ? { opacity: 1, y: 0, filter: 'blur(0px)' } : { opacity: 0, y: 20, filter: 'blur(10px)' }}
        transition={{ duration: 0.9, ease: EASE }}
      >
        <p className="text-[64px] leading-none font-semibold tracking-[-0.04em]">
          Trust isn’t a message. <span className="text-primary">It’s a trail.</span>
        </p>
      </motion.div>
      <motion.p
        className="absolute right-[120px] bottom-[96px] text-[15px] text-muted-foreground"
        initial={{ opacity: 0 }}
        animate={{ opacity: phase >= 1 ? 0.8 : 0 }}
      >
        Source: Give.org, BBB Wise Giving Alliance, Donor Trust Report 2026. 1,500+ U.S. adults, December 2025.
      </motion.p>
    </div>
  )
}

// ---------------------------------------------------------------------------------------------
// 4 · Our answer: every handover becomes a signed link

const STEPS: { icon: LucideIcon; text: ReactNode }[] = [
  { icon: QrCode, text: <>Meet, <b>scan each other’s phone</b>, photograph and count</> },
  { icon: Signature, text: <><b>Both sign</b> the same record, and <b>a notary co-signs</b></> },
  { icon: Link2, text: <>The contract <b>chains the link</b>, and pays or freezes the leg</> },
]

type LinkTone = 'neutral' | 'primary' | 'frozen' | 'paid'
const LINKS: { seq: number; title: string; route: string; badge: string; icon: LucideIcon; tone: LinkTone }[] = [
  { seq: 0, title: 'Registered', route: '5 food boxes, at the NGO', badge: 'head₀ on-chain', icon: Package, tone: 'neutral' },
  { seq: 1, title: 'Pickup', route: 'NGO → Rápidos Costa del Sol', badge: 'Custody moves', icon: Truck, tone: 'primary' },
  { seq: 2, title: '4 of 5 · exception', route: 'Rápidos → Transportes Sur', badge: 'Leg 1 frozen', icon: Snowflake, tone: 'frozen' },
  { seq: 3, title: 'Delivered', route: 'Transportes Sur → clinic', badge: 'Leg 2 paid', icon: Coins, tone: 'paid' },
]
const TONE: Record<LinkTone, string> = {
  neutral: 'text-muted-foreground bg-muted',
  primary: 'text-primary bg-primary/12',
  frozen: 'text-money-frozen bg-money-frozen/14',
  paid: 'text-money-paid bg-money-paid/14',
}

const PRINCIPLES = [
  ['Pay only on proof.', 'In the same transaction as the handover.'],
  ['A missing box freezes one leg.', 'The aid keeps moving.'],
  ['Photos stay private.', 'Their hashes are public.'],
]

function ChainLink({ link, delay }: { link: (typeof LINKS)[number]; delay: number }) {
  const Icon = link.icon
  return (
    <motion.div
      className={cn('relative w-[290px] shrink-0 rounded-3xl border bg-card p-6', link.tone === 'frozen' && 'border-money-frozen/50 shadow-[0_0_50px_color-mix(in_oklch,var(--money-frozen),transparent_80%)]')}
      initial={{ opacity: 0, x: -30, scale: 0.96 }}
      animate={{ opacity: 1, x: 0, scale: 1 }}
      transition={{ duration: 0.6, delay, ease: EASE }}
    >
      <div className="flex h-[26px] items-center justify-between">
        <span className="font-mono text-[16px] text-muted-foreground">#{link.seq}</span>
        {link.seq > 0 && (
          <span className="flex gap-1.5" title="Sender, receiver and notary signed">
            {['S', 'R', 'N'].map((signer, index) => (
              <motion.span
                key={signer}
                className="flex size-[26px] items-center justify-center rounded-full bg-success/15 text-[12px] font-bold text-success"
                initial={{ scale: 0 }}
                animate={{ scale: 1 }}
                transition={{ delay: delay + 0.35 + index * 0.12, type: 'spring', stiffness: 400, damping: 18 }}
              >
                {signer}
              </motion.span>
            ))}
          </span>
        )}
      </div>
      <div className="mt-4 text-[25px] leading-tight font-semibold tracking-[-0.015em]">{link.title}</div>
      <div className="mt-1 text-[17px] text-muted-foreground">{link.route}</div>
      <div className={cn('mt-5 inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-[16px] font-medium', TONE[link.tone])}>
        <Icon className="size-4" />
        {link.badge}
      </div>
    </motion.div>
  )
}

function AnswerSlide() {
  return (
    <div className="flex h-full flex-col justify-between px-[120px] pt-[150px] pb-[110px]">
      <Headline sub="The trail, step by step: who signed, what arrived, who got paid.">
        Every handover becomes <span className="text-primary">a signed link.</span>
      </Headline>

      <div className="flex items-stretch gap-4">
        {STEPS.map(({ icon: Icon, text }, index) => (
          <Reveal key={index} delay={0.35 + index * 0.2} className="flex flex-1 items-center gap-4">
            <div className="flex h-full flex-1 items-center gap-4 rounded-2xl border bg-card/70 px-5 py-4 text-[21px] leading-snug text-muted-foreground [&_b]:font-medium [&_b]:text-foreground">
              <span className="flex size-12 shrink-0 items-center justify-center rounded-xl bg-primary/12 text-primary">
                <Icon className="size-6" strokeWidth={1.8} />
              </span>
              <span>{text}</span>
            </div>
            {index < STEPS.length - 1 && <ArrowRight className="size-6 shrink-0 text-muted-foreground" />}
          </Reveal>
        ))}
      </div>

      <div className="flex items-center">
        {LINKS.map((link, index) => (
          <div key={link.seq} className={cn('flex items-center', index < LINKS.length - 1 && 'flex-1')}>
            <ChainLink link={link} delay={1.1 + index * 0.45} />
            {index < LINKS.length - 1 && (
              <motion.div
                className="flex flex-1 items-center justify-center text-muted-foreground"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ delay: 1.4 + index * 0.45 }}
              >
                <Link2 className="size-6 -rotate-45" />
              </motion.div>
            )}
          </div>
        ))}
      </div>

      <Reveal delay={3.1} className="grid grid-cols-3 gap-8 border-t pt-6 text-[21px] leading-snug text-muted-foreground">
        {PRINCIPLES.map(([title, text]) => (
          <div key={title}>
            <div className="font-medium text-foreground">{title}</div>
            {text}
          </div>
        ))}
      </Reveal>
    </div>
  )
}

// ---------------------------------------------------------------------------------------------
// 5 · Hand over to the live demo

function DemoSlide() {
  const chips = ['NGO dashboard', 'Android app · MetaMask', `Trustify contract · ${config.contract ? short(config.contract) : 'Sepolia'}`]
  return (
    <div className="flex h-full flex-col items-center justify-center text-center">
      <Reveal className="flex items-center gap-3 rounded-full border border-success/40 bg-success/10 px-5 py-2 text-[22px] font-medium text-success">
        <span className="relative flex size-3">
          <span className="absolute inline-flex size-full animate-ping rounded-full bg-success opacity-60" />
          <span className="relative inline-flex size-3 rounded-full bg-success" />
        </span>
        Live on Sepolia
      </Reveal>
      <Reveal delay={0.2}>
        <h2 className="mt-10 text-[132px] leading-none font-semibold tracking-[-0.05em]">Let’s move a package.</h2>
      </Reveal>
      <Reveal delay={0.5} className="mt-14 flex gap-4">
        {chips.map((chip) => (
          <span key={chip} className="rounded-2xl border bg-card/70 px-6 py-3 text-[22px] text-muted-foreground">
            {chip}
          </span>
        ))}
      </Reveal>
      <Reveal delay={1.2} className="mt-20 flex items-center gap-3 text-[20px] text-muted-foreground">
        <kbd className="rounded-lg border bg-card px-3 py-0.5 text-[24px] text-foreground">→</kbd>
        opens the dashboard
      </Reveal>
    </div>
  )
}

// ---------------------------------------------------------------------------------------------
// 6 · Closing: who checks what

const TIERS: { icon: LucideIcon; who: string; source: string; items: string[]; tone: string; note?: string }[] = [
  {
    icon: Eye,
    who: 'Anyone',
    source: 'from public chain data',
    items: ['The custody chain of each package', 'Every payment and every freeze', 'Who signed each handover'],
    tone: 'text-primary bg-primary/12',
  },
  {
    icon: Search,
    who: 'Auditors and the arbiter',
    source: 'from the evidence store',
    items: ['Manifests and photos of each link', 'Checked against the hashes on-chain', 'Every download in an access log'],
    tone: 'text-money-frozen bg-money-frozen/14',
  },
  {
    icon: EyeOff,
    who: 'Nobody, from the chain alone',
    source: 'the limit of any chain',
    items: ['That a photo shows the truth', 'That a beneficiary signed freely'],
    tone: 'text-warning bg-warning/12',
    note: 'Random field verifiers sample deliveries (designed)',
  },
]

function VerifySlide() {
  return (
    <div className="flex h-full flex-col justify-between px-[120px] pt-[150px] pb-[120px]">
      <Headline sub="The claimant never verifies its own claim.">Verify without trusting the NGO.</Headline>
      <div className="flex gap-7">
        {TIERS.map(({ icon: Icon, who, source, items, tone, note }, index) => (
          <Reveal key={who} delay={0.4 + index * 0.25} className="flex flex-1 flex-col rounded-3xl border bg-card/80 p-8">
            <span className={cn('flex size-14 items-center justify-center rounded-2xl', tone)}>
              <Icon className="size-7" strokeWidth={1.8} />
            </span>
            <div className="mt-6 text-[30px] leading-tight font-semibold tracking-[-0.02em]">{who}</div>
            <div className="text-[19px] text-muted-foreground">{source}</div>
            <ul className="mt-6 space-y-3 text-[22px] leading-snug">
              {items.map((item) => (
                <li key={item} className="flex gap-3">
                  <span className="mt-[11px] size-1.5 shrink-0 rounded-full bg-muted-foreground" />
                  {item}
                </li>
              ))}
            </ul>
            {note && (
              <div className="mt-auto flex items-center gap-2 border-t pt-5 text-[19px] text-muted-foreground">
                <ArrowRight className="size-5 shrink-0" />
                {note}
              </div>
            )}
          </Reveal>
        ))}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------------------------
// 7 · Closing: what we built, and thank you

const STATS: { value: string; label: string }[] = [
  { value: '3', label: 'signatures per handover' },
  { value: '15', label: 'checks on the phone' },
  { value: '5', label: 'browser checks on-chain' },
  { value: '117', label: 'contract tests' },
]
const BUILT = ['Android app with MetaMask signing', 'Trustify contract on Sepolia', 'Custody API: notary, relayer, encrypted WORM evidence', 'Event indexer and this NGO dashboard']
const DESIGNED = ['Verified needs and donor escrow per need', 'Random field verifiers and outcome samples', 'NFC presence and hardware device keys', 'Arbiter panel of three']

function BuiltSlide() {
  return (
    <div className="flex h-full flex-col justify-between px-[120px] pt-[140px] pb-[110px]">
      <Reveal>
        <h2 className="text-[64px] leading-none font-semibold tracking-[-0.035em]">
          Built in depth. <span className="text-muted-foreground">Designed end to end.</span>
        </h2>
      </Reveal>

      <div className="grid grid-cols-4 gap-6">
        {STATS.map(({ value, label }, index) => (
          <Reveal key={label} delay={0.3 + index * 0.12}>
            <div className="text-[72px] leading-none font-semibold tracking-[-0.04em] text-primary tabular">{value}</div>
            <div className="mt-2 text-[20px] leading-snug text-muted-foreground">{label}</div>
          </Reveal>
        ))}
      </div>

      <div className="grid grid-cols-2 gap-7">
        <Reveal delay={0.9} className="rounded-3xl border bg-card/80 p-7">
          <div className="flex items-center gap-2.5 text-[19px] font-medium text-success">
            <CircleCheck className="size-5" /> Built and running
          </div>
          <ul className="mt-3 space-y-1.5 text-[21px]">
            {BUILT.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </Reveal>
        <Reveal delay={1.1} className="rounded-3xl border border-dashed p-7">
          <div className="flex items-center gap-2.5 text-[19px] font-medium text-muted-foreground">
            <BadgeCheck className="size-5" /> Designed, next to build
          </div>
          <ul className="mt-3 space-y-1.5 text-[21px] text-muted-foreground">
            {DESIGNED.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </Reveal>
      </div>

      <Reveal delay={1.4} className="flex items-end justify-between">
        <div className="text-[56px] leading-none font-semibold tracking-[-0.04em]">Thank you.</div>
        <div className="text-right text-[19px] text-muted-foreground">
          <div className="font-medium text-foreground">Team 10 · plc50 · juandiego-bmu · r0zh</div>
          <div className="font-mono">github.com/grupo1-labs/Trustify</div>
        </div>
      </Reveal>
    </div>
  )
}

export const SLIDE_VIEWS: Record<SlideId, () => ReactNode> = {
  title: TitleSlide,
  story: StorySlide,
  trust: TrustSlide,
  answer: AnswerSlide,
  demo: DemoSlide,
  verify: VerifySlide,
  built: BuiltSlide,
}
