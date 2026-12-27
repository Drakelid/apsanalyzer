import { expect, test } from '@playwright/test'
import { startDemo } from './helpers'

test('opens and analyses without a network', async ({ page, context, browserName }) => {
  // Playwright's WebKit cannot load a page from a service worker while offline.
  test.skip(browserName === 'webkit', 'Must be checked on an actual iPhone')
  await startDemo(page)
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready
  })
  await page.reload()
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null)
  await context.setOffline(true)
  await page.reload()
  await expect(page.getByRole('heading', { name: 'What stands out' })).toBeVisible()
  await page.goto('/#/reports/agp')
  await expect(page.getByRole('img', { name: /Typical day/ })).toBeVisible()
})
