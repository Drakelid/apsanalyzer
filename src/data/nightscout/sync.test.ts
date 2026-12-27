import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { DAY, HOUR, MINUTE } from '../../analysis/types'
import { addConnection, editConnection, type ConnectionDraft } from '../connections'
import type { Connector } from '../connectors/types'
import { AppDatabase, type Connection } from '../db'
import { deleteToken, readToken } from '../secrets'
import { summarizeConnection } from '../store'
import { removeConnection, syncConnection, type SyncOutcome } from '../sync'
import { createMockNightscout, type MockServer } from '../testing/mockNightscout'
import { createNightscoutClient, normalizeUrl } from './client'
import { createNightscoutConnector } from './connector'
import { countStored, storedRecords } from '../testing/stored'

const NOW = Date.UTC(2026, 2, 31, 12)
const TOKEN = 'reader-0123456789abcdef'
const DRAFT: ConnectionDraft = {
  connectorId: 'nightscout',
  name: 'Home',
  url: 'https://ns.example/',
  token: TOKEN,
  savesToken: true,
  importDays: 90,
  isDraft: false,
}

function connectorFor(server: MockServer): Connector {
  return createNightscoutConnector((options) =>
    createNightscoutClient({ ...options, fetch: server.fetch, now: () => NOW, wait: async () => {} }),
  )
}

function entry(id: string, time: number, sgv = 120): Record<string, unknown> {
  return { identifier: id, type: 'sgv', sgv, date: time, utcOffset: 60, srvModified: time }
}

let db: AppDatabase
let count = 0

beforeEach(() => {
  db = new AppDatabase(`sync-${count++}`)
})
afterEach(() => db.delete())

async function sync(server: MockServer, connection: Connection, now = NOW): Promise<SyncOutcome> {
  const current = (await db.connections.get(connection.id)) ?? connection
  return syncConnection(db, connectorFor(server), current, { now })
}

describe('first import', () => {
  test('imports all collections and only sends GET requests', async () => {
    const server = createMockNightscout(
      {
        entries: Array.from({ length: 200 }, (_, i) => entry(`e${i}`, NOW - i * 6 * HOUR)),
        treatments: [
          { identifier: 't1', date: NOW - DAY, eventType: 'Correction Bolus', type: 'SMB', insulin: 0.2 },
          { _id: 'v1', created_at: new Date(NOW - 2 * DAY).toISOString(), eventType: 'Carbs', carbs: 30 },
        ],
        devicestatus: [
          { identifier: 'd1', date: NOW - DAY, openaps: { iob: { iob: 1 } } },
          { identifier: 'd2', date: NOW - 40 * DAY, openaps: { iob: { iob: 1 } } },
        ],
      },
      { now: NOW },
    )
    const connection = await addConnection(db, DRAFT, NOW)
    expect(await sync(server, connection)).toEqual({ kind: 'done' })
    expect(await countStored(db.glucose)).toBe(200)
    expect(await countStored(db.treatments)).toBe(2)
    // Loop status is limited to the last 30 days.
    expect(await countStored(db.status)).toBe(1)
    expect(new Set(server.requests.map((r) => r.method))).toEqual(new Set(['GET']))
    expect(await db.connections.get(connection.id)).toMatchObject({ lastSuccess: NOW, lastFailure: null })
    expect(await summarizeConnection(db, connection.id)).toMatchObject({ records: 203, newest: NOW })
  })

  test('continues after an interruption without losing or repeating records', async () => {
    const entries = Array.from({ length: 80 }, (_, i) => entry(`e${i}`, NOW - i * DAY))
    const server = createMockNightscout({ entries }, { now: NOW })
    const connection = await addConnection(db, DRAFT, NOW)
    const progress: number[] = []
    const connector = connectorFor(server)
    const first = await syncConnection(db, connector, connection, {
      now: NOW,
      onProgress: (share) => {
        progress.push(share)
        // Every request fails from here on, as when the phone goes offline.
        if (progress.length === 6) server.failures = Array.from({ length: 50 }, () => 'offline' as const)
      },
    })
    expect(first).toEqual({ kind: 'failed', reason: 'unreachable' })
    const partial = await countStored(db.glucose)
    expect(partial).toBeGreaterThan(0)
    expect(partial).toBeLessThan(80)
    server.failures = []
    const before = server.requests.length
    expect(await sync(server, connection)).toEqual({ kind: 'done' })
    expect(await countStored(db.glucose)).toBe(80)
    expect(server.requests.length - before).toBeLessThan(60)
    expect(progress).toEqual([...progress].sort((a, b) => a - b))
  })

  test('uses smaller pages when the server has a lower limit', async () => {
    const entries = Array.from({ length: 300 }, (_, i) => entry(`e${i}`, NOW - i * 5 * MINUTE))
    const server = createMockNightscout({ entries }, { now: NOW, maxLimit: 100 })
    const connection = await addConnection(db, DRAFT, NOW)
    expect(await sync(server, connection)).toEqual({ kind: 'done' })
    expect(await countStored(db.glucose)).toBe(300)
  })

  test('counts malformed documents without stopping', async () => {
    const entries = [entry('ok', NOW - HOUR), { ...entry('bad', NOW - HOUR), sgv: 'none' }]
    const server = createMockNightscout({ entries }, { now: NOW })
    const connection = await addConnection(db, DRAFT, NOW)
    await sync(server, connection)
    expect(await countStored(db.glucose)).toBe(1)
    expect((await db.connections.get(connection.id))?.skipped).toBe(1)
  })

  test('finds a profile switch from before the imported period', async () => {
    const profileJson = JSON.stringify({ basal: [{ time: '00:00', value: 1 }], sens: [], carbratio: [] })
    const old = { identifier: 'p', date: NOW - 300 * DAY, eventType: 'Profile Switch', profileJson }
    const server = createMockNightscout({ treatments: [old] }, { now: NOW })
    await sync(server, await addConnection(db, DRAFT, NOW))
    expect(await db.profiles.count()).toBe(1)
  })
})

