import { expect, test } from '@playwright/test'
import { expectNoOverflow, startDemo, watch } from './helpers'

test.use({ serviceWorkers: 'block' })

const SCREENS = [
  { path: '', heading: 'Overview' },
  { path: 'reports/range', heading: 'Time in range' },
  { path: 'reports/agp', heading: 'Typical day (AGP)' },
  { path: 'reports/statistics', heading: 'Statistics' },
  { path: 'reports/days', heading: 'Daily profiles' },
  { path: 'reports/overlay', heading: 'Days on top of each other' },
  { path: 'reports/heatmap', heading: 'Hours and days' },
  { path: 'reports/trends', heading: 'Trends' },
  { path: 'reports/episodes', heading: 'Lows and highs' },
  { path: 'reports/insulin', heading: 'Insulin' },
  { path: 'reports/meals', heading: 'Meals' },
  { path: 'compare', heading: 'Compare' },
  { path: 'more', heading: 'More' },
  { path: 'connections', heading: 'Connections' },
  { path: 'connections/new', heading: 'Connect Nightscout' },
  { path: 'connections/file', heading: 'Import a file' },
  { path: 'context', heading: 'Health context' },
  { path: 'settings', heading: 'Settings' },
  { path: 'print', heading: 'Report for a clinic visit' },
]

const goTo = (path: string): string => `/#/${path}`

for (const scheme of ['light', 'dark'] as const) {
  test(`every screen works with demo data, ${scheme}`, async ({ page }, info) => {
    await page.emulateMedia({ colorScheme: scheme })
    const seen = watch(page)
    await startDemo(page)
    for (const { path, heading } of SCREENS) {
      await page.goto(goTo(path))
      await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible()
      await expect(page.getByText('Working out the results…')).toHaveCount(0)
      await expectNoOverflow(page)
      expect(seen.errors, `errors on ${heading}`).toEqual([])
      const name = path === '' ? 'overview' : path.replaceAll('/', '-')
      await page.screenshot({ path: `test-results/screens/${info.project.name}-${scheme}-${name}.png`, fullPage: true })
      // Playwright adds a style of its own to take the picture, which the security policy refuses.
      seen.errors.length = 0
    }
    expect([...seen.hosts]).toEqual(['localhost:4173'])
    expect([...seen.methods]).toEqual(['GET'])
  })
}

for (const width of [320, 375, 768, 1024, 1440]) {
  test(`no screen scrolls sideways at ${width} pixels`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 800 })
    await startDemo(page)
    for (const { path, heading } of SCREENS) {
      await page.goto(goTo(path))
      await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible()
      await expect(page.getByText('Working out the results…')).toHaveCount(0)
      // Tables behind the charts are wide, and must scroll inside their own frame.
      await page.evaluate(() => document.querySelectorAll('details').forEach((d) => { d.open = true }))
      await expectNoOverflow(page)
    }
    await page.goto('/#/')
    await page.screenshot({ path: `test-results/screens/${info.project.name}-${width}-overview.png`, fullPage: true })
  })
}

test('an insight leads to its days, and can be hidden and shown again', async ({ page }, info) => {
  await startDemo(page)
  const card = page.locator('a.insight').first()
  const title = await card.getByRole('heading').innerText()
  await card.click()
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible()
  await page.screenshot({ path: `test-results/screens/${info.project.name}-insight.png`, fullPage: true })
  const insightAddress = page.url()

  await page.locator('ul.items a.item-link').first().click()
  await expect(page.getByRole('img', { name: 'Glucose through the day' })).toBeVisible()
  await page.screenshot({ path: `test-results/screens/${info.project.name}-day.png`, fullPage: true })

  await page.goto(insightAddress)
  await page.getByRole('button', { name: 'Hide for 14 days' }).click()
  await expect(page.getByText(/1 hidden by you for 14 days/)).toBeVisible()
  await expect(page.locator('a.insight').filter({ hasText: title })).toHaveCount(0)

  await page.goto(insightAddress)
  await page.getByRole('button', { name: 'Show it again' }).click()
  await page.goto('/#/')
  await expect(page.locator('a.insight').filter({ hasText: title })).toHaveCount(1)
})

test('a low can be left out and included again', async ({ page }) => {
  await startDemo(page)
  await page.goto('/#/reports/episodes')
  await page.locator('section', { hasText: 'Lows' }).first().locator('tbody a').first().click()
  const box = page.getByRole('checkbox', { name: 'Leave out of insights' }).first()
  // The box changes when the mark has been saved, which is just after the click.
  await box.click()
  await expect(box).toBeChecked()
  await page.reload()
  await expect(box).toBeChecked()
  await box.click()
  await expect(box).not.toBeChecked()
})

test('the unit and the targets apply everywhere', async ({ page }) => {
  await startDemo(page)
  await page.goto('/#/settings')
  await page.getByRole('button', { name: 'mg/dL' }).click()
  await page.getByText('Change targets').click()
  await page.getByLabel('Targets', { exact: true }).selectOption('custom')
  await page.getByLabel('Upper limit, mg/dL').fill('140')
  await page.getByLabel('Apply from').fill('2020-01-01')
  await page.getByRole('button', { name: 'Save targets' }).click()
  await expect(page.getByText('Targets saved.')).toBeVisible()
  await page.goto('/#/')
  await expect(page.getByText('70–140 mg/dL').first()).toBeVisible()
})

test('the printed report states its targets and leaves out name and health context by default', async ({ page, browserName }, info) => {
  await startDemo(page)
  await page.goto('/#/context')
  await page.getByRole('button', { name: 'I am ill now' }).click()
  await page.goto('/#/print')
  const report = page.locator('article')
  await expect(report.getByText(/Target range 3\.9–10\.0 mmol\/L/)).toBeVisible()
  await expect(report.getByText('Illness')).toHaveCount(0)
  await page.getByRole('checkbox', { name: /Include health context/ }).check()
  await expect(report.getByText(/Illness/)).toBeVisible()
  await page.getByLabel('Name (optional)').fill('Test Person')
  await expect(report.getByText('Test Person')).toBeVisible()

  await page.emulateMedia({ media: 'print' })
  await expect(page.getByRole('button', { name: 'Print or save as PDF' })).toBeHidden()
  if (browserName === 'chromium') {
    const pdf = await page.pdf({ path: `test-results/screens/${info.project.name}-report.pdf`, preferCSSPageSize: true, printBackground: true })
    // One summary page, then one page with patterns and daily profiles.
    expect(pdf.toString('latin1').match(/\/Type\s*\/Page\b(?!s)/g)).toHaveLength(2)
  }
  await page.emulateMedia({ media: null })
  await page.reload()
  await expect(page.getByLabel('Name (optional)')).toHaveValue('')
})
