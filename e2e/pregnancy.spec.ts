import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { expectNoOverflow, startDemo, watch } from './helpers'
import { serveBuild } from './site'

test.use({ serviceWorkers: 'block' })

test('the ordinary build never offers pregnancy mode', async ({ page }) => {
  await startDemo(page)
  await page.goto('/#/context')
  await expect(page.getByRole('heading', { name: 'Slow food absorption' })).toBeVisible()
  await expect(page.getByText(/pregnan/i)).toHaveCount(0)
  await page.goto('/#/print')
  await expect(page.locator('article').getByRole('heading', { name: 'Patterns to discuss' })).toBeVisible()
  await expect(page.getByText(/pregnan/i)).toHaveCount(0)
})

test.describe('the pregnancy build', () => {
  const testWithSite = test.extend({
    baseURL: async ({}, use) => {
      const site = await serveBuild(join(import.meta.dirname, '..', 'dist-pregnancy'))
      await use(site.address)
      await site.close()
    },
  })

  testWithSite('turns pregnancy mode on, changes the targets, and ends it after birth', async ({ page }, info) => {
    const seen = watch(page)
    await startDemo(page)
    await page.goto('/#/context')
    const turnOn = page.locator('section', { hasText: 'Type of diabetes' }).getByRole('button', { name: 'Turn on' })
    await expect(turnOn).toBeDisabled()
    await page.getByRole('checkbox', { name: /My pregnancy care team knows/ }).check()
    const start = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10)
    await page.getByLabel('Use pregnancy targets from').fill(start)
    await turnOn.click()
    await expect(page.getByText('This app does not monitor you.')).toBeVisible()
    await expectNoOverflow(page)
    expect(seen.errors).toEqual([])
    await page.screenshot({ path: `test-results/screens/${info.project.name}-pregnancy-context.png`, fullPage: true })
    // Playwright adds a style of its own to take the picture, which the security policy refuses.
    seen.errors.length = 0

    await page.goto('/#/')
    await expect(page.getByText('3.5–7.8 mmol/L').first()).toBeVisible()
    await expect(page.getByRole('heading', { name: 'What stands out' })).toBeVisible()
    expect(seen.errors).toEqual([])
    await page.screenshot({ path: `test-results/screens/${info.project.name}-pregnancy-overview.png`, fullPage: true })
    seen.errors.length = 0

    await page.goto('/#/print')
    const report = page.locator('article')
    await expect(report.getByText(/Target range 3\.5–7\.8 mmol\/L/)).toBeVisible()
    // Left out until the user chooses to include it.
    await expect(report.getByText(/pregnan/i)).toHaveCount(0)
    await page.getByRole('checkbox', { name: /Include health context/ }).check()
    await expect(report.getByText(/pregnan/i).first()).toBeVisible()

    await page.goto('/#/context')
    await page.getByRole('button', { name: 'The baby is born' }).click()
    await page.getByRole('button', { name: 'End pregnancy mode' }).click()
    await page.goto('/#/')
    await expect(page.getByRole('heading', { name: 'Insulin after birth' })).toBeVisible()
    await page.getByRole('button', { name: 'I have read this' }).click()
    await expect(page.getByRole('heading', { name: 'Insulin after birth' })).toHaveCount(0)
    expect(seen.errors).toEqual([])
  })
})