describe('later syncs', () => {
  test('applies changes and deletions', async () => {
    const carbs = { identifier: 'c', date: NOW - 10 * DAY, eventType: 'Carbs', carbs: 30, srvModified: 1 }
    const server = createMockNightscout(
      { entries: [entry('a', NOW - HOUR), entry('b', NOW - 20 * DAY)], treatments: [carbs] },
      { now: NOW },
    )
    const connection = await addConnection(db, DRAFT, NOW)
    await sync(server, connection)
    server.data = {
      ...server.data,
      entries: [
        entry('a', NOW - HOUR),
        { ...entry('b', NOW - 20 * DAY), isValid: false, srvModified: NOW + 1 },
        { ...entry('n', NOW + HOUR), srvModified: NOW + 2 },
      ],
      treatments: [{ ...carbs, carbs: 45, srvModified: NOW + 3 }],
    }
    expect(await sync(server, connection, NOW + 2 * HOUR)).toEqual({ kind: 'done' })
    expect((await storedRecords(db.glucose)).map((r) => r.key.split('|')[1]).sort()).toEqual(['a', 'n'])
    expect((await storedRecords(db.treatments))[0]?.value).toMatchObject({ grams: 45 })
  })

  test('finds recent documents from the older API, which have no change time', async () => {
    const server = createMockNightscout({}, { now: NOW })
    const connection = await addConnection(db, DRAFT, NOW)
    await sync(server, connection)
    const created_at = new Date(NOW - HOUR).toISOString()
    server.data = { ...server.data, treatments: [{ _id: 'v1', created_at, carbs: 20 }] }
    await sync(server, connection, NOW + HOUR)
    expect(await countStored(db.treatments)).toBe(1)
  })

  test('finds new loop status from the older API as well', async () => {
    const server = createMockNightscout({}, { now: NOW })
    const connection = await addConnection(db, DRAFT, NOW)
    await sync(server, connection)
    const status = { _id: 's1', created_at: new Date(NOW).toISOString(), date: NOW, openaps: { iob: { iob: 1 } } }
    server.data = { ...server.data, devicestatus: [status] }
    await sync(server, connection, NOW + HOUR)
    expect(await countStored(db.status)).toBe(1)
  })

  test('reads the profile store again on another day', async () => {
    const server = createMockNightscout({}, { now: NOW })
    const connection = await addConnection(db, DRAFT, NOW)
    await sync(server, connection)
    const store = { A: { basal: [{ time: '00:00', value: 1 }], sens: [], carbratio: [] } }
    server.data = {
      ...server.data,
      profile: [{ _id: 'p1', startDate: new Date(NOW).toISOString(), defaultProfile: 'A', store }],
    }
    await sync(server, connection, NOW + HOUR)
    expect(await db.profiles.count()).toBe(0)
    await sync(server, connection, NOW + DAY)
    expect(await db.profiles.count()).toBe(1)
  })

  test('leaves nothing behind when part of a document is removed', async () => {
    const both = { identifier: 'm', date: NOW - DAY, eventType: 'Meal Bolus', insulin: 4, carbs: 40, srvModified: 1 }
    const server = createMockNightscout({ treatments: [both] }, { now: NOW })
    const connection = await addConnection(db, DRAFT, NOW)
    await sync(server, connection)
    expect(await countStored(db.treatments)).toBe(2)
    server.data = { ...server.data, treatments: [{ ...both, insulin: null, srvModified: NOW + 1 }] }
    await sync(server, connection, NOW + HOUR)
    expect((await storedRecords(db.treatments)).map((r) => r.kind)).toEqual(['carbs'])
  })

  test('removes a dose that was edited to nothing', async () => {
    const dose = { identifier: 'm', date: NOW - DAY, eventType: 'Meal Bolus', insulin: 4, carbs: 40, srvModified: 1 }
    const server = createMockNightscout({ treatments: [dose] }, { now: NOW })
    const connection = await addConnection(db, DRAFT, NOW)
    await sync(server, connection)
    server.data = { ...server.data, treatments: [{ ...dose, insulin: 0, carbs: null, srvModified: NOW + 1 }] }
    await sync(server, connection, NOW + HOUR)
    expect(await countStored(db.treatments)).toBe(0)
  })

  test('counts an unreadable record once, however often it is read', async () => {
    const date = NOW - HOUR
    const bad = { identifier: 'bad', date, created_at: new Date(date).toISOString(), eventType: 'Temp Basal', duration: 30 }
    const server = createMockNightscout({ treatments: [bad] }, { now: NOW })
    const connection = await addConnection(db, DRAFT, NOW)
    for (const hours of [0, 1, 2, 24]) await sync(server, connection, NOW + hours * HOUR)
    expect((await db.connections.get(connection.id))?.skipped).toBe(1)
  })

  test('starts again when the address is changed during a sync', async () => {
    const old = createMockNightscout({ entries: [entry('old', NOW - HOUR), entry('old2', NOW - 60 * DAY)] }, { now: NOW })
    // In the part that is already imported from the old address, and too old to be read again.
    const other = createMockNightscout({ entries: [entry('new', NOW - 4 * DAY)] }, { now: NOW })
    const connection = await addConnection(db, DRAFT, NOW)
    let second: Promise<SyncOutcome> | null = null
    let steps = 0
    await syncConnection(db, connectorFor(old), connection, {
      now: NOW,
      onProgress: () => {
        if (++steps !== 2) return
        second = editConnection(db, connection, { ...DRAFT, url: 'https://other.example' }, 'delete').then(() =>
          sync(other, connection),
        )
      },
    })
    expect(await second).toEqual({ kind: 'done' })
    expect((await storedRecords(db.glucose)).map((r) => r.key.split('|')[1])).toEqual(['new'])
  })

  test('never adds up doses from two sites when the address is changed', async () => {
    const bolus = (id: string) => ({ identifier: id, date: NOW - DAY, eventType: 'Meal Bolus', insulin: 4, srvModified: 1 })
    const first = createMockNightscout({ treatments: [bolus('first')] }, { now: NOW })
    const second = createMockNightscout({ treatments: [bolus('second')] }, { now: NOW })
    const connection = await addConnection(db, DRAFT, NOW)
    await sync(first, connection)
    await editConnection(db, connection, { ...DRAFT, url: 'https://other.example' }, 'delete')
    expect(await db.connections.get(connection.id)).toMatchObject({ lastSuccess: null, skipped: 0 })
    await sync(second, connection)
    expect((await storedRecords(db.treatments)).map((r) => r.key.split('|')[1])).toEqual(['second'])
  })

  test('keeps the data when the same site has moved', async () => {
    const server = createMockNightscout({ entries: [entry('a', NOW - DAY)] }, { now: NOW })
    const connection = await addConnection(db, DRAFT, NOW)
    await sync(server, connection)
    await editConnection(db, connection, { ...DRAFT, url: 'https://moved.example' }, 'keep')
    expect(await countStored(db.glucose)).toBe(1)
    await sync(server, connection)
    expect(await countStored(db.glucose)).toBe(1)
  })

  test('catches up after months in steps, and goes on where it was interrupted', async () => {
    const server = createMockNightscout({}, { now: NOW })
    const connection = await addConnection(db, DRAFT, NOW)
    await sync(server, connection)
    const later = NOW + 90 * DAY
    // As the older API stores them, without a change time.
    const entries = Array.from({ length: 90 }, (_, i) => ({ _id: `e${i}`, type: 'sgv', sgv: 120, date: NOW + i * DAY + HOUR }))
    server.data = { ...server.data, entries }
    let steps = 0
    const interrupted = await syncConnection(db, connectorFor(server), (await db.connections.get(connection.id))!, {
      now: later,
      onProgress: () => {
        if (++steps === 40) server.failures = Array.from({ length: 50 }, () => 'offline' as const)
      },
    })
    expect(interrupted.kind).toBe('failed')
    const partial = await countStored(db.glucose)
    expect(partial).toBeGreaterThan(0)
    expect(partial).toBeLessThan(90)
    server.failures = []
    const before = server.requests.length
    expect(await sync(server, connection, later)).toEqual({ kind: 'done' })
    expect(await countStored(db.glucose)).toBe(90)
    const again = server.requests.length - before
    const whole = before + again
    expect(again).toBeLessThan(whole * 0.75)
  })

  test('leaves out old loop status when catching up', async () => {
    const server = createMockNightscout({}, { now: NOW })
    const connection = await addConnection(db, DRAFT, NOW)
    await sync(server, connection)
    const later = NOW + 90 * DAY
    const status = (id: string, date: number, srvModified?: number) => ({ identifier: id, date, srvModified, openaps: { iob: { iob: 1 } } })
    server.data = {
      ...server.data,
      devicestatus: [
        status('old', later - 60 * DAY, later - 60 * DAY),
        status('oldApi', later - 50 * DAY),
        status('recent', later - 10 * DAY, later - 10 * DAY),
        status('recentApi', later - 9 * DAY),
      ],
    }
    await sync(server, connection, later)
    expect((await storedRecords(db.status)).map((r) => r.key.split('|')[1]).sort()).toEqual(['recent', 'recentApi'])
  })

  test('misses nothing when many changes share one time', async () => {
    const server = createMockNightscout({}, { now: NOW, maxLimit: 100 })
    const connection = await addConnection(db, DRAFT, NOW)
    await sync(server, connection)
    const old = (i: number): Record<string, unknown> => entry(`e${i}`, NOW - 30 * DAY + i * MINUTE)
    server.data = {
      ...server.data,
      entries: Array.from({ length: 250 }, (_, i) => ({ ...old(i), srvModified: NOW + (i < 40 ? 5 : 9) })),
    }
    await sync(server, connection, NOW + HOUR)
    expect(await countStored(db.glucose)).toBe(250)
  })

  test('signs in again when the session has ended', async () => {
    const server = createMockNightscout({ entries: [entry('a', NOW - HOUR)] }, { now: NOW })
    const client = createNightscoutClient({
      url: 'https://ns.example', token: TOKEN, fetch: server.fetch, now: () => NOW,
    })
    await client.search('entries', 0, NOW)
    server.expireSessions()
    expect(await client.search('entries', 0, NOW)).toHaveLength(1)
    expect(server.logins).toBe(2)
  })

  test('imports more history when the user asks for more days', async () => {
    const server = createMockNightscout({ entries: [entry('a', NOW - 150 * DAY)] }, { now: NOW })
    const connection = await addConnection(db, DRAFT, NOW)
    await sync(server, connection)
    expect(await countStored(db.glucose)).toBe(0)
    await editConnection(db, connection, { ...DRAFT, token: '', importDays: 180 }, 'delete')
    await sync(server, connection)
    expect(await countStored(db.glucose)).toBe(1)
  })
})

