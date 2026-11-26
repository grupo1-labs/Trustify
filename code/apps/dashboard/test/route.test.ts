// Hash routes of the dashboard, the pitch deck and the presenter window.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { href, parseRoute } from '../src/hooks/use-route.ts'
import { CLOSING_START, DEMO_SLIDE, SLIDES, resolveSlide } from '../src/pitch/script.ts'

const PKG = `0x${'ab'.repeat(32)}`

test('dashboard routes keep their meaning', () => {
  assert.deepEqual(parseRoute(''), { page: 'overview' })
  assert.deepEqual(parseRoute('#/'), { page: 'overview' })
  assert.deepEqual(parseRoute(`#/packages/${PKG}`), { page: 'package', packageId: PKG, seq: null })
  assert.deepEqual(parseRoute(`#/packages/${PKG}/handovers/2`), { page: 'package', packageId: PKG, seq: 2 })
})

test('#/pitch opens the first slide, #/pitch/<n> opens slide n, #/pitch/end opens the closing slides', () => {
  assert.deepEqual(parseRoute('#/pitch'), { page: 'pitch', slide: 0 })
  assert.deepEqual(parseRoute('#/pitch/'), { page: 'pitch', slide: 0 })
  assert.deepEqual(parseRoute('#/pitch/3'), { page: 'pitch', slide: 2 })
  assert.deepEqual(parseRoute('#/pitch/end'), { page: 'pitch', slide: 'end' })
  assert.deepEqual(parseRoute('#/presenter'), { page: 'presenter' })
})

test('href.pitch round-trips through parseRoute', () => {
  for (let slide = 0; slide < SLIDES.length; slide++) assert.deepEqual(parseRoute(href.pitch(slide)), { page: 'pitch', slide })
})

test('resolveSlide maps "end" to the closing slides and clamps out-of-range numbers', () => {
  assert.equal(resolveSlide('end'), CLOSING_START)
  assert.equal(resolveSlide(-4), 0)
  assert.equal(resolveSlide(999), SLIDES.length - 1)
  assert.equal(resolveSlide(1), 1)
})

test('the demo slide is the last slide of the intro, and the intro fits in one minute', () => {
  assert.equal(SLIDES[DEMO_SLIDE]?.id, 'demo')
  assert.equal(DEMO_SLIDE + 1, CLOSING_START)
  const intro = SLIDES.slice(0, CLOSING_START).reduce((sum, slide) => sum + slide.seconds, 0)
  assert.ok(intro <= 60, `intro takes ${intro} s`)
})
