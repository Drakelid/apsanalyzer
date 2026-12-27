import { expect, type BrowserContext, type Page, type Route } from '@playwright/test'
import { createMockNightscout, type MockServer } from '../src/data/testing/mockNightscout'

export const SITE = 'https://nightscout.example.test'
export const TOKEN = 'reader-0123456789abcdef'
const MINUTE = 60_000
const DAY = 86_400_000

export const SCREENS = [
  { path: '', heading: 'Overview' },
  { path: 'reports', heading: 'Reports' },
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

export const goTo = (path: string): string => `/#/${path}`

/** Collects everything that should never happen while a page is used. */
export function watch(page: Page): { readonly errors: string[]; readonly hosts: Set<string>; readonly methods: Set<string> } {
  const seen = { errors: [] as string[], hosts: new Set<string>(), methods: new Set<string>() }
  page.on('pageerror', (e) => seen.errors.push(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') seen.errors.push(m.text())
  })
  page.on('request', (r) => {
    const { protocol, host } = new URL(r.url())
    if (protocol.startsWith('http')) seen.hosts.add(host)
    seen.methods.add(r.method())
  })
  return seen
}

export async function startDemo(page: Page): Promise<void> {
  await page.goto('/')
  await page.getByRole('checkbox', { name: /not for treatment decisions/ }).check()
  await page.getByRole('button', { name: 'Try with demo data' }).click()
  await expect(page.getByRole('heading', { name: 'What stands out' })).toBeVisible()
  await expect(page.getByText(/Syncing \d+%/)).toBeHidden()
}

export async function expectNoOverflow(page: Page): Promise<void> {
  const extra = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  )
  expect(extra, `sideways scroll on ${page.url()}`).toBeLessThanOrEqual(0)
}

/** Twenty days of made-up data in the form Nightscout sends it. Treatments can stop earlier than glucose. */
export function nightscoutData(now: number, isOpen = false, treatmentsEnd = now): MockServer {
  const start = now - 20 * DAY
  const entries = Array.from({ length: (20 * DAY) / (5 * MINUTE) }, (_, i) => {
    const date = start + i * 5 * MINUTE
    const sgv = Math.round(130 + 45 * Math.sin((date / DAY) * Math.PI * 6))
    return { identifier: `e${i}`, type: 'sgv', date, sgv, units: 'mg/dl', utcOffset: 60, srvModified: date, device: 'test', isValid: true }
  })
  const treatments = Array.from({ length: 60 }, (_, i) => {
    const date = start + i * 8 * 60 * MINUTE
    const common = { date, created_at: new Date(date).toISOString(), utcOffset: 60, srvModified: date, isValid: true }
    return [
      { ...common, identifier: `b${i}`, eventType: 'Meal Bolus', insulin: 4, type: 'NORMAL' },
      { ...common, identifier: `c${i}`, eventType: 'Carb Correction', carbs: 40 },
    ]
  }).flat().filter((t) => t.date <= treatmentsEnd)
  return createMockNightscout({ entries, treatments }, { now, token: TOKEN, version: '15.0.9', isOpen })
}

/**
 * Answers requests to the test site. When the site only allows another app, the browser blocks them.
 * The header must be present, because Playwright adds one that allows everything when it is missing.
 */
export async function serveNightscout(
  context: BrowserContext,
  server: MockServer,
  allowsApp: boolean,
  site = SITE,
): Promise<void> {
  await context.route(`${site}/**`, async (route: Route) => {
    const request = route.request()
    const headers = {
      'access-control-allow-origin': allowsApp ? '*' : 'https://another-app.example.test',
      'access-control-allow-headers': 'authorization',
    }
    if (request.method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers })
      return
    }
    // The site can be a folder of another address, which the server itself knows nothing about.
    const response = await server.fetch(`https://mock.example${request.url().slice(site.length)}`, {
      method: request.method(),
      headers: request.headers(),
    })
    await route.fulfill({
      status: response.status,
      contentType: 'application/json',
      headers,
      body: await response.text(),
    })
  })
}
