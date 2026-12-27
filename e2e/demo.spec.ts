import { expect, test } from '@playwright/test'
import { expectNoOverflow, goTo, SCREENS, startDemo, watch } from './helpers'

test.use({ serviceWorkers: 'block' })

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
  await page.getByLabel('Targets', { exact: true }).selectOption('custom')
  await page.getByLabel('In range up to').fill('140')
  await page.getByRole('button', { name: 'Save targets' }).click()
  await expect(page.getByText('Targets saved.')).toBeVisible()
  await page.goto('/#/')
  await expect(page.getByText('70–140 mg/dL').first()).toBeVisible()
})

test('the user decides which values count as in range', async ({ page }, info) => {
  await page.setViewportSize({ width: 320, height: 800 })
  await startDemo(page)
  const share = async (): Promise<number> => parseInt(await page.locator('.hero-figure strong').innerText(), 10)
  const before = await share()
  await page.getByRole('link', { name: 'Change range' }).click()
  await page.getByLabel('Targets', { exact: true }).selectOption('custom')
  await expect(page.getByLabel('In range from')).toHaveValue('3.9')

  await page.getByLabel('In range up to').fill('3')
  await page.getByRole('button', { name: 'Save targets' }).click()
  await expect(page.getByText(/End the range somewhere from 5\.5 to 16\.6 mmol\/L/)).toBeVisible()
  await page.getByLabel('In range from').fill('3,5')
  await expect(page.getByText(/Values from 3\.5 to 3\.9 mmol\/L will count as in range/)).toBeVisible()
  await page.getByLabel('In range from').fill('4.5')
  await page.getByLabel('In range up to').fill('7.5')
  await page.getByLabel('Very high above').fill('11')
  await page.getByLabel('In range, more than %').fill('99')
  await expectNoOverflow(page)
  await page.screenshot({ path: `test-results/screens/${info.project.name}-own-targets.png`, fullPage: true })
  await page.getByRole('button', { name: 'Save targets' }).click()
  await expect(page.getByText('Targets saved.')).toBeVisible()
  await expect(page.getByText('Own targets, 4.5–7.5 mmol/L, for all dates')).toBeVisible()

  await page.goto('/#/')
  await expect(page.getByText('4.5–7.5 mmol/L').first()).toBeVisible()
  await expect(page.getByText('In range above 99%: not met')).toBeVisible()
  await expect(page.getByText('above 11.0')).toBeVisible()
  expect(await share()).toBeLessThan(before)
  await expectNoOverflow(page)

  // From a date, earlier days keep their targets.
  await page.goto('/#/settings')
  await expect(page.getByLabel('In range up to')).toHaveValue('7.5')
  // Limits that were not touched survive a change of unit unrounded.
  await page.getByRole('button', { name: 'mg/dL' }).click()
  await expect(page.getByLabel('In range up to')).toHaveValue('135')
  await page.getByRole('button', { name: 'mmol/L' }).click()
  await page.getByLabel('Targets', { exact: true }).selectOption('general')
  await page.getByRole('button', { name: 'From a date' }).click()
  await page.getByRole('button', { name: 'Save targets' }).click()
  await expect(page.getByText(/General adult, 3\.9–10\.0 mmol\/L, from /)).toBeVisible()
  await expect(page.getByText('Own targets, 4.5–7.5 mmol/L, for all dates')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Remove targets for all dates' })).toBeVisible()

  await page.getByRole('button', { name: 'All data' }).click()
  await expect(page.getByText(/This deletes your saved targets that start on a date/)).toBeVisible()
  await page.getByRole('button', { name: 'Save targets' }).click()
  await expect(page.getByText('General adult, 3.9–10.0 mmol/L, for all dates')).toBeVisible()
  await expect(page.getByText(/^Own targets, 4\.5/)).toHaveCount(0)
})

test('the printed report states its targets and leaves out name and health context by default', async ({ page, browserName }, info) => {
  await startDemo(page)
  await page.goto('/#/context')
  await page.getByRole('button', { name: 'I am ill now' }).click()
  await page.goto('/#/')
  await expect(page.getByText(/You have marked that you are ill since/)).toBeVisible()
  await expect(page.getByText(/Get urgent medical help if ketones are raised/)).toBeVisible()
  await page.goto('/#/print')
  const report = page.locator('article')
  await expect(report.getByText(/Target range 3\.9–10\.0 mmol\/L/)).toBeVisible()
  await expect(report.getByText(/newest glucose value is from/)).toBeVisible()
  await expect(report.getByText(/discussed with the care team/)).toBeVisible()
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
