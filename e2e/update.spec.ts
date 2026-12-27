import { join } from 'node:path'
import { expect, test as base } from '@playwright/test'
import { startDemo } from './helpers'
import { serveBuild, type Site } from './site'

const test = base.extend<{ site: Site }>({
  site: async ({}, use) => {
    const site = await serveBuild(join(import.meta.dirname, '..', 'dist'))
    await use(site)
    await site.close()
  },
  baseURL: async ({ site }, use) => use(site.address),
})

test('offers a new version, and keeps the data when it is installed', async ({ page, site }) => {
  const prompt = page.getByText('A new version of the app is ready.')
  await startDemo(page)
  await page.evaluate(async () => { await navigator.serviceWorker.ready })
  await page.reload()
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null)
  await expect(page.getByRole('heading', { name: 'What stands out' })).toBeVisible()
  await expect(prompt).toHaveCount(0)

  site.publish()
  await page.reload()
  await expect(prompt).toBeVisible()
  await page.getByRole('button', { name: 'Later' }).click()
  await expect(prompt).toHaveCount(0)

  await page.reload()
  await expect(prompt).toBeVisible()
  await Promise.all([
    page.waitForEvent('load'),
    page.getByRole('button', { name: 'Update now' }).click(),
  ])
  await expect(page.getByRole('heading', { name: 'What stands out' })).toBeVisible()
  await expect(prompt).toHaveCount(0)
  const isWaiting = await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration()
    return registration?.waiting != null
  })
  expect(isWaiting).toBe(false)
})

test('looks for a new version when the app comes back to the front', async ({ page, site }) => {
  await page.clock.install()
  await startDemo(page)
  await page.evaluate(async () => { await navigator.serviceWorker.ready })
  await page.reload()
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null)
  await expect(page.getByRole('heading', { name: 'What stands out' })).toBeVisible()

  site.publish()
  const comeBack = (): Promise<void> =>
    page.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')) })
  const before = site.versionChecks()
  await comeBack()
  await page.clock.fastForward('02:00:00')
  await comeBack()
  await expect(page.getByText('A new version of the app is ready.')).toBeVisible()
  // The first return came too soon after the start to ask the site again.
  expect(site.versionChecks() - before).toBe(1)
})