describe('failures', () => {
  test('retries a temporary server error', async () => {
    const server = createMockNightscout({ entries: [entry('a', NOW - HOUR)] }, { now: NOW })
    server.failures = [503]
    expect(await sync(server, await addConnection(db, DRAFT, NOW))).toEqual({ kind: 'done' })
  })

  test('never puts the address or token in an error', async () => {
    const server = createMockNightscout()
    server.failures = ['offline', 'offline', 'offline']
    const client = createNightscoutClient({
      url: 'https://ns.example', token: TOKEN, fetch: server.fetch, wait: async () => {},
    })
    const error = await client.status().catch((e: unknown) => e)
    expect(error).toBeInstanceOf(Error)
    const shown = `${(error as Error).stack ?? ''} ${JSON.stringify(error)} ${String((error as Error).cause)}`
    expect(shown).not.toContain(TOKEN)
    expect(shown).not.toContain('ns.example')
  })

  test('asks for the token when it is gone', async () => {
    const connection = await addConnection(db, DRAFT, NOW)
    await deleteToken(db, connection.id)
    expect(await sync(createMockNightscout(), connection)).toEqual({ kind: 'needsToken' })
  })

  test('does not sync a paused connection or a draft', async () => {
    const server = createMockNightscout()
    const connection = await addConnection(db, { ...DRAFT, isDraft: true }, NOW)
    expect(await sync(server, connection)).toEqual({ kind: 'done' })
    expect(server.requests).toEqual([])
  })
})

