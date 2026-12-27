import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { DAY, HOUR } from '../analysis/types'
import { AppDatabase } from './db'
import { recordKey, type DataRecord } from './records'
import { dataTables, deleteRecords, newestTime, readRecords, storeBatch, summarizeConnection } from './store'
import { storedRecords } from './testing/stored'

const T0 = 20_000 * DAY
let db: AppDatabase
let counter = 0

beforeEach(() => {
  db = new AppDatabase(`store-${counter++}`)
})
afterEach(() => db.delete())

const glucose = (id: string, time: number, mgdl = 100, connectionId = 'c'): DataRecord => ({
  key: recordKey(connectionId, id), connectionId, time, offsetMin: 0, kind: 'glucose',
  value: { time, mgdl, device: 'x' },
})
const carbs = (id: string, time: number, grams: number): DataRecord => ({
  key: recordKey('c', id), connectionId: 'c', time, offsetMin: 0, kind: 'carbs',
  value: { time, grams, durationMs: 0 },
})
const store = (records: readonly DataRecord[], deleted: readonly string[] = []): Promise<void> =>
  db.transaction('rw', dataTables(db), () => storeBatch(db, { records, deleted, skipped: 0 }))

describe('storing records by day', () => {
  test('keeps earlier records of the same day and replaces those that come again', async () => {
    await store([glucose('a', T0 + HOUR), glucose('b', T0 + 2 * HOUR)])
    await store([glucose('b', T0 + 2 * HOUR, 150), glucose('c', T0 + HOUR / 2)])
    const all = await readRecords(db.glucose, 'c', T0, T0 + DAY)
    expect(all.map((r) => r.value.mgdl)).toEqual([100, 100, 150])
    expect(await db.glucose.count()).toBe(1)
  })

  test('a treatment moved to another day is not counted on both days', async () => {
    await store([carbs('meal', T0 + HOUR, 40)])
    await store([carbs('meal', T0 + 3 * DAY, 40)])
    expect((await storedRecords(db.treatments)).map((r) => r.time)).toEqual([T0 + 3 * DAY])
    expect(await db.treatments.count()).toBe(1)
  })

  test('removes deleted records wherever they are, but not those of other connections', async () => {
    await store([carbs('meal', T0, 40), glucose('a', T0), glucose('a', T0, 100, 'other')])
    await store([], ['c|meal', 'c|a'])
    expect(await db.treatments.count()).toBe(0)
    expect((await storedRecords(db.glucose)).map((r) => r.connectionId)).toEqual(['other'])
  })

  test('reads exactly the range asked for, across days', async () => {
    const times = [T0, T0 + DAY - 1, T0 + DAY, T0 + 2 * DAY]
    await store(times.map((t, i) => glucose(`g${i}`, t)))
    const found = await readRecords(db.glucose, 'c', T0 + 1, T0 + DAY)
    expect(found.map((r) => r.time)).toEqual([T0 + DAY - 1, T0 + DAY])
  })

  test('counts records and finds the newest one up to a time', async () => {
    await store([glucose('a', T0), glucose('b', T0 + HOUR), carbs('m', T0 + 2 * HOUR, 10)])
    expect(await summarizeConnection(db, 'c')).toMatchObject({ records: 3, newest: T0 + 2 * HOUR })
    expect(await newestTime(db.glucose, 'c', T0 + 1)).toBe(T0)
    expect(await newestTime(db.glucose, 'none', T0)).toBeNull()
  })

  test('deletes everything from one connection only', async () => {
    await store([glucose('a', T0), carbs('m', T0, 10), glucose('b', T0, 100, 'other')])
    await deleteRecords(db, 'c')
    expect(await summarizeConnection(db, 'c')).toEqual({ records: 0, newest: null, newestTreatment: null })
    expect((await summarizeConnection(db, 'other')).records).toBe(1)
  })
})
