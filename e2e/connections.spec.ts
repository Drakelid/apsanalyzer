import { readFile } from 'node:fs/promises'
import { expect, test, type Page } from '@playwright/test'
import { createMockNightscout } from '../src/data/testing/mockNightscout'
import { expectNoOverflow, nightscoutData, serveNightscout, SITE, startDemo, TOKEN, watch } from './helpers'

test.use({ serviceWorkers: 'block' })

async function openForm(page: Page): Promise<void> {
  await page.goto('/')
  await page.getByRole('checkbox', { name: /not for treatment decisions/ }).check()
  await page.getByRole('button', { name: 'Connect Nightscout' }).click()
  await expect(page.getByRole('heading', { name: 'Connect Nightscout' })).toBeVisible()
}

async function fillForm(page: Page, token = TOKEN): Promise<void> {
  await page.getByLabel('Address of your Nightscout site').fill(SITE)
  await page.getByLabel('Access token').fill(token)
  await page.getByRole('button', { name: 'Test the connection' }).click()
}

test('connects to Nightscout, imports the history and never writes', async ({ page, context }) => {
  const server = nightscoutData(Date.now())
  // There is no loop data, so the test passes with a note.
  await serveNightscout(context, server, true)
  const seen = watch(page)
  await openForm(page)
  await fillForm(page)
  await expect(page.getByText('The connection works, with notes')).toBeVisible()
  await page.getByRole('button', { name: 'Save and sync' }).click()
  await expect(page.getByText(/Synced \d+ min ago/)).toBeVisible()

  await page.getByRole('link', { name: /Nightscout.*records/ }).click()
  await page.getByLabel('Name of this connection').fill('My site')
  await page.getByRole('button', { name: 'Save name' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'My site' })).toBeVisible()
  await page.getByRole('button', { name: 'Pause' }).click()
  await expect(page.getByText(/Paused, last synced/)).toBeVisible()

  await page.goto('/#/')
  await expect(page.getByText('in range', { exact: false }).first()).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Key figures' })).toBeVisible()

  expect(seen.errors).toEqual([])
  expect([...seen.hosts].sort()).toEqual(['localhost:4173', new URL(SITE).host])
  expect(server.requests.filter((r) => r.method !== 'GET')).toEqual([])
  expect([...seen.methods].filter((m) => m !== 'GET' && m !== 'OPTIONS')).toEqual([])
})

test('says when insulin and carbs stopped arriving, and does not guess them', async ({ page, context }) => {
  await serveNightscout(context, nightscoutData(Date.now(), false, Date.now() - 5 * 86_400_000), true)
  await openForm(page)
  await fillForm(page)
  await page.getByRole('button', { name: 'Save and sync' }).click()
  await expect(page.getByText(/Synced \d+ min ago/)).toBeVisible()
  await expect(page.getByText(/but newest treatment 5 days ago/)).toBeVisible()

  const notice = page.getByText(/The last insulin record is from .+, although glucose continues\./)
  for (const path of ['', 'reports/insulin', 'reports/meals', 'day', 'print']) {
    await page.goto(`/#/${path}`)
    await expect(notice).toBeVisible()
    await expectNoOverflow(page)
  }
  await page.goto('/#/day')
  await expect(page.getByText('Glucose was between')).toBeVisible()
  await expect(page.getByText(/basal was delivered/)).toHaveCount(0)
  await expect(page.getByText('Nothing was recorded.')).toBeVisible()
  await expect(page.getByText(/basal is not known/)).toBeVisible()
  await expect(page.getByText('Bolus (U)')).toHaveCount(0)
})

