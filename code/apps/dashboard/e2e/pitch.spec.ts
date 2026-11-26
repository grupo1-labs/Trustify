// The pitch: slides over the dashboard, the dissolve into the live demo, the closing slides and the presenter window.
// Needs only the dashboard server: the slides read no data.
import { expect, test } from '@playwright/test'

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.removeItem('poa.pitch.startedAt'))
})

test('the slides open over the dashboard, dissolve into it, and P brings back the closing slides', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))

  await page.goto('/#/pitch')
  const deck = page.getByTestId('pitch-deck')
  await expect(deck).toHaveAttribute('aria-label', 'Slide 1 of 7: Trustify')
  await expect(deck.getByRole('heading', { name: 'Trustify' })).toBeVisible()

  await page.keyboard.press('ArrowRight')
  await expect(page).toHaveURL(/#\/pitch\/2$/)
  await expect(deck.getByText('One package of aid.')).toBeVisible()
  await expect(deck.getByText('one box is gone.')).toBeVisible({ timeout: 10_000 })

  await page.keyboard.press('n')
  await expect(page.getByTestId('pitch-notes')).toContainText('Picture one package of aid')
  await page.keyboard.press('n')
  await expect(page.getByTestId('pitch-notes')).toHaveCount(0)

  await page.keyboard.press('PageDown')
  await page.keyboard.press('PageDown')
  await page.keyboard.press('PageDown')
  await expect(deck.getByText('Let’s move a package.')).toBeVisible()

  // Past the demo slide, the deck fades out and leaves the dashboard.
  await page.keyboard.press('ArrowRight')
  await expect(page).toHaveURL(/#\/$/)
  await expect(deck).toHaveCount(0)
  await expect(page.getByTestId('app-header')).toBeVisible()

  await page.keyboard.press('p')
  await expect(page).toHaveURL(/#\/pitch\/end$/)
  await expect(page.getByTestId('pitch-deck')).toHaveAttribute('aria-label', 'Slide 6 of 7: Who checks what')
  await page.keyboard.press('ArrowRight')
  await expect(page.getByTestId('pitch-deck').getByText('Thank you.')).toBeVisible()

  expect(errors).toEqual([])
})

test('the presenter window follows the deck and drives it', async ({ page, context }) => {
  await page.goto('/#/pitch/3')
  const presenter = await context.newPage()
  await presenter.goto('/#/presenter')
  await expect(presenter.getByTestId('presenter')).toContainText('Connected to the deck window')
  await expect(presenter.getByRole('heading', { level: 1 })).toHaveText('The trust gap')
  await expect(page.getByTestId('pitch-deck').getByText('Trust isn’t a message.')).toBeVisible({ timeout: 15_000 })
  await expect(page.getByTestId('pitch-deck').getByText(/Donor Trust Report 2026/)).toBeVisible()

  await presenter.getByRole('button', { name: 'Next' }).click()
  await expect(page).toHaveURL(/#\/pitch\/4$/)
  await expect(presenter.getByRole('heading', { level: 1 })).toHaveText('Our answer')
  await expect(presenter.getByTestId('presenter-clock')).not.toHaveText('0:00', { timeout: 5_000 })

  await page.keyboard.press('ArrowRight')
  await expect(presenter.getByRole('heading', { level: 1 })).toHaveText('Live demo')
  await presenter.getByRole('button', { name: 'Next' }).click()
  await expect(page).toHaveURL(/#\/$/)
  await expect(presenter.getByText('A handover, on two phones')).toBeVisible()

  await presenter.getByRole('button', { name: 'Closing slides' }).click()
  await expect(page).toHaveURL(/#\/pitch\/6$/)
})
