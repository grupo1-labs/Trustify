// The NGO's complete interaction with the dashboard, against the running indexer, API and Sepolia.
// Data: the Sepolia seed (apps/indexer/scripts/seed-sepolia.ts). Wallet: a mock of MetaMask (wallet.ts).
import { readFileSync } from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import postgres from 'postgres'
import { installWallet } from './wallet.ts'

const labels = JSON.parse(readFileSync(new URL('../src/data/labels.json', import.meta.url), 'utf8')) as {
  packages: Record<string, { name: string }>
}
const idOf = (name: string) => Object.entries(labels.packages).find(([, label]) => label.name === name)![0]
const A = idOf('PKG-A')
const B = idOf('PKG-B')

function databaseUrl(): string {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL
  const file = readFileSync(new URL('../../../.env', import.meta.url), 'utf8')
  return /^DATABASE_URL=(.+)$/m.exec(file)?.[1] ?? 'postgres://poa:poa@localhost:5432/poa'
}

async function signIn(page: Page) {
  await page.getByTestId('sign-in').click()
  await expect(page.getByTestId('account-menu')).toContainText('NonGovOrg')
}

const check = (page: Page, title: string) => page.getByTestId(`check-${title}`)
const CHECK_TITLES = [
  'Record on-chain',
  'Manifest matches the on-chain hash',
  'Photos match their hashes',
  'Signed by sender, receiver and notary',
  'Chained to the link before it',
]

test.beforeEach(async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error' && !/401|Failed to load resource/.test(message.text())) errors.push(message.text())
  })
  ;(page as Page & { errors: string[] }).errors = errors
})

test.afterEach(async ({ page }) => {
  expect((page as Page & { errors: string[] }).errors, 'no errors in the browser console').toEqual([])
})

test('overview: attention first, then totals, then the packages @tablet', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByTestId('app-header')).toContainText('NonGovOrg')
  const attention = page.getByTestId('attention')
  await expect(attention.getByTestId('attention-item').first()).toBeVisible()
  await expect(attention).toContainText('PKG-B')
  await expect(attention).toContainText('Handover #2: accepted with exception')
  await expect(attention).toContainText('0.0035 ETH')

  const table = page.getByTestId('packages')
  for (const name of ['PKG-A', 'PKG-B']) await expect(table).toContainText(name)
  await expect(table).toContainText('Málaga, demo beneficiary')

  // Layout order: attention, totals, list.
  const [attentionBox, moneyBox, tableBox] = await Promise.all([attention.boundingBox(), page.getByTestId('money').boundingBox(), table.boundingBox()])
  expect(attentionBox!.y).toBeLessThan(moneyBox!.y)
  expect(moneyBox!.y).toBeLessThan(tableBox!.y)
  // No horizontal page scroll.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true)
})

test('the header shows the data age of the index', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByTestId('sync-pill')).toContainText(/Sepolia\s*·\s*synced \d+ (s|min) ago/)
})

test('filters: registration date hides the older test runs; search and state narrow the list', async ({ page }) => {
  await page.goto('/')
  const table = page.getByTestId('packages')
  await expect(table.locator('tbody tr').first()).toBeVisible()
  expect(await table.locator('tbody tr').count()).toBeGreaterThan(3)

  await page.getByTestId('date-filter').click()
  const input = page.getByRole('dialog').locator('input[type="text"]').first()
  await input.fill('25/09/2026')
  await page.getByTestId('date-apply').click()
  await expect(page.getByTestId('date-filter')).toContainText('25 Sept 2026')
  // The seed packages remain; the test runs of 24 Sept disappear from the list and from the totals.
  await expect(table).not.toContainText('24 Sept 2026')
  for (const name of ['PKG-A', 'PKG-B']) await expect(table).toContainText(name)
  const rows = await table.locator('tbody tr').count()
  await expect(page.getByTestId('kpi-packages')).toContainText(String(rows))

  await page.getByTestId('package-search').fill('pkg-b')
  await expect(table.locator('tbody tr')).toHaveCount(1)
  await expect(table.locator('tbody tr')).toContainText('PKG-B')
  await page.getByTestId('package-search').fill('')

  await page.getByTestId('status-filter').click()
  await page.getByRole('option', { name: 'Delivered', exact: true }).click()
  await expect(table.locator('tbody tr')).toHaveCount(1)
  await expect(table.locator('tbody tr')).toContainText('PKG-A')
})