for (const [name, token] of [['a shared link', ''], ['a token', TOKEN]] as const) {
  test(`reads T1Pal with ${name}, through the app’s own server`, async ({ page, context }) => {
    const server = nightscoutData(Date.now(), true)
    await serveNightscout(context, server, true, 'http://localhost:4173/relay/someone-guest.t1pal.com')
    const seen = watch(page)
    await openForm(page)
    await page.getByLabel('Address of your Nightscout site').fill('https://someone-guest.t1pal.com/')
    await page.getByLabel('Access token').fill(token)
    await expect(page.getByText(/passes through the server\s+that hosts this app/)).toBeVisible()
    await page.getByRole('button', { name: 'Test the connection' }).click()
    await expect(page.getByText('The connection works, with notes')).toBeVisible()
    await page.getByRole('button', { name: 'Save and sync' }).click()
    await expect(page.getByText(/Synced \d+ min ago/)).toBeVisible()
    await expect(page.getByRole('link', { name: /Nightscout.*records/ })).toBeVisible()
    await page.goto('/#/')
    await expect(page.getByRole('heading', { name: 'Key figures' })).toBeVisible()
    expect(seen.errors).toEqual([])
    expect([...seen.hosts]).toEqual(['localhost:4173'])
    expect([...seen.methods]).toEqual(['GET'])
  })
}

test('lets go of a token that a shared link does not need', async ({ page, context }, info) => {
  await serveNightscout(context, nightscoutData(Date.now(), true), true)
  await openForm(page)
  await fillForm(page, 'wrong-token')
  await expect(page.getByText(/must be used without one/)).toBeVisible()
  await page.getByRole('button', { name: 'Save without syncing' }).click()
  await page.getByRole('link', { name: /Nightscout Not tested yet/ }).click()

  // Leaving the field empty keeps the saved token, which is still wrong.
  await page.getByRole('button', { name: 'Test the connection' }).click()
  await expect(page.getByText('The connection does not work yet')).toBeVisible()
  await page.getByRole('checkbox', { name: /Remove the saved token/ }).check()
  await expect(page.getByLabel('Access token')).toBeDisabled()
  await page.getByRole('button', { name: 'Test the connection' }).click()
  await expect(page.getByText('The connection works, with notes')).toBeVisible()
  await page.screenshot({ path: `test-results/screens/${info.project.name}-removed-token.png`, fullPage: true })
  await page.getByRole('button', { name: 'Save and sync' }).click()
  await expect(page.getByText(/Synced \d+ min ago/)).toBeVisible()
})

test('keeps a token that turns out to be needed', async ({ page, context }) => {
  await serveNightscout(context, nightscoutData(Date.now()), true)
  await openForm(page)
  await fillForm(page)
  await page.getByRole('button', { name: 'Save and sync' }).click()
  await expect(page.getByText(/Synced \d+ min ago/)).toBeVisible()
  await page.getByRole('link', { name: /Nightscout.*records/ }).click()
  await page.getByRole('checkbox', { name: /Remove the saved token/ }).check()
  await page.getByRole('button', { name: 'Test the connection' }).click()
  await expect(page.getByText(/The saved token is only removed when the test passes/)).toBeVisible()
  await expect(page.getByRole('button', { name: /^Save (and|without)/ })).toHaveCount(0)
  await page.getByRole('checkbox', { name: /Remove the saved token/ }).uncheck()
  await page.getByRole('button', { name: 'Test the connection' }).click()
  await expect(page.getByText('The connection works, with notes')).toBeVisible()
})

test('does not store the token in readable form', async ({ page, context }) => {
  await serveNightscout(context, nightscoutData(Date.now()), true)
  await openForm(page)
  await fillForm(page)
  await page.getByRole('button', { name: 'Save and sync' }).click()
  await expect(page.getByText(/Synced/)).toBeVisible()
  const stored = await page.evaluate(async () => {
    const open = indexedDB.open('aps-analyzer')
    const db = await new Promise<IDBDatabase>((resolve) => { open.onsuccess = () => resolve(open.result) })
    const read = (store: string): Promise<unknown[]> =>
      new Promise((resolve) => {
        const request = db.transaction(store).objectStore(store).getAll()
        request.onsuccess = () => resolve(request.result)
      })
    const names = [...db.objectStoreNames].filter((n) => !['glucose', 'treatments', 'status'].includes(n))
    const all = await Promise.all(names.map(read))
    const secrets = (await read('secrets')) as { data: ArrayBuffer }[]
    return JSON.stringify(all) + JSON.stringify(localStorage) + secrets.map((s) => new TextDecoder().decode(s.data)).join()
  })
  expect(stored).not.toContain(TOKEN)
})