describe('connection test', () => {
  const settings = { url: 'ns.example', token: TOKEN }
  const resultsOf = async (server: MockServer, change: Partial<typeof settings> = {}) => {
    const report = await connectorFor(server).test({ ...settings, ...change }, NOW)
    return { passed: report.passed, checks: Object.fromEntries(report.checks.map((c) => [c.id, c.result])) }
  }

  test('passes and reports what was found', async () => {
    const server = createMockNightscout({ entries: [entry('a', NOW - HOUR)] }, { now: NOW, version: '15.0.10' })
    const { passed, checks } = await resultsOf(server)
    expect(passed).toBe(true)
    expect(checks).toEqual({
      address: 'ok', reachable: 'ok', version: 'ok', token: 'ok', permissions: 'ok',
      glucose: 'ok', treatments: 'warning', loop: 'warning', profile: 'warning',
    })
  })

  test('explains each failure', async () => {
    expect((await resultsOf(createMockNightscout(), { url: 'http://ns.example' })).checks).toEqual({ address: 'failed' })
    const blocked = createMockNightscout()
    blocked.failures = ['offline', 'offline', 'offline']
    expect((await resultsOf(blocked)).checks).toEqual({ address: 'ok', reachable: 'failed' })
    expect((await resultsOf(createMockNightscout(), { token: 'wrong' })).checks).toMatchObject({ token: 'failed' })
    const few = createMockNightscout({}, { permissions: { entries: 'r' } })
    expect(await resultsOf(few)).toMatchObject({ passed: false, checks: { permissions: 'failed' } })
    const noProfile = createMockNightscout({}, { permissions: { entries: 'r', treatments: 'r', devicestatus: 'r' } })
    expect(await resultsOf(noProfile)).toMatchObject({ passed: false, checks: { permissions: 'failed' } })
  })

  test('warns about an old version and a token that can write', async () => {
    const permissions = { entries: 'crud', treatments: 'crud', devicestatus: 'crud', profile: 'crud' }
    const { passed, checks } = await resultsOf(createMockNightscout({}, { version: '14.2.6', permissions }))
    expect(passed).toBe(true)
    expect(checks).toMatchObject({ version: 'warning', excessPermissions: 'warning' })
  })
})

