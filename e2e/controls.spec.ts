import { expect, test, type Page } from '@playwright/test'
import { expectNoOverflow, startDemo } from './helpers'

test.use({ serviceWorkers: 'block' })

const MINUTE = 60_000
const DAY = 86_400_000

/** A date this many days ago, by the clock of the phone. */
const daysAgo = (page: Page, days: number): Promise<string> =>
  page.evaluate(([ms, minute]) => {
    const now = new Date(Date.now() - ms!)
    return new Date(now.getTime() - now.getTimezoneOffset() * minute!).toISOString().slice(0, 10)
  }, [days * DAY, MINUTE])

async function expectResults(page: Page): Promise<void> {
  await expect(page.getByText('Working out the results…')).toHaveCount(0)
}

test('a control keeps focus while its results load', async ({ page }) => {
  await startDemo(page)
  const month = page.getByRole('group', { name: 'Days to show' }).getByRole('button', { name: '30' })
  await month.focus()
  await page.keyboard.press('Enter')
  await expectResults(page)
  await expect(month).toBeFocused()

  await page.getByRole('button', { name: 'Custom' }).click()
  const first = page.getByLabel('First day')
  await first.focus()
  await first.fill(await daysAgo(page, 20))
  await expectResults(page)
  await expect(first).toBeFocused()

  await page.goto('/#/reports/range')
  const report = page.getByRole('combobox').first()
  await report.focus()
  await report.selectOption({ label: 'Statistics' })
  await expect(page.getByRole('heading', { level: 1, name: 'Statistics' })).toBeVisible()
  await expectResults(page)
  await expect(report).toBeFocused()

  await page.goto('/#/day')
  const day = page.getByLabel('Go to')
  await day.focus()
  await day.fill(await daysAgo(page, 3))
  await expect(page).toHaveURL(new RegExp(await daysAgo(page, 3)))
  await expectResults(page)
  await expect(day).toBeFocused()
})

test('half-typed and impossible dates are never used', async ({ page }) => {
  await startDemo(page)
  await page.goto('/#/day')
  const day = page.getByLabel('Go to')
  const address = page.url()
  await day.fill('0002-03-04')
  expect(page.url()).toBe(address)
  await expect(day).toHaveValue('0002-03-04')
  await day.blur()
  await expect(day).toHaveValue(await daysAgo(page, 0))

  await page.goto('/#/day/0002-03-04')
  await expect(day).toHaveValue(await daysAgo(page, 0))
  await expectResults(page)
})

