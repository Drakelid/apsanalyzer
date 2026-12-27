import { expect, test, type Page } from '@playwright/test'
import { startDemo } from './helpers'

test.use({ serviceWorkers: 'block' })

const back = (page: Page) => page.getByRole('link', { name: /^Back to / })
const scrolled = (page: Page): Promise<number> => page.evaluate(() => Math.round(window.scrollY))

/** Opens the last occurrence of the first insight, which is far down on the page. */
async function openLastOccurrence(page: Page): Promise<{ readonly title: string; readonly position: number }> {
  await page.locator('a.insight').first().click()
  const title = await page.getByRole('heading', { level: 1 }).innerText()
  const last = page.locator('ul.items a.item-link').last()
  await last.scrollIntoViewIfNeeded()
  const position = await scrolled(page)
  expect(position).toBeGreaterThan(300)
  await last.click()
  await expect(page.getByRole('img', { name: 'Glucose through the day' })).toBeVisible()
  expect(await scrolled(page)).toBe(0)
  return { title, position }
}

test('a day opened from an insight leads back to the same place in it', async ({ page }) => {
  await startDemo(page)
  const { title, position } = await openLastOccurrence(page)
  await page.getByRole('link', { name: 'Day before' }).click()
  await back(page).click()
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible()
  await expect.poll(async () => Math.abs((await scrolled(page)) - position)).toBeLessThan(5)

  await back(page).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Overview' })).toBeVisible()
  await expect(back(page)).toHaveCount(0)
})

test('the back button of the browser returns to the same place', async ({ page }) => {
  await startDemo(page)
  const { title, position } = await openLastOccurrence(page)
  await page.goBack()
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible()
  await expect.poll(async () => Math.abs((await scrolled(page)) - position)).toBeLessThan(5)
})

test('the overview keeps its place after the app was opened in the usual way', async ({ page }) => {
  await startDemo(page)
  await page.goto('about:blank')
  await page.goto('/')
  const card = page.locator('a.insight').last()
  // In the middle of the screen, so that the click itself does not scroll the page.
  await card.evaluate((element) => element.scrollIntoView({ block: 'center' }))
  const position = await scrolled(page)
  expect(position).toBeGreaterThan(100)
  await card.click()
  await back(page).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Overview' })).toBeVisible()
  await expect.poll(async () => Math.abs((await scrolled(page)) - position)).toBeLessThan(5)
})

test('the tab bar starts afresh, without a link back', async ({ page }) => {
  await startDemo(page)
  await page.locator('a.insight').first().click()
  await expect(back(page)).toBeVisible()
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Day' }).click()
  await expect(page.getByRole('img', { name: 'Glucose through the day' })).toBeVisible()
  await expect(back(page)).toHaveCount(0)
})

test('focus stays on the control when the last day is reached', async ({ page }) => {
  await startDemo(page)
  await page.goto('/#/day')
  await page.getByRole('link', { name: 'Day before' }).click()
  const after = page.getByRole('link', { name: 'Day after' })
  await expect(after).toHaveAttribute('href', /day/)
  await after.focus()
  await page.keyboard.press('Enter')
  await expect(after).toHaveAttribute('aria-disabled', 'true')
  await expect(after).toBeFocused()
})

test('screens under More and the list of reports can be left again', async ({ page }) => {
  await startDemo(page)
  const tabs = page.getByRole('navigation', { name: 'Main' })
  await tabs.getByRole('link', { name: 'More' }).click()
  await page.getByRole('link', { name: /^Connections/ }).click()
  await page.getByRole('link', { name: 'Nightscout' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Connect Nightscout' })).toBeVisible()
  await back(page).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Connections' })).toBeVisible()
  await back(page).click()
  await expect(page.getByRole('heading', { level: 1, name: 'More' })).toBeVisible()

  await tabs.getByRole('link', { name: 'Reports' }).click()
  await expect(page.getByRole('main').getByRole('listitem')).toHaveCount(10)
  await page.getByRole('link', { name: /^Lows and highs/ }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Lows and highs' })).toBeVisible()
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused()
  await back(page).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Reports' })).toBeVisible()
})

test('the main navigation is at the bottom of a phone and at the top of a wide screen', async ({ page }) => {
  await startDemo(page)
  const tabs = page.getByRole('navigation', { name: 'Main' })
  const phone = (await tabs.boundingBox())!
  expect(phone.y + phone.height).toBeCloseTo(page.viewportSize()!.height, 0)

  await page.setViewportSize({ width: 1024, height: 800 })
  await expect.poll(async () => (await tabs.boundingBox())!.y).toBeLessThan(20)
  await page.evaluate(() => window.scrollTo(0, 600))
  await expect(tabs).toBeInViewport()
})

test('what stands out can be seen soon after the figures', async ({ page }) => {
  await startDemo(page)
  const box = (await page.getByRole('heading', { name: 'What stands out' }).boundingBox())!
  expect(box.y).toBeLessThan(page.viewportSize()!.height)
})