test('explains what to do when the site does not allow the app', async ({ page, context }) => {
  await serveNightscout(context, nightscoutData(Date.now()), false)
  await openForm(page)
  await fillForm(page)
  await expect(page.getByText('The connection does not work yet')).toBeVisible()
  await expect(page.getByText('CORS_ALLOW_ORIGIN')).toBeVisible()
  await expect(page.getByText('http://localhost:4173')).toBeVisible()
  await page.getByRole('button', { name: 'Save without syncing' }).click()
  await expect(page.getByText('Not tested yet, so nothing is synced')).toBeVisible()
})

test('reports a wrong token, and refuses an address without https', async ({ page, context }) => {
  await serveNightscout(context, nightscoutData(Date.now()), true)
  await openForm(page)
  await fillForm(page, 'wrong-token')
  await expect(page.getByText(/The access token was not accepted/)).toBeVisible()
  await page.getByLabel('Address of your Nightscout site').fill('http://nightscout.example.test')
  await page.getByRole('button', { name: 'Test the connection' }).click()
  await expect(page.getByText('It must start with https://.', { exact: false }).first()).toBeVisible()
})

test('imports a file after the columns are confirmed', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('checkbox', { name: /not for treatment decisions/ }).check()
  await page.getByRole('button', { name: 'Import a file' }).click()
  // The first screen has a field for a backup file, which must not be taken for this one.
  await expect(page.getByRole('heading', { level: 1, name: 'Import a file' })).toBeVisible()
  const start = Date.now() - 6 * 86_400_000
  const rows = Array.from({ length: 1600 }, (_, i) => {
    const time = new Date(start + i * 5 * 60_000)
    return `${time.toISOString().slice(0, 16).replace('T', ' ')},${(7 + 2 * Math.sin(i / 40)).toFixed(1)}`
  })
  await page.getByLabel('File', { exact: true }).setInputFiles({
    name: 'export.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(['Timestamp,Glucose (mmol/L)', ...rows].join('\n')),
  })
  await expect(page.getByText(/1600 glucose values/)).toBeVisible()
  await page.getByRole('button', { name: 'Import', exact: true }).click()
  await expect(page.getByText('1600 records imported.')).toBeVisible()
  await page.getByRole('link', { name: 'Go to the overview' }).click()
  await expect(page.getByRole('heading', { name: 'Key figures' })).toBeVisible()

  // The same file with other values, as after a mistake in the first import.
  await page.goto('/#/connections/file')
  await page.getByLabel('File', { exact: true }).setInputFiles({
    name: 'corrected.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(['Timestamp,Glucose (mmol/L)', ...rows.slice(0, 500)].join('\n')),
  })
  await expect(page.getByText(/500 glucose values/)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Add to earlier files' })).toBeVisible()
  await page.getByRole('button', { name: 'Replace earlier files' }).click()
  await expect(page.getByText('500 records imported.')).toBeVisible()
  await page.goto('/#/connections')
  await expect(page.getByRole('link', { name: /500 records/ })).toBeVisible()
})