test('focus follows a question and its answer', async ({ page }) => {
  await startDemo(page)
  await page.goto('/#/settings')
  await expect(page.getByRole('button', { name: 'Delete pregnancy data' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Delete everything' }).click()
  const cancel = page.getByRole('button', { name: 'Cancel' })
  await expect(cancel).toBeFocused()
  await cancel.click()
  await expect(page.getByRole('button', { name: 'Delete everything' })).toBeFocused()
})

test('a touched value stays readable after the finger is lifted', async ({ page }) => {
  await startDemo(page)
  await page.goto('/#/reports/agp')
  await expectResults(page)
  const chart = page.locator('figure.chart').first()
  await chart.getByRole('img').tap()
  await expect(chart.locator('.readout strong')).toBeVisible()
})

test('a square in the heatmap leads to its day', async ({ page }) => {
  await startDemo(page)
  await page.goto('/#/reports/heatmap')
  await expectResults(page)
  await expect(page.getByText(/Sensor coverage >?\d+%/)).toBeVisible()
  await page.locator('figure.chart rect[class^="dot-"]').first().click()
  await page.getByRole('link', { name: 'Open the day' }).click()
  await expect(page.getByRole('img', { name: 'Glucose through the day' })).toBeVisible()
})

test('daily profiles form a calendar with a link for each day', async ({ page }) => {
  await startDemo(page)
  await page.goto('/#/reports/days')
  await expectResults(page)
  const days = page.locator('.calendar a')
  await expect(days).toHaveCount(14)
  await days.first().click()
  await expect(page.getByRole('img', { name: 'Glucose through the day' })).toBeVisible()
})

test('the day lists its carbs and boluses', async ({ page }) => {
  await startDemo(page)
  await page.goto(`/#/day/${await daysAgo(page, 2)}`)
  await expect(page.getByText(/\d+ g carbs/).first()).toBeVisible()
  await expect(page.getByText(/Bolus \d+\.\d U/).first()).toBeVisible()
})

test('the printed report does not hint at slow absorption unless asked to', async ({ page }) => {
  await startDemo(page)
  await page.goto('/#/context')
  await page.getByRole('button', { name: 'Turn on' }).first().click()
  await page.getByLabel('First day').fill(await daysAgo(page, 60))
  await page.goto('/#/print')
  const report = page.locator('article')
  await expect(report.getByRole('heading', { name: 'Patterns to discuss' })).toBeVisible()
  await expect(report).not.toContainText(/\bslow|absor/i)
  await page.getByRole('checkbox', { name: /Include health context/ }).check()
  await expect(report).toContainText(/\bslow/i)
})

test('a report from a dark screen prints in light colours', async ({ page }) => {
  await startDemo(page)
  await page.goto('/#/print')
  const colours = (): Promise<string[]> =>
    page.evaluate(() => {
      const style = getComputedStyle(document.documentElement)
      return [
        'paper', 'surface', 'ink', 'ink-2', 'action', 'action-soft', 'alert', 'alert-soft', 'note-soft',
        'series-1', 'series-2', 'series-muted', 'in-range', 'median',
      ].map((name) => style.getPropertyValue(`--${name}`).trim())
    })
  await page.emulateMedia({ media: 'print', colorScheme: 'light' })
  const light = await colours()
  expect(light).not.toContain('')
  await page.emulateMedia({ media: 'print', colorScheme: 'dark' })
  expect(await colours()).toEqual(light)
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark' })
  expect(await colours()).toEqual(light)
})

test('passing through another month while typing does not move the first day', async ({ page }) => {
  await startDemo(page)
  await page.getByRole('button', { name: 'Custom' }).click()
  const first = page.getByLabel('First day')
  const last = page.getByLabel('Last day')
  const start = await daysAgo(page, 20)
  await first.fill(start)
  await last.focus()
  // The first keys give an early date, and the next ones the date that was meant.
  await last.fill(await daysAgo(page, 60))
  await expect(first).toHaveValue(await daysAgo(page, 60))
  await last.fill(await daysAgo(page, 2))
  await expect(first).toHaveValue(start)
})

test('the table under the heatmap leads to a day by keyboard', async ({ page }) => {
  await startDemo(page)
  await page.goto('/#/reports/heatmap')
  await page.getByText('Show as table').click()
  await page.getByRole('rowheader').getByRole('link').first().focus()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/#\/day\/\d{4}-\d\d-\d\d$/)
})

test('targets chosen at the start are used for all data', async ({ page }, info) => {
  await page.setViewportSize({ width: 320, height: 800 })
  await page.goto('/')
  await expectNoOverflow(page)
  await page.getByRole('button', { name: 'mg/dL' }).click()
  await page.getByRole('button', { name: 'Older or high-risk adult' }).click()
  await expect(page.getByText(/70–180 mg\/dL, with a goal of at least 50% .* less than 1% below/)).toBeVisible()
  await page.screenshot({ path: `test-results/screens/${info.project.name}-onboarding.png`, fullPage: true })
  await page.getByRole('checkbox', { name: /not for treatment decisions/ }).check()
  await page.getByRole('button', { name: 'Try with demo data' }).click()
  await expect(page.getByRole('heading', { name: 'What stands out' })).toBeVisible()
  await page.goto('/#/settings')
  await expect(page.getByText(/Older or high-risk adult, .* for all dates/)).toBeVisible()
})