test('light and dark themes, remembered across reloads', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('poa.dashboard.theme', 'light'))
  await page.goto('/')
  await expect(page.locator('html')).not.toHaveClass(/dark/)
  const light = await page.evaluate(() => getComputedStyle(document.body).backgroundColor)
  await page.getByTestId('theme-toggle').click()
  await expect(page.locator('html')).toHaveClass(/dark/)
  const dark = await page.evaluate(() => getComputedStyle(document.body).backgroundColor)
  expect(dark).not.toEqual(light)
  expect(await page.evaluate(() => localStorage.getItem('poa.dashboard.theme'))).toBe('dark')
})

test('package B: route, both bids, the winner, the pickup, the exception and the frozen leg, each linked to Etherscan', async ({ page }) => {
  await page.goto('/')
  await page.getByTestId('packages').getByText('PKG-B').click()
  await expect(page).toHaveURL(new RegExp(`#/packages/${B}`))
  await expect(page.getByTestId('package-title')).toContainText('PKG-B')
  await expect(page.getByTestId('stat-frozen')).toContainText('0.0035 ETH')
  await expect(page.getByTestId('stat-paid')).toContainText('0 ETH')

  const nodes = page.getByTestId('route-node')
  await expect(nodes).toHaveCount(4)
  await expect(nodes.nth(0)).toContainText('NonGovOrg')
  await expect(nodes.nth(1)).toContainText('Rápidos Costa del Sol')
  await expect(nodes.nth(1)).toContainText('Leg 1 · frozen')
  await expect(nodes.nth(2)).toContainText('Transportes Sur')
  await expect(nodes.nth(2)).toContainText('Has the package')

  await nodes.nth(1).click()
  const leg1 = page.getByTestId('leg-1')
  await expect(leg1).toContainText('Frozen')
  await expect(leg1).toContainText('0.0028 ETH')
  await expect(leg1).toContainText('0.0025 ETH')
  await expect(leg1).toContainText('Winner')
  await expect(leg1).toContainText('Logística Axarquía')

  const activity = page.getByTestId('activity')
  for (const text of ['Registered', 'Leg 1 auction opened', 'Bid 0.0028 ETH', 'Bid 0.0025 ETH · lowest', 'Leg 1 awarded to Rápidos Costa del Sol', 'Pickup · NonGovOrg → Rápidos Costa del Sol', 'Handover #2', 'Accepted with exception', 'Leg 1 frozen · 0.0035 ETH']) {
    await expect(activity).toContainText(text)
  }
  const items = activity.getByTestId('activity-item')
  const count = await items.count()
  for (let i = 0; i < count; i++) await expect(items.nth(i).locator('a[href^="https://sepolia.etherscan.io/tx/0x"]')).toHaveCount(1)

  await page.getByTestId('activity-filter').getByText('Money').click()
  await expect(activity).toContainText('Leg 1 frozen')
  await expect(activity).not.toContainText('Pickup ·')
})

test('package A: delivered, both legs paid', async ({ page }) => {
  await page.goto(`/#/packages/${A}`)
  await expect(page.getByTestId('package-title')).toContainText('PKG-A')
  await expect(page.getByTestId('stat-paid')).toContainText('0.0047 ETH')
  await expect(page.getByTestId('route-node')).toHaveCount(4)
  await expect(page.getByTestId('route-node').nth(3)).toContainText('Has the package')
  await expect(page.getByTestId('activity')).toContainText('Leg 1 paid · 0.0025 ETH')
  await expect(page.getByTestId('activity')).toContainText('Leg 2 paid · 0.0022 ETH')
})

test('without sign-in the chain checks still run; the manifest and photos wait for the wallet', async ({ page }) => {
  await page.goto(`/#/packages/${B}/handovers/2`)
  const drawer = page.getByTestId('handover-drawer')
  await expect(drawer).toContainText('Handover #2')
  await expect(drawer.getByTestId('sign-in-hint')).toBeVisible()
  await expect(check(page, 'Record on-chain')).toHaveAttribute('data-state', 'verified')
  await expect(check(page, 'Chained to the link before it')).toHaveAttribute('data-state', 'verified')
  await expect(check(page, 'Manifest matches the on-chain hash')).toHaveAttribute('data-state', 'unavailable')
})

test('a rejected signature leaves the NGO signed out', async ({ page }) => {
  await installWallet(page, { reject: true })
  await page.goto('/')
  await page.getByTestId('sign-in').click()
  await expect(page.getByTestId('sign-in')).toBeEnabled()
  await expect(page.getByTestId('account-menu')).toHaveCount(0)
})