test('a backup brings back settings after the browser has deleted everything', async ({ page }) => {
  await startDemo(page)
  await page.goto('/#/settings')
  await page.getByRole('button', { name: 'mg/dL' }).click()
  await page.getByLabel('Password for the backup').fill('a long password')
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Save backup file' }).click(),
  ])
  const text = await readFile(await download.path(), 'utf8')
  expect(text).not.toContain('Demo data')

  await page.goto('about:blank')
  await page.goto('/icon.svg')
  await page.evaluate(
    () => new Promise((resolve, reject) => {
      const request = indexedDB.deleteDatabase('aps-analyzer')
      request.onsuccess = resolve
      request.onerror = reject
    }),
  )
  await page.goto('/')
  await expect(page.getByText('The browser has deleted this app’s data.')).toBeVisible()
  await page.getByLabel('Backup file').setInputFiles({ name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(text) })
  await page.getByLabel('Password of the backup').fill('not the password')
  await page.getByRole('button', { name: 'Restore', exact: true }).click()
  await expect(page.getByText(/The password is wrong/)).toBeVisible()
  await page.getByLabel('Password of the backup').fill('a long password')
  await page.getByRole('button', { name: 'Restore', exact: true }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Overview' })).toBeVisible()
  await page.goto('/#/connections')
  await expect(page.getByRole('link', { name: /Demo data/ })).toBeVisible()
  await page.goto('/#/settings')
  await expect(page.getByRole('button', { name: 'mg/dL' })).toHaveAttribute('aria-pressed', 'true')
})

test('demo data is named as such, and goes away when real data arrives', async ({ page, context }) => {
  await serveNightscout(context, nightscoutData(Date.now()), true)
  await startDemo(page)
  await expect(page.getByText('Made-up demo data')).toBeVisible()
  await page.goto('/#/connections/new')
  await fillForm(page)
  await page.getByRole('button', { name: 'Save and sync' }).click()
  await expect(page.getByText(/Synced \d+ min ago/)).toBeVisible()
  await expect(page.getByRole('link', { name: /Nightscout.*records/ })).toBeVisible()
  await expect(page.getByRole('link', { name: /Demo data/ })).toHaveCount(0)
  await expect(page.getByText('Made-up demo data')).toHaveCount(0)
})

test('deleting everything leaves nothing behind', async ({ page }) => {
  await startDemo(page)
  await page.goto('/#/settings')
  await page.getByRole('button', { name: 'Delete everything' }).click()
  await page.getByRole('button', { name: 'Delete everything' }).click()
  await expect(page.getByRole('button', { name: 'Try with demo data' })).toBeVisible()
  await expect(page.getByText('The browser has deleted this app’s data.')).toHaveCount(0)
  expect(await page.evaluate(() => localStorage.length)).toBe(0)
})

test('asks whether a site has moved before two histories are mixed', async ({ page, context }, info) => {
  const other = 'https://other.example.test'
  await serveNightscout(context, nightscoutData(Date.now()), true)
  await serveNightscout(context, createMockNightscout({}, { now: Date.now(), token: TOKEN }), true, other)
  await openForm(page)
  await fillForm(page)
  await page.getByRole('button', { name: 'Save and sync' }).click()
  await expect(page.getByText(/Synced \d+ min ago/)).toBeVisible()

  await page.getByRole('link', { name: /Nightscout.*records/ }).click()
  // An address that cannot be tested must not take over the data of another.
  await page.getByLabel('Address of your Nightscout site').fill(other)
  await page.getByLabel('Access token').fill('wrong-token')
  await page.getByRole('button', { name: 'Test the connection' }).click()
  await expect(page.getByText(/Nothing has been changed\./)).toBeVisible()
  await expect(page.getByRole('button', { name: /^Save (and|without)/ })).toHaveCount(0)

  await page.getByLabel('Access token').fill(TOKEN)
  await page.getByRole('button', { name: 'Test the connection' }).click()
  await expect(page.getByText('Is this the same site?')).toBeVisible()
  await page.screenshot({ path: `test-results/screens/${info.project.name}-moved-site.png`, fullPage: true })
  await expect(page.getByRole('button', { name: 'Save and sync' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Another site, delete the old data' }).click()
  await expect(page.getByText(/Synced \d+ min ago/)).toBeVisible()
  await expect(page.getByText('no glucose data')).toBeVisible()
  await expect(page.getByRole('link', { name: /Nightscout.*records/ })).toHaveCount(0)
})
