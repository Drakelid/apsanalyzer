import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { DAY, HOUR, MINUTE } from '../../analysis/types'
import { createBackup, restoreBackup } from '../backup'
import { addConnection, editConnection, type ConnectionDraft } from '../connections'
import { AppDatabase, type Connection } from '../db'
import { readToken } from '../secrets'
import { syncConnection, type SyncOutcome } from '../sync'
import { createMockNightscout, type MockServer } from '../testing/mockNightscout'
import { countStored, storedRecords } from '../testing/stored'
import { createNightscoutClient } from './client'
import { createNightscoutConnector } from './connector'
import { isRelayed, readAddress } from './relay'

const NOW = Date.UTC(2026, 2, 31, 12)
const DRAFT: ConnectionDraft = {
  connectorId: 'nightscout', name: 'Shared', url: 'https://someone-guest.t1pal.com/', token: '',
  savesToken: true, importDays: 60, isDraft: false,
}

let db: AppDatabase
let count = 0
beforeEach(() => {
  db = new AppDatabase(`open-${count++}`)
})
afterEach(() => db.delete())

const clientFor = (server: MockServer, url = 'https://ns.example') =>
  createNightscoutClient({ url, token: '', fetch: server.fetch, now: () => NOW, wait: async () => {} })

const connectorFor = (server: MockServer) =>
  createNightscoutConnector((o) => createNightscoutClient({ ...o, fetch: server.fetch, now: () => NOW, wait: async () => {} }))

async function sync(server: MockServer, connection: Connection, now = NOW): Promise<SyncOutcome> {
  const current = (await db.connections.get(connection.id)) ?? connection
  return syncConnection(db, connectorFor(server), current, { now })
}

const glucose = (time: number) => ({ _id: `g${time}`, type: 'sgv', sgv: 120, date: time, utcOffset: 60 })
const treatment = (id: string, time: number, rest: Record<string, unknown>) =>
  ({ _id: id, date: time, created_at: new Date(time).toISOString(), ...rest })

function openServer(): MockServer {
  return createMockNightscout(
    {
      entries: Array.from({ length: 200 }, (_, i) => glucose(NOW - i * 6 * HOUR)),
      treatments: [
        treatment('b1', NOW - DAY, { eventType: 'Correction Bolus', type: 'SMB', insulin: 0.2 }),
        treatment('c1', NOW - 9 * DAY, { eventType: 'Carbs', carbs: 30 }),
      ],
      devicestatus: [treatment('d1', NOW - DAY, { openaps: { iob: { iob: 1 } } })],
    },
    { now: NOW, isOpen: true },
  )
}

describe('a site that is open without a token', () => {
  test('is imported with the older API, by reading only, and never asks for a token', async () => {
    const server = openServer()
    const connection = await addConnection(db, DRAFT, NOW)
    expect(await sync(server, connection)).toEqual({ kind: 'done' })
    expect(await countStored(db.glucose)).toBe(200)
    expect(await countStored(db.treatments)).toBe(2)
    expect(await countStored(db.status)).toBe(1)
    expect(new Set(server.requests.map((r) => r.method))).toEqual(new Set(['GET']))
    expect(server.logins).toBe(0)
    expect(await db.secrets.count()).toBe(0)
  })

  test('gets new and corrected records at the next sync', async () => {
    const server = openServer()
    const connection = await addConnection(db, DRAFT, NOW)
    await sync(server, connection)
    const later = NOW + HOUR
    server.data = {
      ...server.data,
      entries: [...server.data.entries, glucose(later - MINUTE)],
      treatments: [treatment('b1', NOW - DAY, { eventType: 'Correction Bolus', insulin: 0.7 })],
    }
    expect(await sync(server, connection, later)).toEqual({ kind: 'done' })
    expect(await countStored(db.glucose)).toBe(201)
    const boluses = (await storedRecords(db.treatments)).filter((r) => r.kind === 'bolus')
    expect(boluses.map((b) => b.value)).toMatchObject([{ units: 0.7 }])
  })

  test('passes the test, and fails it with a reason when a token is needed', async () => {
    const settings = { url: 'https://ns.example', token: '' }
    const passed = await connectorFor(openServer()).test(settings, NOW)
    expect(passed.passed).toBe(true)
    expect(passed.checks.map((c) => c.id)).not.toContain('token')
    const closed = await connectorFor(createMockNightscout({}, { now: NOW })).test(settings, NOW)
    expect(closed.passed).toBe(false)
    expect(closed.checks.at(-1)).toEqual({ id: 'token', result: 'failed', detail: 'unauthorized' })
  })

  test('is read in halves when a range holds more than one answer can', async () => {
    const start = NOW - 7 * DAY
    const entries = Array.from({ length: 6000 }, (_, i) => glucose(start + i * MINUTE))
    const server = createMockNightscout({ entries }, { now: NOW, isOpen: true })
    const found = await clientFor(server).search('entries', start, NOW)
    expect(new Set(found.map((d) => (d as { _id: string })._id)).size).toBe(6000)
    expect(found).toHaveLength(6000)
  })

  test('never leaves out documents silently', async () => {
    const entries = Array.from({ length: 5000 }, (_, i) => ({ ...glucose(NOW - 1), _id: `same${i}` }))
    const server = createMockNightscout({ entries }, { now: NOW, isOpen: true })
    await expect(clientFor(server).search('entries', NOW - DAY, NOW)).rejects.toMatchObject({ kind: 'limit' })
  })
})