test('the exception drawer: the broken box of eggs, the sender acknowledges, photos, and all five checks pass', async ({ page }) => {
  const wallet = await installWallet(page)
  await page.goto(`/#/packages/${B}`)
  await signIn(page)
  expect(wallet.requests).toContain('personal_sign')
  await expect(page.getByTestId('stat-contents')).toContainText('1 of 2 × Box of eggs, 30 eggs')
  // Signed in: the NGO's terms of each leg, checked against termsHash on-chain.
  await page.getByTestId('route-node').nth(1).click()
  const route = page.getByTestId('leg-1').getByTestId('leg-route')
  await expect(route).toContainText('NonGovOrg warehouse')
  await expect(route).toContainText('Puerto Seco de Antequera')
  await expect(route).toContainText('Transport')
  await expect(route).toContainText('The terms match the hash on-chain')

  await page.getByTestId('open-handover').last().click()
  const drawer = page.getByTestId('handover-drawer')
  await expect(drawer).toContainText('Accepted with exception · 1 of 2')
  await expect(drawer.getByTestId('content-row').first()).toContainText('Box of eggs, 30 eggs')
  await expect(drawer).toContainText('One box of eggs arrived broken')
  await expect(drawer).toContainText('acknowledges')
  await expect(drawer).toContainText('The box fell in my van during the trip.')
  await expect(drawer.getByTestId('access-log-note')).toBeVisible()

  const photos = drawer.getByTestId('photo')
  await expect(photos).toHaveCount(2)
  for (let i = 0; i < 2; i++) {
    const image = photos.nth(i).locator('img')
    await expect(image).toBeVisible()
    // Real photos of the broken box, from apps/indexer/scripts/seed-photos/.
    expect(await image.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(640)
    await expect(photos.nth(i)).toContainText('hash matches')
  }
  for (const title of CHECK_TITLES) await expect(check(page, title)).toHaveAttribute('data-state', 'verified')
  await expect(drawer.getByTestId('overall-state')).toHaveAttribute('data-state', 'verified')

  // A photo opens at full size over the drawer, not in a new tab. Arrows move between photos; Escape closes it.
  await photos.first().getByTestId('photo-open').click()
  const viewer = page.getByTestId('photo-viewer')
  await expect(viewer).toBeVisible()
  await expect(viewer).toContainText('1 of 2')
  await expect(viewer).toContainText('hash matches')
  expect(await viewer.getByTestId('photo-viewer-image').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(640)
  await page.keyboard.press('ArrowRight')
  await expect(viewer).toContainText('2 of 2')
  await expect(page.getByTestId('photo-viewer-backdrop')).toHaveCSS('opacity', '1')
  await page.screenshot({ path: '../../../.scratch/playwright/photo-viewer.png' })
  await page.keyboard.press('Escape')
  await expect(viewer).toHaveCount(0)
  await expect(drawer).toBeVisible()
})

test('a changed byte in a stored manifest shows Mismatch: the chain wins', async ({ page }) => {
  const sql = postgres(databaseUrl(), { onnotice: () => {} })
  const [row] = await sql<Array<{ session_id: string }>>`
    select session_id from sessions where package_id = ${B} and state = 'CONFIRMED' and (manifest->'record'->>'seq')::int = 2`
  expect(row, 'the seed stored the manifest of handover #2').toBeTruthy()
  const path = '{manifest,exception,description}'
  await sql`update sessions set manifest = jsonb_set(manifest, ${path}::text[], to_jsonb((manifest #>> ${path}::text[]) || '!')) where session_id = ${row!.session_id}`
  try {
    await installWallet(page)
    await page.goto(`/#/packages/${B}`)
    await signIn(page)
    await page.goto(`/#/packages/${B}/handovers/2`)
    await expect(check(page, 'Manifest matches the on-chain hash')).toHaveAttribute('data-state', 'mismatch')
    // Only the manifest changed: the signed record still matches the chain.
    await expect(check(page, 'Record on-chain')).toHaveAttribute('data-state', 'verified')
    await expect(check(page, 'Signed by sender, receiver and notary')).toHaveAttribute('data-state', 'verified')
    await expect(page.getByTestId('mismatch-banner')).toContainText('The chain wins')
    await expect(page.getByTestId('overall-state')).toHaveAttribute('data-state', 'mismatch')
  } finally {
    await sql`update sessions set manifest = jsonb_set(manifest, ${path}::text[], to_jsonb(left(manifest #>> ${path}::text[], -1))) where session_id = ${row!.session_id}`
    await sql.end()
  }
})

// The clean contract of 2026-09-25 has no older test package without stored evidence.
test.skip('an older test package without stored evidence: the chain checks pass, the evidence is not available', async ({ page }) => {
  await installWallet(page)
  await page.goto('/')
  await signIn(page)
  const table = page.getByTestId('packages')
  const old = table.locator('tbody tr', { hasText: 'Test run' }).filter({ hasText: 'Delivered' }).first()
  await old.click()
  await expect(page.getByTestId('package-title')).toContainText('Test run')
  await page.getByTestId('open-handover').first().click()
  await expect(page.getByTestId('evidence-unavailable')).toBeVisible()
  await expect(check(page, 'Record on-chain')).toHaveAttribute('data-state', 'verified')
  await expect(check(page, 'Chained to the link before it')).toHaveAttribute('data-state', 'verified')
})

test('the drawer closes with its button and with Escape, back to the package page', async ({ page }) => {
  await page.goto(`/#/packages/${B}/handovers/1`)
  const drawer = page.getByTestId('handover-drawer')
  await expect(drawer).toContainText('Pickup')
  await page.getByRole('button', { name: 'Close' }).click()
  await expect(drawer).toHaveCount(0)
  await expect(page).toHaveURL(new RegExp(`#/packages/${B}$`))
  await page.getByTestId('open-handover').first().click()
  await expect(page.getByTestId('handover-drawer')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('handover-drawer')).toHaveCount(0)
})

// The seed of 2026-09-25 has no open auction (PKG-C is gone): the E2E_SEPOLIA_WRITES test cancels one instead.
test.skip('auction buttons: close waits for the end of the window; cancel only without bids', async ({ page }) => {
  await page.goto(`/#/packages/${idOf('PKG-C')}`)
  await page.getByTestId('route-node').nth(1).click()
  const leg1 = page.getByTestId('leg-1')
  await expect(leg1.getByTestId('close-auction')).toBeDisabled()
  await expect(leg1).toContainText('Close unlocks when the bidding window ends')
  await expect(leg1.getByTestId('cancel-auction')).toHaveCount(0)
  await page.getByTestId('route-node').nth(2).click()
  await expect(page.getByTestId('leg-2').getByTestId('cancel-auction')).toBeEnabled()
})

test('the package form shows the route with addresses, the escrow and the wallet confirmations', async ({ page }) => {
  await installWallet(page)
  await page.goto('/')
  await page.getByTestId('new-package').click()
  const sheet = page.getByTestId('new-package-sheet')
  await expect(sheet).toContainText('Sign in as the NGO first')
  await expect(sheet.getByTestId('register')).toBeDisabled()
  await sheet.getByRole('button', { name: 'Sign in with MetaMask' }).click()
  await expect(sheet.getByTestId('register')).toBeEnabled()
  await expect(sheet).toContainText('Calle Alfred Nobel, Polígono Guadalhorce, 29004 Málaga')
  await expect(sheet).toContainText('Avenida Poeta Muñoz Rojas, 29200 Antequera')
  await expect(sheet.getByTestId('escrow-total')).toHaveText('0.006 ETH')
  await sheet.getByTestId('budget').fill('0')
  await expect(sheet).toContainText('The budget must be more than zero.')
  await expect(sheet.getByTestId('register')).toBeDisabled()
})

// Writes to Sepolia: a package, one auction with a 2-minute window, then its cancellation. Opt-in.
test('the NGO registers a package, cancels its auction, publishes the leg again, corrects the package and withdraws the correction', async ({ page }) => {
  test.skip(!process.env.E2E_SEPOLIA_WRITES, 'Set E2E_SEPOLIA_WRITES=1: this test spends Sepolia ETH.')
  test.setTimeout(900_000)
  const wallet = await installWallet(page)
  await page.goto('/')
  await page.getByTestId('sign-in').click()
  await expect(page.getByTestId('account-menu')).toBeVisible()
  await page.getByTestId('new-package').click()
  const sheet = page.getByTestId('new-package-sheet')
  await sheet.getByTestId('reference').fill('PKG-E2E')
  await sheet.getByRole('button', { name: 'Remove stop' }).first().click()
  await expect(sheet.getByTestId('escrow-total')).toHaveText('0.003 ETH')
  await sheet.getByTestId('register').click()
  await expect(sheet.getByTestId('open-new-package')).toBeVisible({ timeout: 180_000 })
  for (const id of ['package', 'items', 'leg-1', 'terms-1']) await expect(sheet.getByTestId(`step-${id}`)).toHaveAttribute('data-state', 'done')
  expect(wallet.transactions).toHaveLength(2)
  await sheet.getByTestId('open-new-package').click()

  await expect(page.getByTestId('package-title')).toContainText('PKG-E2E', { timeout: 150_000 })
  // The auction can be one block after the registration: wait until the index has the leg.
  await expect(page.getByTestId('route-node')).toHaveCount(3, { timeout: 150_000 })
  await page.getByTestId('route-node').nth(1).click()
  const leg = page.getByTestId('leg-1')
  await expect(leg.getByTestId('leg-route')).toContainText('Hospital de Antequera')
  await expect(leg.getByTestId('leg-route')).toContainText('The terms match the hash on-chain')
  await leg.getByTestId('cancel-auction').click()

  // The receipt updates the page at once: no wait for the 5 confirmations of the index.
  const cancelled = Date.now()
  await expect(leg.getByTestId('publish-again-1')).toBeVisible({ timeout: 60_000 })
  expect(Date.now() - cancelled).toBeLessThan(45_000)
  await expect(page.getByTestId('confirming')).toBeVisible()
  await expect(page.getByTestId('activity-confirming').first()).toBeVisible()
  await expect(page.getByTestId('stat-returned')).toContainText('0.003 ETH')
  // The overview row changes too, before the index has the cancellation.
  const packagePage = page.url()
  const shortId = packagePage.split('/packages/')[1]!.slice(0, 10)
  await page.goto('/')
  await page.getByTestId('package-search').fill(shortId)
  await expect(page.getByTestId('packages').locator('tbody tr').first()).toContainText('At the warehouse', { timeout: 10_000 })
  await page.goto(packagePage)
  await page.getByTestId('route-node').nth(1).click()

  // The contract freed the leg: a new auction with the same terms.
  await leg.getByTestId('publish-again-1').click()
  const again = page.getByTestId('publish-again')
  await again.getByTestId('again-budget').fill('0.002')
  await again.getByTestId('publish-again-confirm').click()
  await expect(leg.getByTestId('cancel-auction')).toBeVisible({ timeout: 60_000 })
  expect(wallet.transactions).toHaveLength(4)
  await expect(leg.getByTestId('leg-route')).toContainText('The terms match the hash on-chain')
  // The index confirms the events, and the marker goes away.
  await expect(page.getByTestId('confirming')).toBeHidden({ timeout: 180_000 })

  // A correction: the form opens with the old values; the open auction is cancelled first.
  const original = page.url()
  await page.getByTestId('correct-package').click()
  const correction = page.getByTestId('new-package-sheet')
  await expect(correction).toContainText('Correct PKG-E2E')
  await expect(correction).toContainText('The leg 1 auction of PKG-E2E will be cancelled')
  await expect(correction.getByTestId('reference')).toHaveValue('PKG-E2E')
  await expect(correction.getByTestId('stop-0')).toContainText('Hospital de Antequera')
  await correction.getByTestId('quantity-0').fill('5')
  await correction.getByTestId('register').click()
  await expect(correction.getByTestId('open-new-package')).toBeVisible({ timeout: 240_000 })
  for (const id of ['cancel-1', 'package', 'items', 'leg-1', 'terms-1', 'replace']) await expect(correction.getByTestId(`step-${id}`)).toHaveAttribute('data-state', 'done')
  expect(wallet.transactions).toHaveLength(7)
  await correction.getByTestId('open-new-package').click()
  const corrected = page.url()
  expect(corrected).not.toBe(original)

  // Withdraw the correction too: its auction is cancelled, then the API records the withdrawal.
  await page.getByTestId('withdraw-package').click({ timeout: 150_000 })
  const withdraw = page.getByTestId('withdraw-popover')
  await withdraw.getByTestId('withdraw-confirm').click()
  await expect(page.getByTestId('package-withdrawn')).toContainText('Withdrawn by the NGO', { timeout: 120_000 })
  expect(wallet.transactions).toHaveLength(8)

  await page.goto(original)
  await expect(page.getByTestId('package-withdrawn')).toContainText('Replaced by PKG-E2E')
  await page.getByTestId('open-replacement').click()
  await expect(page).toHaveURL(corrected)
  await page.goto('/')
  await expect(page.getByTestId('show-withdrawn')).toBeVisible()
})
