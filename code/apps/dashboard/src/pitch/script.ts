// The 5-minute pitch: 1 minute of slides, 4 minutes of live demo, then the closing slides.
// Slide content lives in slides.tsx. This module holds the order, the timing and the speaker notes.

export type SlideId = 'title' | 'story' | 'trust' | 'answer' | 'demo' | 'verify' | 'built'

export interface SlideScript {
  id: SlideId
  /** Small label above the slide, and the title in the presenter window. */
  label: string
  /** Target speaking time. */
  seconds: number
  notes: string[]
}

export const SLIDES: SlideScript[] = [
  {
    id: 'title',
    label: 'Trustify',
    seconds: 5,
    notes: ['Hi, we are Team 10. This is Trustify.'],
  },
  {
    id: 'story',
    label: 'The story',
    seconds: 15,
    notes: [
      'Picture one package of aid: 5 food boxes.',
      'It leaves an NGO warehouse in Málaga, passes through two carriers, and reaches a clinic in Ronda.',
      'At the second handover, one box is gone.',
    ],
  },
  {
    id: 'trust',
    label: 'The trust gap',
    seconds: 15,
    notes: [
      'Today, when you donate, this is all you get: one message. “Delivered.”',
      'Two in three donors need to trust a charity before they give. Fewer than one in five do.',
      'So about half of donors need trust, and lack it. That is the trust gap.',
      'And trust isn’t a message. It’s a trail.',
    ],
  },
  {
    id: 'answer',
    label: 'Our answer',
    seconds: 20,
    notes: [
      'Trustify gives donors that trail: every handover becomes a signed link.',
      'Sender and receiver meet, scan each other’s phone, take photos and count.',
      'Both sign the same record in MetaMask. An independent notary co-signs. Our contract chains it to the previous link.',
      'The same transaction pays that leg, or freezes only that leg if a box is missing. The aid keeps moving.',
    ],
  },
  {
    id: 'demo',
    label: 'Live demo',
    seconds: 5,
    notes: ['This runs on Sepolia today. Let’s move a package.', 'Press → to open the dashboard.'],
  },
  {
    id: 'verify',
    label: 'Who checks what',
    seconds: 20,
    notes: [
      'So what can someone who does not trust the NGO check?',
      'Anyone: the custody chain and every payment, from public chain data.',
      'Auditors: the manifests and photos, against the hashes on-chain.',
      'No chain proves that a photo tells the truth. Random field verifiers sample deliveries for that.',
    ],
  },
  {
    id: 'built',
    label: 'Built in depth',
    seconds: 15,
    notes: [
      'We built the handover in depth: the Android app, the contract, the notary API, the indexer and this dashboard.',
      'Donor escrow per need and random field verifiers are designed, not built yet.',
      'Thank you.',
    ],
  },
]

export const DEMO_SLIDE = SLIDES.findIndex((slide) => slide.id === 'demo')
export const CLOSING_START = DEMO_SLIDE + 1
export const TOTAL_SECONDS = 5 * 60
export const INTRO_SECONDS = 60

export function resolveSlide(slide: number | 'end'): number {
  if (slide === 'end') return CLOSING_START
  return Math.min(Math.max(0, Math.trunc(slide)), SLIDES.length - 1)
}

/** Proposed beats of the live demo. Adjust them after the rehearsal. `at` is the pitch clock, in seconds. */
export const DEMO_BEATS: { at: number; title: string; where: 'Dashboard' | 'Phones' | 'Slides'; points: string[] }[] = [
  {
    at: 60,
    title: 'The NGO view',
    where: 'Dashboard',
    points: [
      'Everything here comes from contract events on Sepolia.',
      'Needs your attention: PKG-B, 1 of 2 boxes of eggs broken, leg 1 frozen.',
      'Money: paid, frozen, returned, in escrow.',
    ],
  },
  {
    at: 90,
    title: 'A handover, on two phones',
    where: 'Phones',
    points: [
      'Mutual QR scan: PL2. Photos on both phones.',
      'The receiver counts 4 of 5 and records the exception.',
      'Review: 15 of 15 checks. Both sign in MetaMask → Recorded on-chain.',
    ],
  },
  {
    at: 180,
    title: 'The new link, checked in the browser',
    where: 'Dashboard',
    points: [
      'The handover appears in the activity. The leg is paid, or frozen.',
      'Open the drawer: photos match their hashes.',
      'Five checks against the chain: event, manifest, photos, three signers, previous head.',
    ],
  },
  {
    at: 225,
    title: 'Tamper with the evidence',
    where: 'Dashboard',
    points: ['Change one byte of the stored manifest. Reload.', 'Mismatch. “The chain wins.” Restore it.'],
  },
  {
    at: 255,
    title: 'Close',
    where: 'Slides',
    points: ['Press P on the dashboard to open the closing slides.'],
  },
]

/** Stage these before the pitch, so the 4 minutes show the protocol and not the waiting. */
export const BEFORE_THE_PITCH = [
  'API, indexer (INDEXER_CONFIRMATIONS=1) and dashboard run. The Sepolia seed ran.',
  'The auction of the demo package is awarded to phone B. Its bidding window takes minutes.',
  'Open the handover session less than 10 minutes before you sign: the challenge expires.',
  'MetaMask unlocked on both phones and in the browser. Phone screens mirrored on the laptop.',
  'Dashboard in the dark theme, full screen (F). This window on the laptop screen only.',
]