describe('the token of a connection', () => {
  test('is used once it is entered, and not for another site', async () => {
    const connection = await addConnection(db, DRAFT, NOW)
    await editConnection(db, connection, { ...DRAFT, token: 'reader-1' }, 'keep')
    const closed = (await db.connections.get(connection.id))!
    expect(closed.usesToken).toBe(true)
    await editConnection(db, closed, { ...DRAFT, url: 'https://other.example' }, 'keep')
    expect((await db.connections.get(connection.id))!.usesToken).toBe(false)
    expect(await readToken(db, connection.id)).toBeNull()
  })

  test('can be removed when the site opens without one', async () => {
    const wrong = await addConnection(db, { ...DRAFT, token: 'wrong-token' }, NOW)
    const server = openServer()
    expect(await sync(server, wrong)).toMatchObject({ kind: 'failed' })
    await editConnection(db, wrong, DRAFT, 'keep')
    expect(await readToken(db, wrong.id)).toBe('wrong-token')
    await editConnection(db, wrong, { ...DRAFT, removesToken: true }, 'keep')
    expect(await readToken(db, wrong.id)).toBeNull()
    expect((await db.connections.get(wrong.id))!.usesToken).toBe(false)
    expect(await sync(server, wrong)).toEqual({ kind: 'done' })
  })

  test('is never sent to the old site by a sync that waited while the address changed', async () => {
    const server = createMockNightscout({}, { now: NOW })
    const old = await addConnection(db, { ...DRAFT, token: 'reader-old' }, NOW)
    await editConnection(db, old, { ...DRAFT, url: 'https://other.example', token: 'reader-new' }, 'keep')
    expect(await syncConnection(db, connectorFor(server), old, { now: NOW })).toEqual({ kind: 'done' })
    expect(server.requests).toEqual([])
  })

  test('is not missing after a backup when there never was one', async () => {
    await addConnection(db, DRAFT, NOW)
    const text = await createBackup(db, { password: 'a long password', includeTokens: false, now: NOW })
    const target = new AppDatabase(`open-target-${count}`)
    expect(await restoreBackup(target, text, 'a long password')).toEqual({ kind: 'restored', missingTokens: 0 })
    expect(await target.connections.toArray()).toMatchObject([{ usesToken: false }])
    await target.delete()
  })
})

describe('the relay', () => {
  const APP = 'https://aps.example.com/#/connections/new'

  test('is used for T1Pal only', () => {
    expect(readAddress('https://a-guest.t1pal.com', APP)).toBe('https://aps.example.com/relay/a-guest.t1pal.com')
    expect(readAddress('https://a-guest.t1pal.com', null)).toBe('https://a-guest.t1pal.com')
    for (const url of ['https://ns.example', 'https://t1pal.com.evil.example', 'https://evil-t1pal.com']) {
      expect(readAddress(url, APP)).toBe(url)
    }
  })

  test('is not used for text that is not an address yet', () => {
    expect(isRelayed('')).toBe(false)
    expect(isRelayed('a.t1pal.com')).toBe(false)
  })
})