describe('addresses', () => {
  test.each([
    ['ns.example', 'https://ns.example'],
    [' https://ns.example/ ', 'https://ns.example'],
    ['https://ns.example/night/', 'https://ns.example/night'],
    ['http://ns.example', null],
    ['https://user:secret@ns.example', null],
    ['', null],
    ['https://', null],
  ])('reads %j', (text, expected) => {
    expect(normalizeUrl(text)).toBe(expected)
  })
})

describe('removing and storing connections', () => {
  test('removes the token, and the data only when asked', async () => {
    const server = createMockNightscout({ entries: [entry('a', NOW - HOUR)] }, { now: NOW })
    const kept = await addConnection(db, DRAFT, NOW)
    const gone = await addConnection(db, DRAFT, NOW)
    await sync(server, kept)
    await sync(server, gone)
    await removeConnection(db, kept.id, true)
    await removeConnection(db, gone.id, false)
    expect(await readToken(db, kept.id)).toBeNull()
    expect(await readToken(db, gone.id)).toBeNull()
    expect(await db.connections.toCollection().primaryKeys()).toEqual([kept.id])
    expect(await countStored(db.glucose)).toBe(1)
  })

  test('stores the token encrypted, or not at all', async () => {
    const saved = await addConnection(db, DRAFT, NOW)
    const session = await addConnection(db, { ...DRAFT, savesToken: false }, NOW)
    expect(await readToken(db, saved.id)).toBe(TOKEN)
    expect(await readToken(db, session.id)).toBe(TOKEN)
    const rows = await db.secrets.toArray()
    expect(rows.map((r) => r.id)).toEqual([saved.id])
    expect(new TextDecoder().decode(rows[0]!.data)).not.toContain(TOKEN)
    expect((await db.keys.get('main'))?.key.extractable).toBe(false)
  })
})
