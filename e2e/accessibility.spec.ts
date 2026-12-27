import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { goTo, SCREENS, startDemo } from './helpers'

test.use({ serviceWorkers: 'block' })

const WCAG_AA = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']

/** One line for each fault, with the elements that have it. */
async function faults(page: Page): Promise<string[]> {
  const { violations } = await new AxeBuilder({ page }).withTags(WCAG_AA).analyze()
  return violations.map((v) => `${v.id}: ${v.help}, at ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' and ')}`)
}

async function check(page: Page, address: string, heading?: string): Promise<void> {
  await page.goto(address)
  await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible()
  await expect(page.getByText('Working out the results\u2026')).toHaveCount(0)
  await page.evaluate(() => document.querySelectorAll('details').forEach((d) => { d.open = true }))
  expect.soft(await faults(page), address).toEqual([])
}

/** The screens are shared between several tests, so that they can run at the same time. */
const PARTS = 4

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`no fault that can be found automatically, ${scheme}`, () => {
    test.use({ colorScheme: scheme, contextOptions: { reducedMotion: 'reduce' } })

    test('start, day and insight', async ({ page }) => {
      await check(page, '/')
      await startDemo(page)
      const insight = await page.locator('a.insight').first().getAttribute('href')
      await check(page, '/#/day')
      await check(page, `/${insight}`)
    })

    for (let part = 0; part < PARTS; part += 1) {
      test(`screens, part ${part + 1}`, async ({ page }) => {
        await startDemo(page)
        for (const { path, heading } of SCREENS.filter((_, i) => i % PARTS === part)) {
          await check(page, goTo(path), heading)
        }
      })
    }
  })
}
