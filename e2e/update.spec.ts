import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { extname, join, normalize, sep } from 'node:path'
import { expect, test as base } from '@playwright/test'
import { startDemo } from './helpers'

const BUILD = join(import.meta.dirname, '..', 'dist')
const TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
}

interface Site {
  readonly address: string
  /** From now on, the site has a newer version of the app. */
  readonly publish: () => void
}

/** Serves the build from an address of its own, so that a new version does not disturb other tests. */
const test = base.extend<{ site: Site }>({
  site: async ({}, use) => {
    let version = 1
    const server = createServer((request, response) => {
      const path = new URL(request.url ?? '/', 'http://localhost').pathname
      const file = normalize(join(BUILD, path === '/' ? 'index.html' : path))
      if (!file.startsWith(BUILD + sep)) {
        response.writeHead(404).end()
        return
      }
      readFile(file).then(
        (body) => {
          response.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'text/plain', 'cache-control': 'no-cache' })
          response.end(path === '/sw.js' ? `${body.toString()}\n// version ${version}` : body)
        },
        () => response.writeHead(404).end(),
      )
    })
    await new Promise<void>((resolve) => server.listen(0, 'localhost', resolve))
    await use({
      address: `http://localhost:${(server.address() as AddressInfo).port}`,
      publish: () => { version++ },
    })
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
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
  await comeBack()
  await expect(page.getByText('A new version of the app is ready.')).toHaveCount(0)
  await page.clock.fastForward('02:00:00')
  await comeBack()
  await expect(page.getByText('A new version of the app is ready.')).toBeVisible()
})
